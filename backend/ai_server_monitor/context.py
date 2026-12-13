"""Application context: owns long-lived services and their lifecycle.

Settings come from the database and can change at runtime (web UI). `apply_settings`
saves them and rebuilds the settings-dependent services (scheduler, models, MCP,
approvals, Telegram) in place; the database connection stays open.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import timedelta
from typing import Any

import httpx

from .actions import ActionService, Notifier
from .agent.change_shell import ChangeShell
from .agent.models import ModelHub, held_hub
from .agent.safety import Scrubber
from .automation import CANCELLED as PAUSE_CANCELLED
from .automation import EMERGENCY_KEY, AutomationState
from .automation import KV_KEY as AUTOMATION_KEY
from .benchmarks.lock import BY as BENCHMARK_BY
from .benchmarks.lock import BenchmarkLock
from .chat import ChatEngine
from .chat.attachments import remove_orphans
from .chat.audit import audit_hook
from .config import Bootstrap, Settings
from .db import Database
from .events import EventBus
from .hostenv import HostEnv, resolve_timezone
from .jobs import JobRunner
from .jobs.proposals import Proposals
from .jobs.seed import seed_gallery
from .mcp_client import McpServers
from .mcp_client.domains import DomainStore
from .mcp_client.oauth import McpOAuth
from .memory.store import MemoryStore
from .outputs.action_events import ActionEventBridge
from .outputs.telegram import TelegramBot
from .rules import RuleEngine
from .schedule import Schedule
from .settings_store import SettingsStore
from .tracing import Tracing

log = logging.getLogger(__name__)

APPROVAL_SWEEP = timedelta(minutes=1)
RERUN_FIRST = timedelta(minutes=1)
RERUN_SPACING = timedelta(seconds=30)
"""Interrupted jobs rerun RERUN_FIRST after the start, one every RERUN_SPACING."""


class AppContext:
    def __init__(
        self,
        bootstrap: Bootstrap,
        *,
        llm_transport: httpx.AsyncBaseTransport | None = None,
        host_env: HostEnv | None = None,
        seed_settings: Settings | None = None,
        telegram_transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.bootstrap = bootstrap
        self.db = Database(bootstrap.db_path)
        self.store = SettingsStore(self.db)
        self.host_env = host_env or HostEnv.detect(bootstrap.host_root)
        self.started_at = time.time()
        self._llm_transport = llm_transport
        self._seed = seed_settings
        self._telegram_transport = telegram_transport
        self.telegram: TelegramBot | None = None
        self._lock = asyncio.Lock()
        # Survive settings changes (subscribers and journal history stay valid):
        self.events = EventBus()
        self.action_notifiers: list[Notifier] = [ActionEventBridge(self.events)]
        """Callables `(event, record)` told about suggested/pending/finished actions.
        Survives settings changes; the event bus subscribes here."""
        # Built in start() / apply_settings():
        self.settings = Settings()
        self.tracing = Tracing(
            self.db, scrubber=lambda: Scrubber(self.settings), events=self.events
        )
        """The LLM trace and the app log; survives settings changes like the event bus."""
        self.automation = AutomationState()
        """The "pause LLM" switch (persisted): scheduled summaries wait while it is on."""
        self.benchmark_lock = BenchmarkLock(self)
        """Held while a benchmark runs: the LLM stays paused until it ends (benchmarks/lock.py)."""
        self.interrupted_benchmark: int | None = None
        """The benchmark run the last stop interrupted (its lock was found at start)."""
        self.shell_override: Any = None
        """A shell used instead of the host's (the benchmark's fake server); None in the app."""
        self.schedule = Schedule()
        """APScheduler: the checks, the summaries and the housekeeping jobs (pruning, approval
        sweeps)."""
        self.models = ModelHub(self.settings, tracing=self.tracing, transport=llm_transport)
        self.change_shell = ChangeShell()
        """A root shell on the host for approved changing commands (probed at start)."""
        self.oauth = McpOAuth(self.db)
        """Logins of the MCP servers that use OAuth (lives as long as the app)."""
        self.mcp = McpServers(self.settings.mcp, audit=audit_hook(self.db, "mcp"), oauth=self.oauth)
        self.actions = ActionService(
            self.db,
            self.settings,
            notifiers=self.action_notifiers,
            mcp=self.mcp,
            change_shell=self.change_shell,
        )
        self.memory = MemoryStore(self.db)
        """The notes the main model keeps across conversations."""
        self.chat = ChatEngine(self)
        self.action_notifiers.append(self.chat.on_action)
        self.jobs = JobRunner(self)
        self.rules = RuleEngine(self)
        """The rules on the checks' runs (`JobRunner` fires them after each stored check run)."""
        self.proposals = Proposals(self)
        """What the LLM suggests and the owner approves (checks, schedules)."""
        self.domains = DomainStore(self.db, oauth=self.oauth)
        """MCP tools as last listed and their domains (survives settings changes)."""
        self._listing: set[asyncio.Task[Any]] = set()
        """Runs scheduled LLM jobs; lives as long as the app (runs survive settings changes)."""

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        await self.db.connect()
        await self.tracing.rates.load()
        self.tracing.applog.install()
        self.tracing.applog.start()
        if self._seed is not None:
            await self.store.save(self._seed)
        self.settings = await self.store.load()
        self.automation = AutomationState.from_stored(await self.db.kv_get(AUTOMATION_KEY))
        # A lock the last stop left puts the switch back as it was before that run.
        self.interrupted_benchmark = await self.benchmark_lock.recover()
        await self._fold_emergency_stop()
        if self.automation.paused:
            log.warning("the LLM is paused: scheduled summaries do not run until it is resumed")
        status = await self.change_shell.probe()
        if not status.available:
            log.info("changing shell commands are off: %s", status.reason)
        await seed_gallery(self.db, self.jobs.store)
        if interrupted := await self.jobs.store.mark_interrupted():
            log.warning("%d job run(s) were interrupted by the last stop", interrupted)
        if interrupted := await self.rules.store.mark_interrupted():
            log.warning("%d rule firing(s) were interrupted by the last stop", interrupted)
        await self._start_services()
        await self._rerun_interrupted()
        if closed := await self.actions.close_interrupted():
            log.warning("%d approved action(s) were interrupted by the last stop", closed)
        log.info("started (data=%s, host root=%s)", self.bootstrap.data_dir, self.host_env.root)

    async def stop(self) -> None:
        for task in self._listing:
            task.cancel()
        await asyncio.gather(*self._listing, return_exceptions=True)
        # First the rules: their actions still have Telegram and the action service; a check
        # run that ends from here on fires none.
        await self.rules.close()
        await self._stop_services()
        await self.jobs.close()
        self.events.close()
        await self.tracing.stop()
        await self.db.close()
        log.info("stopped")

    @property
    def models(self) -> ModelHub:
        """The agents' models (main, worker, decision), rebuilt with every settings change. Work
        that holds a hub (`ModelHub.use`: a chat turn, a summary run) sees that one to its end."""
        return held_hub() or self._hub

    @models.setter
    def models(self, hub: ModelHub) -> None:
        self._hub = hub

    def sort_model(self) -> Any:
        """The model that sorts MCP tools into domains: the decision model (the worker's while
        none is set; None when not configured)."""
        return self.models.model("decision") if self.models.configured("decision") else None

    async def mcp_settings_saved(self) -> None:
        """After a save in Settings: forget the tools of removed servers, then list the enabled
        servers and sort new tools in the background (the save does not wait; a run that
        starts meanwhile waits for the sorting)."""
        servers = self.settings.mcp.servers
        await self.domains.forget_servers(s.name for s in servers)
        await self.oauth.prune(servers)
        enabled = [s for s in servers if s.enabled]
        if not enabled:
            return

        async def refresh() -> None:
            try:
                async with self.models.use():
                    await self.domains.refresh(enabled, self.sort_model())
            except Exception:
                log.exception("listing MCP servers after the settings save failed")

        task = asyncio.create_task(refresh())
        self._listing.add(task)
        task.add_done_callback(self._listing.discard)

    async def apply_settings(self, settings: Settings) -> None:
        """Persist new settings and restart the services that depend on them."""
        async with self._lock:
            await self.store.save(settings)
            await self._stop_services()
            self.settings = settings
            await self._start_services()
            log.info("settings applied")

    # ------------------------------------------------------------------ internals

    async def _start_services(self) -> None:
        s = self.settings
        logging.getLogger().setLevel(s.general.log_level.upper())
        self.schedule = Schedule(timezone=resolve_timezone(s.general.timezone, self.host_env))
        self.tracing.apply_settings(s.logs)
        self.models = ModelHub(s, tracing=self.tracing, transport=self._llm_transport)
        self.jobs.apply_settings(s)
        self.schedule.add_housekeeping(
            "prune",
            lambda: self._prune(s.storage.retention, s.scripts.run_retention),
            s.storage.prune_interval,
            initial_delay=timedelta(seconds=30),
        )
        self.schedule.add_housekeeping(
            "trace_prune",
            self.tracing.prune,
            s.storage.prune_interval,
            initial_delay=timedelta(seconds=60),
        )
        self.mcp = McpServers(s.mcp, audit=audit_hook(self.db, "mcp"), oauth=self.oauth)
        self.actions = ActionService(
            self.db,
            s,
            notifiers=self.action_notifiers,
            mcp=self.mcp,
            change_shell=self.change_shell,
        )
        self.schedule.add_housekeeping(
            "approvals:sweep", self.actions.sweep_expired, APPROVAL_SWEEP
        )
        self.schedule.add_housekeeping("approvals:drain", self.actions.drain_queue, APPROVAL_SWEEP)
        self.schedule.start()
        await self.jobs_changed()
        tg = s.outputs.telegram
        if tg.enabled and tg.token.get_secret_value():
            self.telegram = TelegramBot(self, tg, transport=self._telegram_transport)
            await self.telegram.start()

    async def _prune(
        self, retention: timedelta, check_retention: timedelta | None = None
    ) -> dict[str, int]:
        """Retention: old rows, then the attachment folders of chats that are gone."""
        deleted = await self.db.prune(retention, check_retention=check_retention)
        rows = await self.db.fetchall("SELECT id FROM chat_sessions")
        live = {r["id"] for r in rows}
        removed = await asyncio.to_thread(remove_orphans, self.bootstrap.data_dir, live)
        if removed:
            log.info("removed the attachments of %d chats that are gone", removed)
        return deleted

    async def jobs_changed(self) -> None:
        """A job was created, changed or deleted: bring the schedule in line."""
        jobs = await self.jobs.store.list()
        self.schedule.sync_jobs(jobs, self._scheduled_run)

    async def _rerun_interrupted(self) -> None:
        """Jobs whose last run the stop interrupted run again shortly after the start (through
        the schedule: the "pause LLM" switch and the concurrency limit apply), summaries last. Only
        scheduled jobs: an interrupted summary reruns its whole queue; a job in a summary or
        without a schedule waits for its next run."""
        slugs = await self.jobs.store.interrupted_slugs()
        if not slugs:
            return
        kinds = {j["slug"]: j["kind"] for j in await self.jobs.store.list()}
        slugs.sort(key=lambda s: kinds.get(s) == "summary")  # stable: summaries last
        moved = self.schedule.run_soon(slugs, RERUN_FIRST, RERUN_SPACING)
        if moved:
            log.info("rerunning interrupted job(s) soon: %s", ", ".join(moved))

    async def _scheduled_run(self, slug: str) -> None:
        """A job came due. While the LLM is paused a summary is skipped: it runs at its next
        time, and its period covers the gap."""
        if self.automation.paused:
            job = await self.jobs.store.get(slug)
            if job is not None and job["kind"] == "summary":
                log.info("summary %s skipped: the LLM is paused", slug)
                return
        await self.jobs.run(slug, "schedule")

    def job_next_run(self, job: dict[str, Any]) -> float | None:
        """When the scheduler runs `job` next (None: disabled, no schedule, or a summary while
        the LLM is paused)."""
        if job["kind"] == "summary" and self.automation.paused:
            return None
        return self.schedule.next_run(job["slug"])

    async def pending_proposals_count(self) -> int:
        return await self.proposals.pending_count()

    async def pending_approvals_count(self) -> int:
        row = await self.db.fetchone("SELECT COUNT(*) AS n FROM actions WHERE status = 'pending'")
        return int(row["n"]) if row else 0

    async def _stop_services(self) -> None:
        if self.telegram is not None:
            await self.telegram.stop()
            self.telegram = None
        self.schedule.stop()
        await self._hub.aclose()  # the live hub; work that holds it closes it when it ends

    # ------------------------------------------------------------------ the "pause LLM" switch

    def automation_status(self) -> dict[str, Any]:
        """The switch for the UI, /api/info and the `automation.changed` event."""
        return {**self.automation.to_dict(), "benchmark": self.benchmark_lock.to_dict()}

    async def pause_llm(self, by: str = "ui") -> list[str]:
        """Turn the switch on: persist it and cancel the scheduled summaries in flight (stored as
        error). Idempotent. Returns the summaries it cancelled."""
        async with self._lock:
            if self.automation.paused:
                return []
            self.automation = AutomationState(paused=True, since=time.time(), by=by)
            await self.db.kv_set(AUTOMATION_KEY, self.automation.to_dict())
            cancelled = await self.jobs.cancel_scheduled(PAUSE_CANCELLED, kind="summary")
            log.warning("LLM paused by %s (cancelled: %s)", by, ", ".join(cancelled) or "-")
        self.events.publish("automation.changed", self.automation_status())
        return cancelled

    async def resume_llm(self, by: str = "ui") -> None:
        """Turn the switch off: each summary runs at its next scheduled time (the ones missed
        meanwhile are not caught up). Idempotent. Refused (`BenchmarkRunning`) while a benchmark
        that paused the app runs: it keeps the LLM paused until it ends."""
        self.benchmark_lock.guard_resume()
        async with self._lock:
            if not self.automation.paused:
                return
            self.automation = AutomationState()
            await self.db.kv_set(AUTOMATION_KEY, self.automation.to_dict())
            log.info("LLM resumed by %s", by)
        self.events.publish("automation.changed", self.automation_status())

    async def _fold_emergency_stop(self) -> None:
        """The emergency stop of 0.17 and before is gone: one the owner left on pauses the LLM
        (one a benchmark turned on went with that run). The old key is cleared."""
        raw = await self.db.kv_get(EMERGENCY_KEY)
        if raw is None:
            return
        stop = AutomationState.from_stored(raw, "active")
        if stop.paused and stop.by != BENCHMARK_BY and not self.automation.paused:
            self.automation = stop
            await self.db.kv_set(AUTOMATION_KEY, stop.to_dict())
            log.warning("the emergency stop was on: the LLM is paused instead")
        await self.db.kv_set(EMERGENCY_KEY, None)
