"""Runs a benchmark: the owner's list of models, one after another, each on a free GPU.

Per chat model: its scenarios run in scratch apps (`runner.play_scenarios`), as many times
(attempts) as the run asked, at each thinking level ticked -> the model is unloaded and the
backend confirms it is gone -> the judge model rates the dialogs of every attempt -> the verdict
(from the median over the attempts) is computed and stored -> (after the last model of the run,
and between models) the judge is unloaded too. Per decision model: its decision cases run in one
scratch app per attempt (`decide.py`) -> the model is unloaded -> the verdict is stored; no judge.
The whole run holds the benchmark lock (`lock.py`): nothing else uses the models.

A model that fails (the backend errors, the judge gives no rating, it cannot be unloaded) is
stored as failed with the reason, and the run goes on with the next one. Stop cancels the task.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

import httpx
from pydantic import SecretStr

from ..agent.models import worker_config
from ..llm.modelinfo import read_loaded, read_model_info
from . import decide
from .facts import read_facts
from .hardware import SAMPLE_S, HardwareSampler, stats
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
from .scratch import scratch_settings
from .store import BenchmarkStore, Pick
from .unload import POLL_S, list_models, unload

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

BUSY = "A chat answer or a job run is in progress: wait until it ends, then start the benchmark."
NO_JUDGE = "Pick a judge model first (Settings → Benchmarks)."


class CannotStart(RuntimeError):
    """The run cannot start now; the message says why (shown to the owner)."""


@dataclass
class Backend:
    """An endpoint the app already uses (the main and the worker model), with its key."""

    base_url: str
    api_key: str
    used_by: list[str] = field(default_factory=list)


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
    def __init__(
        self, app: AppContext, *, poll_s: float | None = None, sample_s: float | None = None
    ):
        self.app = app
        self.store = BenchmarkStore(app.db)
        self._poll_s = poll_s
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
        """The endpoints of the main and the worker model (the worker's, when it has its own)."""
        settings = self.app.settings
        found: dict[str, Backend] = {}
        for label, cfg in (("Main model", settings.llm), ("Worker model", worker_config(settings))):
            url = cfg.base_url.strip().rstrip("/")
            if not url:
                continue
            backend = found.setdefault(url, Backend(url, cfg.api_key.get_secret_value()))
            if label not in backend.used_by:
                backend.used_by.append(label)
        return list(found.values())

    def _client(self) -> httpx.AsyncClient:
        timeout = self.app.settings.llm.timeout.total_seconds()
        return httpx.AsyncClient(timeout=timeout, transport=self.app._llm_transport)

    async def listing(self) -> list[dict[str, Any]]:
        """Every backend with the models it offers (or why it could not be asked)."""
        out: list[dict[str, Any]] = []
        async with self._client() as client:
            for backend in self.backends():
                item: dict[str, Any] = {
                    "base_url": backend.base_url,
                    "used_by": backend.used_by,
                    "models": [],
                    "error": None,
                }
                try:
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
        """At app start: a run the last stop left unfinished is marked interrupted."""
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

    async def begin(
        self,
        picks: Sequence[tuple[str, ...]],
        levels: Sequence[str] = ("auto",),
        attempts: int = 1,
    ) -> int:
        """Start a run over `picks` ((base_url, model[, role]), in order; the role is "chat" when
        left out) at the thinking `levels` ticked (each model plays every scenario at each, in the
        order of `LEVELS`), `attempts` times over; returns its id at once."""
        app = self.app
        app.guard()  # a run is going (BenchmarkRunning) or the emergency stop is on: 409
        if not picks:
            raise CannotStart("Pick at least one model.")
        if not levels:
            raise CannotStart("Tick at least one thinking level.")
        if unknown_level := next((lv for lv in levels if lv not in LEVELS), None):
            raise CannotStart(f"Not a thinking level: {unknown_level}")
        if not 1 <= attempts <= MAX_ATTEMPTS:
            raise CannotStart(f"Attempts per scenario: 1 to {MAX_ATTEMPTS}.")
        ticked = [lv for lv in LEVELS if lv in levels]
        chosen = [Pick(*p) for p in picks]
        judge = app.settings.benchmark.judge_model.strip()
        if not judge and any(p.role == "chat" for p in chosen):
            raise CannotStart(NO_JUDGE)  # only the chat models' dialogs are rated by it
        known = {b.base_url for b in self.backends()}
        unknown = sorted({p.base_url for p in chosen if p.base_url.rstrip("/") not in known})
        if unknown:
            raise CannotStart(f"Not a backend of the main or the worker model: {unknown[0]}")
        if app.chat.busy() or await app.jobs.store.running_runs():
            raise CannotStart(BUSY)
        chosen = [p._replace(base_url=p.base_url.rstrip("/")) for p in chosen]
        run_id = await self.store.create_run(
            chosen,
            judge=judge,
            pass_score=app.settings.benchmark.pass_score,
            levels=ticked,
            attempts=attempts,
        )
        try:
            await app.benchmark_lock.acquire(run_id)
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
            async with self._client() as client:
                for position, entry in enumerate(run["models"]):
                    await self._model(client, run, entry, position + 1, len(run["models"]))
                    if position + 1 < len(run["models"]) and self._judged(run, position):
                        await self._unload_judge(client, run["models"][position]["id"])
                if run["models"] and self._judged(run, len(run["models"]) - 1):
                    await self._unload_judge(client, run["models"][-1]["id"])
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

    @staticmethod
    def _judged(run: dict[str, Any], position: int) -> bool:
        """Did the model at `position` leave the judge loaded? Only a chat model has its dialogs
        rated."""
        return run["models"][position]["role"] == "chat"

    def _owner(self, base_url: str) -> Any:
        """The owner's settings with the key of the backend this model is on."""
        settings = self.app.settings
        key = next((b.api_key for b in self.backends() if b.base_url == base_url), "")
        llm = settings.llm.model_copy(update={"api_key": SecretStr(key)})
        return settings.model_copy(update={"llm": llm})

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

    async def _levels(self, run: dict[str, Any], entry: dict[str, Any], owner: Any) -> list[str]:
        """The thinking levels this model is played at: the ones ticked, except for a model its
        backend says does not think (Ollama lists the capabilities): `reasoning_effort` changes
        nothing there, so it is played once, at the first level ticked, and the model says so."""
        ticked: list[str] = list(run["levels"] or ["auto"])
        if len(ticked) > 1:
            cfg = scratch_settings(owner, entry["base_url"], entry["model"]).llm
            info = await read_model_info(cfg, transport=self.app._llm_transport, force=True)
            if info is not None and not info.thinks:
                note = f"Does not think: played once, at {ticked[0]}."
                await self.store.set_model(entry["id"], levels_note=note)
                return ticked[:1]
        return ticked

    async def _model(
        self, client: httpx.AsyncClient, run: dict[str, Any], entry: dict[str, Any], n: int, of: int
    ) -> None:
        app, store = self.app, self.store
        run_id, model_id = run["id"], entry["id"]
        base_url, model = entry["base_url"], entry["model"]
        owner = self._owner(base_url)
        key = owner.llm.api_key.get_secret_value()
        decision = entry["role"] == "decision"
        scenarios = self.cases() if decision else self.scenarios()
        await store.set_model(model_id, started_at=time.time())
        try:
            levels = await self._levels(run, entry, owner)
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

            async def waiting(text: str) -> None:
                await self._phase(run_id, entry, "running", f"model {n}/{of}: {text}")

            await self._phase(run_id, entry, "running", f"model {n}/{of}: starting")
            cfg = scratch_settings(owner, base_url, model).llm
            facts = await read_facts(cfg, transport=app._llm_transport)
            await store.set_model(model_id, facts=facts)
            played: list[_Played] = []
            for position, level in enumerate(levels, 1):
                here = _Played(await store.add_level(model_id, position, level), level)
                sampler = HardwareSampler(app, self._sample())
                await sampler.start()
                try:
                    for attempt in range(1, attempts + 1):
                        started = time.monotonic()
                        if decision:
                            outcomes, calls = await decide.play_decisions(
                                self.cases(),
                                owner=owner,
                                base_url=base_url,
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
                                model=model,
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
                        if position == 1 and attempt == 1:
                            await self._loaded(model_id, cfg, facts)
                finally:
                    await sampler.stop()
                    await self._store_hardware(here.id, model_id, sampler, facts)
                played.append(here)

            await self._phase(run_id, entry, "running", f"model {n}/{of}: unloading {model}")
            await unload(client, base_url, model, key, waiting=waiting, poll_s=self._poll())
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

    async def _loaded(self, model_id: int, cfg: Any, facts: dict[str, Any]) -> None:
        """The model is loaded now: ask the backend which context it loaded it with."""
        backend, context = await read_loaded(cfg, transport=self.app._llm_transport)
        if context is not None:
            facts["context_loaded"] = context
            facts["backend"] = facts["backend"] or backend
            await self.store.set_model(model_id, facts=facts)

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

    async def _unload_judge(self, client: httpx.AsyncClient, model_id: int) -> None:
        """The judge leaves the GPU before the next model (or the end). A failure is noted on
        the model it followed; the run goes on."""
        cfg = judge_config(self.app.settings)
        try:
            await unload(
                client,
                cfg.base_url,
                cfg.model,
                cfg.api_key.get_secret_value(),
                poll_s=self._poll(),
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("benchmark: could not unload the judge %s: %s", cfg.model, exc)
            await self.store.set_model(model_id, error=f"could not unload the judge: {exc}")

    def _sample(self) -> float:
        return self._sample_s if self._sample_s is not None else SAMPLE_S

    def _poll(self) -> float:
        return self._poll_s if self._poll_s is not None else POLL_S
