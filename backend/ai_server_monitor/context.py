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
from .agent.models import ModelHub
from .agent.safety import Scrubber
from .automation import EMERGENCY_KEY, AutomationState, EmergencyState
from .automation import KV_KEY as AUTOMATION_KEY
from .benchmarks.lock import BenchmarkLock
from .chat import ChatEngine
from .chat.attachments import remove_orphans
from .chat.audit import audit_hook
from .config import Bootstrap, Settings
from .db import Database
from .emergency import CANCELLED as EMERGENCY_CANCELLED
from .emergency import EmergencyStopped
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
        """The global pause switch (persisted); a new schedule is built to match it."""
        self.emergency = EmergencyState()
        """The emergency stop (persisted): nothing runs while it is on (emergency.py)."""
        self.benchmark_lock = BenchmarkLock(self)
        """Held while a benchmark runs: nothing else uses the models (benchmarks/lock.py)."""
        self.interrupted_benchmark: int | None = None
        """The benchmark run the last stop interrupted (its lock was found at start)."""
        self.shell_override: Any = None
        """A shell used instead of the host's (the benchmark's fake server); None in the app."""
        self.schedule = Schedule()
        """APScheduler: the LLM jobs and the housekeeping jobs (pruning, approval sweeps)."""
        self._cancelled: list[str] = []
        """The scheduled runs the last pause cancelled."""
        self.models = ModelHub(self.settings, tracing=self.tracing, transport=llm_transport)
        """The agents' models (main, worker, decision), rebuilt with every settings change."""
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
            gate=self.guard_emergency,
        )
        self.memory = MemoryStore(self.db)
        """The notes the main model keeps across conversations."""
        self.chat = ChatEngine(self)
        self.action_notifiers.append(self.chat.on_action)
        self.jobs = JobRunner(self)
        self.proposals = Proposals(self)
        """What the LLM suggests and the owner approves (checks, schedules)."""
        self.domains = DomainStore(self.db, oauth=self.oauth)
        """MCP tools as last listed and their domains (survives settings changes)."""
        self._listing: set[asyncio.Task[Any]] = set()
        """Runs scheduled LLM jobs; lives as long as the app (runs survive settings changes)."""

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        await self.db.connect()
        self.tracing.applog.install()
        self.tracing.applog.start()
        if self._seed is not None:
            await self.store.save(self._seed)
        self.settings = await self.store.load()
        self.automation = AutomationState.from_stored(await self.db.kv_get(AUTOMATION_KEY))
        self.emergency = EmergencyState.from_stored(await self.db.kv_get(EMERGENCY_KEY))
        # Before the scheduler is built: a lock the last stop left puts the switch back (the
        # emergency stop is a separate key: it stays as it was).
        self.interrupted_benchmark = await self.benchmark_lock.recover()
        if self.automation.paused:
            log.warning("automation is paused: nothing runs by itself until it is resumed")
        if self.emergency.active:
            log.warning("emergency stop is on: nothing runs until it is released")
        status = await self.change_shell.probe()
        if not status.available:
            log.info("changing shell commands are off: %s", status.reason)
        await seed_gallery(self.db, self.jobs.store)
        if interrupted := await self.jobs.store.mark_interrupted():
            log.warning("%d job run(s) were interrupted by the last stop", interrupted)
        await self._start_services()
        await self._rerun_interrupted()
        if closed := await self.actions.close_interrupted():
            log.warning("%d approved action(s) were interrupted by the last stop", closed)
        log.info("started (data=%s, host root=%s)", self.bootstrap.data_dir, self.host_env.root)

    async def stop(self) -> None:
        for task in self._listing:
            task.cancel()
        await asyncio.gather(*self._listing, return_exceptions=True)
        await self._stop_services()
        await self.jobs.close()
        self.events.close()
        await self.tracing.stop()
        await self.db.close()
        log.info("stopped")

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
        self.schedule = Schedule(
            paused=self._held(),
            timezone=resolve_timezone(s.general.timezone, self.host_env),
        )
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
            gate=self.guard_emergency,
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
        the schedule: the pause switch and the concurrency limit apply), summaries last. Only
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
        await self.jobs.run(slug, "schedule")

    def job_next_run(self, slug: str) -> float | None:
        """When the scheduler runs `slug` next (None: disabled or paused)."""
        return self.schedule.next_run(slug)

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
        await self.models.aclose()

    # ------------------------------------------------------------------ automation switch

    async def automation_status(self) -> dict[str, Any]:
        """The switch for the UI and /api/info, with what is waiting because of it."""
        row = await self.db.fetchone("SELECT COUNT(*) AS n FROM actions WHERE status = 'queued'")
        return {
            **self.automation.to_dict(),
            "queued_actions": int(row["n"]) if row else 0,
            "jobs": len(self.schedule.status()),
            "jobs_cancelled": self._cancelled,
            "benchmark": self.benchmark_lock.to_dict(),
            "emergency": self.emergency.to_dict(),
        }

    def guard(self) -> None:
        """The one gate: whatever starts a model run or a command calls it first. Raises
        `BenchmarkRunning` while a benchmark holds the models (it has turned the emergency stop
        on too, and the message that tells why comes first), `EmergencyStopped` while the
        emergency stop is on."""
        self.benchmark_lock.guard()
        self.guard_emergency()

    def guard_emergency(self) -> None:
        """Only the emergency stop: for the places a benchmark's own runs pass too (a command
        run by a model)."""
        if self.emergency.active:
            raise EmergencyStopped

    def _held(self) -> bool:
        """Whether the scheduler is held: the pause switch or the emergency stop is on."""
        return self.automation.paused or self.emergency.active

    def _sync_schedule(self) -> None:
        if self._held():
            self.schedule.pause()
        else:
            self.schedule.resume()

    async def pause_automation(self, by: str = "ui") -> list[str]:
        """Turn the switch on: persist it, cancel what is running, hold every job. Idempotent.
        Returns the jobs that were cancelled mid-run."""
        async with self._lock:
            if self.automation.paused and self.schedule.paused:
                return []
            self.automation = AutomationState(paused=True, since=time.time(), by=by)
            await self.db.kv_set(AUTOMATION_KEY, self.automation.to_dict())
            self.schedule.pause()
            cancelled = await self.jobs.cancel_all("automation paused")
            self._cancelled = cancelled
            log.warning("automation paused by %s (cancelled: %s)", by, ", ".join(cancelled) or "-")
        self.events.publish("automation.changed", await self.automation_status())
        return cancelled

    async def resume_automation(self, by: str = "ui") -> None:
        """Turn the switch off: jobs come due on their normal schedule; each one missed meanwhile
        runs once (one model run at a time, Settings → Jobs). Idempotent."""
        async with self._lock:
            # (the scheduler stays held while the emergency stop is on)
            if not self.automation.paused and self.schedule.paused == self.emergency.active:
                return
            self.automation = AutomationState()
            await self.db.kv_set(AUTOMATION_KEY, self.automation.to_dict())
            self._cancelled = []
            self._sync_schedule()
            log.info("automation resumed by %s", by)
        self.events.publish("automation.changed", await self.automation_status())

    # ------------------------------------------------------------------ emergency stop

    async def engage_emergency(self, by: str = "ui") -> None:
        """Turn the emergency stop on: persist it, hold the scheduler, cancel every job run and
        chat turn in progress. Idempotent. A benchmark turns it on when it starts and holds it
        on (`release_emergency` is refused meanwhile); the run itself has its own Stop button,
        it is in scratch apps this stop does not reach."""
        async with self._lock:
            if self.emergency.active:
                return
            self.emergency = EmergencyState(active=True, since=time.time(), by=by)
            await self.db.kv_set(EMERGENCY_KEY, self.emergency.to_dict())
            self._sync_schedule()
            cancelled = await self.jobs.cancel_every(EMERGENCY_CANCELLED)
            await self.chat.cancel_all()
            log.warning(
                "emergency stop engaged by %s (cancelled runs: %s)", by, ", ".join(cancelled) or "-"
            )
        self.events.publish("automation.changed", await self.automation_status())

    async def release_emergency(self, by: str = "ui") -> None:
        """Turn the emergency stop off: the scheduler follows the pause switch again. Jobs
        missed meanwhile run once when it is not paused. Idempotent. Refused (`BenchmarkRunning`)
        while a benchmark holds the lock: the stop is on until the run ends."""
        self.benchmark_lock.guard()
        async with self._lock:
            if not self.emergency.active:
                return
            self.emergency = EmergencyState()
            await self.db.kv_set(EMERGENCY_KEY, self.emergency.to_dict())
            self._sync_schedule()
            log.info("emergency stop released by %s", by)
        await self.chat.resume_waiting()
        self.events.publish("automation.changed", await self.automation_status())
