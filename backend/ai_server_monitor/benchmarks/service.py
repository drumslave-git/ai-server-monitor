"""Runs a benchmark: the owner's list of models, one after another.

Per chat model: its scenarios run in scratch apps (`runner.play_scenarios`, sized from the context
size typed for the pick), as many times (attempts) as the run asked, at each thinking level ticked
-> the judge model rates the dialogs of every attempt -> the verdict (from the median over the
attempts) is computed and stored. Per decision model: its decision cases run in one scratch app per
attempt (`decide.py`) -> the verdict is stored; no judge. Models are not unloaded between runs: the
server's own memory settings decide what stays loaded. The whole run holds the benchmark lock
(`lock.py`): one run at a time. When a server of the run has "pause the app during benchmarks" on
(Settings → LLM servers), the lock also pauses the app's own use of the language model, and the
host's hardware is sampled while each level plays; without it the app keeps working and nothing is
sampled (the readings would mix in the app's own load).

A model that fails (the backend errors, the judge gives no rating) is stored as failed with the
reason, and the run goes on with the next one. Stop cancels the task.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

import httpx

from ..agent.models import decision_config, worker_config
from . import decide
from .facts import sampling_facts
from .hardware import SAMPLE_S, HardwareSampler, stats
from .listing import list_models
from .runner import JudgeFailed, judge_config, judge_dialogs, play_scenarios
from .scenarios import Scenario, load_scenarios
from .score import (
    LEVELS,
    MAX_ATTEMPTS,
    aggregate_scores,
    aggregate_speed,
    category_scores,
    decision_verdict,
    level_summary,
    speed,
    verdict,
)
from .scratch import pick_config
from .store import BenchmarkStore, Pick

if TYPE_CHECKING:
    from ..config import Settings
    from ..context import AppContext

log = logging.getLogger(__name__)

BUSY = (
    "A chat answer or a summary run is in progress: wait until it ends, then start the benchmark."
)
NO_JUDGE = "Pick a judge model first (Settings → Benchmarks)."
JUDGE_GONE = (
    "The judge is not a model of a server in Settings → LLM servers: pick it again "
    "(Settings → Benchmarks)."
)


def judge_ready(owner: Settings) -> bool:
    """Whether the judge pick (Settings → Benchmarks) is a model of a server in the list."""
    bench = owner.benchmark
    server = owner.servers.server(bench.judge_server)
    return server is not None and server.model(bench.judge_model.strip()) is not None


class CannotStart(RuntimeError):
    """The run cannot start now; the message says why (shown to the owner)."""


@dataclass
class Backend:
    """A server of Settings → LLM servers, with its key."""

    base_url: str
    api_key: str
    used_by: list[str] = field(default_factory=list)
    server: str = ""
    timeout_s: float = 180.0
    context_sizes: dict[str, int] = field(default_factory=dict)
    pause_during_benchmarks: bool = False


@dataclass
class _Played:
    """A thinking level of a model while it plays: the stored level row, and for each attempt
    made so far its outcomes and its speed."""

    id: int
    level: str
    attempts: list[list[Any]] = field(default_factory=list)
    speeds: list[dict[str, Any]] = field(default_factory=list)
    invalid: int = 0
    """Decision model: replies that could not be used, over all attempts."""


class BenchmarkService:
    def __init__(self, app: AppContext, *, sample_s: float | None = None):
        self.app = app
        self.store = BenchmarkStore(app.db)
        self._sample_s = sample_s
        self._task: asyncio.Task[None] | None = None
        self._closing = False
        self._scenarios: list[Scenario] | None = None
        self._cases: list[decide.Case] | None = None

    # ------------------------------------------------------------------ what can be picked

    def scenarios(self) -> list[Scenario]:
        if self._scenarios is None:
            self._scenarios = load_scenarios()
        return self._scenarios

    def cases(self) -> list[decide.Case]:
        """The cases a decision model plays."""
        if self._cases is None:
            self._cases = decide.load_cases()
        return self._cases

    def backends(self) -> list[Backend]:
        """Every server of Settings → LLM servers, with the app's models that use it: the main
        model, the worker and decision models while they are on with a model, and the judge."""
        settings = self.app.settings
        found: dict[str, Backend] = {}
        for server in settings.servers.servers:
            found[server.name] = Backend(
                server.base_url.strip().rstrip("/"),
                server.api_key.get_secret_value(),
                server=server.name,
                timeout_s=server.timeout.total_seconds(),
                context_sizes={m.name: m.context_size for m in server.models if m.context_size},
                pause_during_benchmarks=server.pause_during_benchmarks,
            )
        users = [("Main model", settings.llm_config(settings.llm))]
        if settings.worker.enabled and settings.worker.model.strip():
            users.append(("Worker model", worker_config(settings)))
        if settings.decision.enabled and settings.decision.model.strip():
            users.append(("Decision model", decision_config(settings)))
        if settings.benchmark.judge_model.strip():
            users.append(("Judge", judge_config(settings)))
        for label, cfg in users:
            backend = found.get(cfg.server)
            if backend is not None and label not in backend.used_by:
                backend.used_by.append(label)
        return list(found.values())

    def _client(self, timeout_s: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=timeout_s, transport=self.app._llm_transport)

    async def listing(self) -> list[dict[str, Any]]:
        """Every backend with the models it offers (or why it could not be asked)."""
        out: list[dict[str, Any]] = []
        for backend in self.backends():
            item: dict[str, Any] = {
                "base_url": backend.base_url,
                "server": backend.server,
                "used_by": backend.used_by,
                "models": [],
                "context_sizes": backend.context_sizes,
                "pause_during_benchmarks": backend.pause_during_benchmarks,
                "error": None,
            }
            try:
                async with self._client(backend.timeout_s) as client:
                    item["models"] = await list_models(client, backend.base_url, backend.api_key)
            except (httpx.HTTPError, ValueError) as exc:
                item["error"] = str(exc) or type(exc).__name__
            out.append(item)
        return out

    @property
    def running_run_id(self) -> int | None:
        state = self.app.benchmark_lock.state
        return state.run_id if state else None

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        """At app start: the models played before 0.22.0 get the name of the server at their
        address (Settings → LLM servers), and a run the last stop left unfinished is marked
        interrupted."""
        servers: dict[str, str] = {}
        for server in self.app.settings.servers.servers:
            servers.setdefault(str(server.base_url).strip().rstrip("/"), server.name)
        if named := await self.store.fill_servers(servers):
            log.info("benchmark results: named the server of %s models", named)
        for run_id in await self.store.running_ids():
            log.warning("benchmark run %s was interrupted by the last stop", run_id)
            await self.store.mark_interrupted(run_id)

    async def close(self) -> None:
        """At app stop: a run in flight is cancelled (stored as interrupted)."""
        self._closing = True
        await self._cancel()

    async def _cancel(self) -> None:
        task = self._task
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def _summary_running(self) -> bool:
        """Whether a summary runs now (checks are scripts: they do not use the models)."""
        store = self.app.jobs.store
        running = await store.running_runs()
        if not running:
            return False
        kinds = {j["slug"]: j["kind"] for j in await store.list()}
        return any(kinds.get(slug) == "summary" for slug in running)

    async def begin(
        self,
        picks: Sequence[tuple[Any, ...]],
        levels: Sequence[str] = ("auto",),
        attempts: int = 1,
    ) -> int:
        """Start a run over `picks` ((server, model[, role[, context_size]]), in order: `server`
        is a name in Settings → LLM servers; the role is "chat" when left out) at the thinking
        `levels` ticked (each model plays every scenario at each, in the order of `LEVELS`),
        `attempts` times over; returns its id at once. The run pauses the app when one of its
        servers has "pause the app during benchmarks" on."""
        app = self.app
        app.benchmark_lock.guard()  # a run is going (BenchmarkRunning): 409
        if not picks:
            raise CannotStart("Pick at least one model.")
        if not levels:
            raise CannotStart("Tick at least one thinking level.")
        if unknown_level := next((lv for lv in levels if lv not in LEVELS), None):
            raise CannotStart(f"Not a thinking level: {unknown_level}")
        if not 1 <= attempts <= MAX_ATTEMPTS:
            raise CannotStart(f"Attempts per scenario: 1 to {MAX_ATTEMPTS}.")
        ticked = [lv for lv in LEVELS if lv in levels]
        servers = app.settings.servers
        chosen: list[Pick] = []
        pause = False
        for server_name, model, *rest in picks:
            server = servers.server(server_name)
            if server is None:
                raise CannotStart(f"Not a server of Settings → LLM servers: {server_name}")
            pause = pause or server.pause_during_benchmarks
            url = str(server.base_url).strip().rstrip("/")
            chosen.append(Pick(url, model, *rest)._replace(server=server.name))
        judge = app.settings.benchmark.judge_model.strip()
        if not judge and any(p.role == "chat" for p in chosen):
            raise CannotStart(NO_JUDGE)  # only the chat models' dialogs are rated by it
        if judge and any(p.role == "chat" for p in chosen) and not judge_ready(app.settings):
            raise CannotStart(JUDGE_GONE)  # else every model plays its whole run, then fails
        if judge and app.settings.benchmark.judge_server:
            judge = f"{app.settings.benchmark.judge_server} · {judge}"
        # the app's own work is held only by a run that pauses it: wait for what is going on
        if pause and (app.chat.busy() or await self._summary_running()):
            raise CannotStart(BUSY)
        run_id = await self.store.create_run(
            chosen,
            judge=judge,
            pass_score=app.settings.benchmark.pass_score,
            levels=ticked,
            attempts=attempts,
        )
        try:
            await app.benchmark_lock.acquire(run_id, pause=pause)
        except BaseException:
            await self.store.delete_run(run_id)
            raise
        self._task = asyncio.create_task(self._run(run_id), name=f"benchmark:{run_id}")
        app.events.publish("benchmark.run", {"run_id": run_id, "status": "running"})
        return run_id

    async def stop_run(self) -> bool:
        """Stop the run in flight; False when none runs."""
        task = self._task
        if task is None or task.done():
            return False
        await self._cancel()
        return True

    # ------------------------------------------------------------------ one run

    async def _run(self, run_id: int) -> None:
        app = self.app
        status, error = "done", None
        try:
            run = await self.store.run(run_id)
            assert run is not None
            for position, entry in enumerate(run["models"]):
                await self._model(run, entry, position + 1, len(run["models"]))
        except asyncio.CancelledError:
            status = "interrupted" if self._closing else "stopped"
            error = "the app stopped during the run" if self._closing else "stopped by the owner"
            raise
        except Exception as exc:
            log.exception("benchmark run %s failed", run_id)
            status, error = "error", f"{type(exc).__name__}: {exc}"
        finally:
            try:
                await self.store.close_run(run_id, status, error)
            finally:
                await app.benchmark_lock.release()
            app.events.publish("benchmark.run", {"run_id": run_id, "status": status})

    async def _phase(self, run_id: int, entry: dict[str, Any], status: str, phase: str) -> None:
        """Say what the model is doing (stored, and pushed to the page)."""
        if entry.get("status") == status and entry.get("phase") == phase:
            return
        entry["status"], entry["phase"] = status, phase
        await self.store.set_model(entry["id"], status=status, phase=phase)
        self.app.events.publish(
            "benchmark.progress",
            {"run_id": run_id, "model_id": entry["id"], "status": status, "phase": phase},
        )

    async def _model(self, run: dict[str, Any], entry: dict[str, Any], n: int, of: int) -> None:
        app, store = self.app, self.store
        run_id, model_id = run["id"], entry["id"]
        base_url, model = entry["base_url"], entry["model"]
        server = entry.get("server")  # NULL: a result played before the servers had names
        owner = self.app.settings
        decision = entry["role"] == "decision"
        scenarios = self.cases() if decision else self.scenarios()
        await store.set_model(model_id, started_at=time.time())
        try:
            levels: list[str] = list(run["levels"] or ["auto"])
            attempts = int(run["attempts"] or 1)
            done, level, attempt = 0, levels[0], 1

            async def playing(scenario_id: str) -> None:
                nonlocal done
                done += 1
                kind = "case" if decision else "scenario"
                where = f"thinking {level}, " if len(levels) > 1 else ""
                again = f"attempt {attempt}/{attempts}, " if attempts > 1 else ""
                total = len(scenarios) * len(levels) * attempts
                text = f"model {n}/{of}: {where}{again}{kind} {done}/{total} ({scenario_id})"
                await self._phase(run_id, entry, "running", text)

            await self._phase(run_id, entry, "running", f"model {n}/{of}: starting")
            cfg = pick_config(
                owner, owner.llm, base_url, model, entry.get("context_size"), server=server
            )
            facts = sampling_facts(cfg)
            await store.set_model(model_id, facts=facts)
            played: list[_Played] = []
            # the host is sampled only while the app is paused: else its own load mixes in
            lock = app.benchmark_lock.state
            sampling = lock.pauses if lock is not None else False
            for position, level in enumerate(levels, 1):
                here = _Played(await store.add_level(model_id, position, level), level)
                sampler = HardwareSampler(app, self._sample()) if sampling else None
                if sampler is not None:
                    await sampler.start()
                try:
                    for attempt in range(1, attempts + 1):
                        started = time.monotonic()
                        if decision:
                            outcomes, calls = await decide.play_decisions(
                                self.cases(),
                                owner=owner,
                                base_url=base_url,
                                server=server,
                                model=model,
                                transport=app._llm_transport,
                                progress=playing,
                                level=level,  # type: ignore[arg-type]
                            )
                            invalid = sum(1 for o in outcomes if o.invalid)
                        else:
                            outcomes = await play_scenarios(
                                scenarios,
                                owner=owner,
                                base_url=base_url,
                                server=server,
                                model=model,
                                context_size=entry.get("context_size"),
                                transport=app._llm_transport,
                                progress=playing,
                                level=level,  # type: ignore[arg-type]
                            )
                            calls = [c for o in outcomes for c in o.llm_calls]
                            invalid = None
                        for outcome in outcomes:
                            await store.add_scenario(
                                model_id, {**outcome.row(), "attempt": attempt}
                            )
                        here.attempts.append(outcomes)
                        here.speeds.append(speed(calls, time.monotonic() - started))
                        if invalid is not None:
                            here.invalid += invalid
                        await self._store_level(here, decision, model_id)
                finally:
                    if sampler is not None:
                        await sampler.stop()
                        await self._store_hardware(here.id, model_id, sampler, facts)
                played.append(here)

            if not decision:
                await self._phase(
                    run_id, entry, "judging", f"model {n}/{of}: judge rates the dialogs"
                )
            pass_score = run["pass_score"]
            for here in played:
                if not decision:
                    for k, outcomes in enumerate(here.attempts, 1):
                        await judge_dialogs(outcomes, owner=owner, transport=app._llm_transport)
                        for outcome in outcomes:
                            if outcome.judge is not None:
                                await store.update_scenario(
                                    model_id,
                                    outcome.scenario.id,
                                    here.level,
                                    attempt=k,
                                    score=outcome.score,
                                    judge=outcome.judge,
                                )
                scores = await self._store_level(here, decision, model_id)
                rated = (decision_verdict if decision else verdict)(scores, pass_score)
                rows = await store.scenario_rows(model_id, here.level)
                summary = level_summary(rows, pass_score)
                await store.set_level(here.id, verdict=rated, summary=summary)
            await store.set_model(model_id, status="done", phase="", finished_at=time.time())
        except asyncio.CancelledError:
            raise
        except JudgeFailed as exc:
            await self._failed(run_id, entry, str(exc))
        except Exception as exc:
            log.warning("benchmark: %s failed: %s", model, exc)
            await self._failed(run_id, entry, f"{type(exc).__name__}: {exc}")
        else:
            app.events.publish(
                "benchmark.progress",
                {"run_id": run_id, "model_id": model_id, "status": "done", "phase": ""},
            )

    async def _store_hardware(
        self, level_id: int, model_id: int, sampler: HardwareSampler, facts: dict[str, Any]
    ) -> None:
        """Keep the readings of a level, with the peak and average of each."""
        await self.store.add_samples(level_id, sampler.samples)
        await self.store.set_level(level_id, hardware=stats(sampler.samples))
        if sampler.gpus and sampler.gpus != facts["gpus"]:
            facts["gpus"] = sampler.gpus
            await self.store.set_model(model_id, facts=facts)

    async def _store_level(self, here: _Played, decision: bool, model_id: int) -> dict[str, float]:
        """Store the level's numbers over the attempts played so far (the median of each
        category's score and of the speed, with every attempt kept for the spread); returns the
        scores."""
        per_attempt = [
            {"scores": self._scores(o, decision), "speed": sp}
            for o, sp in zip(here.attempts, here.speeds, strict=True)
        ]
        scores = aggregate_scores(a["scores"] for a in per_attempt)
        fields: dict[str, Any] = {
            "scores": scores,
            "speed": aggregate_speed(here.speeds),
            "per_attempt": per_attempt,
        }
        if decision:
            fields["invalid"] = here.invalid
        await self.store.set_level(here.id, **fields)
        return scores

    @staticmethod
    def _scores(outcomes: list[Any], decision: bool) -> dict[str, float]:
        if decision:
            return category_scores((o.case.category, o.score) for o in outcomes)
        return category_scores((o.scenario.category, o.score) for o in outcomes)

    async def _failed(self, run_id: int, entry: dict[str, Any], error: str) -> None:
        await self.store.set_model(
            entry["id"], status="failed", phase="", finished_at=time.time(), error=error
        )
        self.app.events.publish(
            "benchmark.progress",
            {"run_id": run_id, "model_id": entry["id"], "status": "failed", "phase": ""},
        )

    def _sample(self) -> float:
        return self._sample_s if self._sample_s is not None else SAMPLE_S
