"""Benchmark runs in SQLite (migrations 0027, 0030-0032, 0035, 0040): runs, their models (each
played as a chat model or as a decision model, on a server of Settings → LLM servers), the thinking
levels a model was played at (each with its scores, speed and verdict), and the scenarios (or
decision cases) it played at each level, once per attempt. A model of a run is a stored result of
that server + model: results are compared across runs."""

from __future__ import annotations

import json
import time
from collections.abc import Sequence
from typing import Any, Literal, NamedTuple

from ..db import Database
from .score import level_spread, scenario_stats

Role = Literal["chat", "decision"]


class Pick(NamedTuple):
    """A model to run: where it is, its name, and how it is played (a chat model, or a decision
    model with only the decision cases)."""

    base_url: str
    model: str
    role: Role = "chat"
    context_size: int | None = None
    """The context window typed for a chat model (the scratch app is sized from it); none for a
    decision model."""
    server: str = ""
    """The name of the server in Settings → LLM servers (`base_url` is its address then)."""


def _loads(raw: Any) -> Any:
    return json.loads(raw) if raw else None


def _run(row: Any) -> dict[str, Any]:
    out = dict(row)
    out["levels"] = _loads(out["levels"])
    return out


LEVEL_JSON = ("scores", "speed", "verdict", "summary", "per_attempt", "hardware")


def _level(row: Any) -> dict[str, Any]:
    """A level row with its JSON read; `spread` (lowest and highest over the attempts) is made
    from the stored per-attempt numbers, which are not passed on."""
    out = dict(row)
    for key in LEVEL_JSON:
        out[key] = _loads(out[key])
    out["spread"] = level_spread(out.pop("per_attempt") or [])
    return out


def _model_row(row: Any) -> dict[str, Any]:
    out = dict(row)
    out["facts"] = _loads(out["facts"])
    return out


class BenchmarkStore:
    def __init__(self, db: Database):
        self.db = db

    # ------------------------------------------------------------------ writing

    async def create_run(
        self,
        models: Sequence[Pick],
        *,
        judge: str,
        pass_score: int,
        levels: Sequence[str],
        attempts: int = 1,
    ) -> int:
        """A new run with its models queued, in order; `levels` are the thinking levels ticked and
        `attempts` how many times each scenario is played."""
        run_id = await self.db.execute(
            "INSERT INTO benchmark_runs (status, started_at, judge, pass_score, levels, attempts) "
            "VALUES ('running', ?, ?, ?, ?, ?)",
            (time.time(), judge, pass_score, json.dumps(list(levels)), attempts),
        )
        await self.db.executemany(
            "INSERT INTO benchmark_models "
            "(run_id, position, base_url, model, role, context_size, server, status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')",
            [(run_id, i, *Pick(*pick)) for i, pick in enumerate(models, 1)],
        )
        return run_id

    async def fill_servers(self, servers: dict[str, str]) -> int:
        """Name the server of the models played before 0.22.0: `servers` maps an address (without
        a trailing slash) to the name of the server at it. Models at no such address keep none.
        Returns how many were named."""
        named = 0
        for url, name in servers.items():
            named += await self.db.write(
                "UPDATE benchmark_models SET server = ? "
                "WHERE server IS NULL AND rtrim(base_url, '/') = ?",
                (name, url),
            )
        return named

    async def finish_run(self, run_id: int, status: str, error: str | None = None) -> None:
        await self.db.write(
            "UPDATE benchmark_runs SET status = ?, finished_at = ?, error = ? WHERE id = ?",
            (status, time.time(), error, run_id),
        )

    async def set_model(self, model_id: int, **fields: Any) -> None:
        """Update a model row."""
        allowed = {"status", "phase", "started_at", "finished_at", "levels_note", "error", "facts"}
        assert set(fields) <= allowed, set(fields) - allowed
        values = [json.dumps(v) if k == "facts" else v for k, v in fields.items()]
        sets = ", ".join(f"{k} = ?" for k in fields)
        await self.db.write(f"UPDATE benchmark_models SET {sets} WHERE id = ?", (*values, model_id))

    async def add_level(self, model_id: int, position: int, level: str) -> int:
        """A thinking level the model is played at; returns its id."""
        return await self.db.execute(
            "INSERT INTO benchmark_levels (model_id, position, level) VALUES (?, ?, ?)",
            (model_id, position, level),
        )

    async def set_level(self, level_id: int, **fields: Any) -> None:
        """Update a level row; JSON columns (scores, speed, verdict, summary, per_attempt,
        hardware) take Python values."""
        allowed = {*LEVEL_JSON, "invalid"}
        assert set(fields) <= allowed, set(fields) - allowed
        values = [json.dumps(v) if k in LEVEL_JSON else v for k, v in fields.items()]
        sets = ", ".join(f"{k} = ?" for k in fields)
        await self.db.write(f"UPDATE benchmark_levels SET {sets} WHERE id = ?", (*values, level_id))

    async def add_scenario(self, model_id: int, row: dict[str, Any]) -> None:
        await self.db.write(
            "INSERT INTO benchmark_scenarios (model_id, scenario_id, category, title, score, "
            "checks, judge, transcript, duration_s, error, level, reasoning_chars, tokens_out, "
            "answer_issue, attempt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                model_id,
                row["scenario_id"],
                row["category"],
                row["title"],
                row["score"],
                json.dumps(row["checks"]),
                json.dumps(row["judge"]) if row.get("judge") else None,
                row.get("transcript", ""),
                row.get("duration_s", 0.0),
                row.get("error"),
                row.get("level"),
                row.get("reasoning_chars"),
                row.get("tokens_out"),
                row.get("answer_issue"),
                row.get("attempt", 1),
            ),
        )

    async def update_scenario(
        self, model_id: int, scenario_id: str, level: str | None, *, attempt: int = 1, **fields: Any
    ) -> None:
        """Set `score`, `judge` (a dict) or `error` of one stored scenario (played at `level`, in
        the given attempt)."""
        values = [json.dumps(v) if k == "judge" else v for k, v in fields.items()]
        sets = ", ".join(f"{k} = ?" for k in fields)
        await self.db.write(
            f"UPDATE benchmark_scenarios SET {sets} "
            "WHERE model_id = ? AND scenario_id = ? AND level IS ? AND attempt = ?",
            (*values, model_id, scenario_id, level, attempt),
        )

    async def add_samples(self, level_id: int, samples: Sequence[dict[str, Any]]) -> None:
        """The hardware readings taken while a level was played."""
        cols = ("ts", "gpu_util", "vram_used", "vram_total", "power_w", "cpu", "ram_used")
        cols = (*cols, "ram_total")
        await self.db.executemany(
            f"INSERT INTO benchmark_samples (level_id, {', '.join(cols)}) "
            f"VALUES (?, {', '.join('?' * len(cols))})",
            [(level_id, *(s.get(c) for c in cols)) for s in samples],
        )

    async def samples(self, model_id: int) -> list[dict[str, Any]]:
        """Every hardware reading of a model, by level and time."""
        rows = await self.db.fetchall(
            "SELECT s.*, l.level FROM benchmark_samples s JOIN benchmark_levels l "
            "ON l.id = s.level_id WHERE l.model_id = ? ORDER BY l.position, l.id, s.ts, s.id",
            (model_id,),
        )
        return [dict(r) for r in rows]

    async def scenario_rows(self, model_id: int, level: str | None) -> list[dict[str, Any]]:
        """The scenarios a model played at `level`, as stored (every attempt)."""
        rows = await self.db.fetchall(
            "SELECT * FROM benchmark_scenarios WHERE model_id = ? AND level IS ? ORDER BY id",
            (model_id, level),
        )
        return [dict(r) for r in rows]

    async def close_run(self, run_id: int, status: str, error: str | None = None) -> None:
        """End a run: its models that did not finish are stored as stopped (with the reason),
        and the run gets `status`."""
        await self.db.write(
            "UPDATE benchmark_models SET status = 'stopped', phase = '', finished_at = ?, "
            "error = ? WHERE run_id = ? AND status IN ('queued', 'running', 'judging')",
            (time.time(), error, run_id),
        )
        await self.finish_run(run_id, status, error)

    async def mark_interrupted(self, run_id: int) -> None:
        """The app stopped during this run: it and its unfinished models are marked so."""
        await self.close_run(run_id, "interrupted", "the app stopped during the run")

    async def running_ids(self) -> list[int]:
        rows = await self.db.fetchall("SELECT id FROM benchmark_runs WHERE status = 'running'")
        return [int(r["id"]) for r in rows]

    async def delete_run(self, run_id: int) -> bool:
        row = await self.db.fetchone("SELECT status FROM benchmark_runs WHERE id = ?", (run_id,))
        if row is None:
            return False
        await self.db.write("DELETE FROM benchmark_runs WHERE id = ?", (run_id,))
        return True

    # ------------------------------------------------------------------ reading

    async def runs(self) -> list[dict[str, Any]]:
        """Newest first, each with its models (without their scenarios)."""
        runs = [
            _run(r) for r in await self.db.fetchall("SELECT * FROM benchmark_runs ORDER BY id DESC")
        ]
        for run in runs:
            run["models"] = await self._models(run["id"])
        return runs

    async def run(self, run_id: int) -> dict[str, Any] | None:
        row = await self.db.fetchone("SELECT * FROM benchmark_runs WHERE id = ?", (run_id,))
        if row is None:
            return None
        out = _run(row)
        out["models"] = await self._models(run_id)
        return out

    async def _models(self, run_id: int) -> list[dict[str, Any]]:
        rows = await self.db.fetchall(
            "SELECT * FROM benchmark_models WHERE run_id = ? ORDER BY position", (run_id,)
        )
        levels = await self.db.fetchall(
            "SELECT l.* FROM benchmark_levels l JOIN benchmark_models m ON m.id = l.model_id "
            "WHERE m.run_id = ? ORDER BY l.position, l.id",
            (run_id,),
        )
        by: dict[int, list[dict[str, Any]]] = {}
        for row in levels:
            by.setdefault(int(row["model_id"]), []).append(_level(row))
        return [{**_model_row(r), "levels": by.get(int(r["id"]), [])} for r in rows]

    async def scenario_stats(self, run_ids: Sequence[int]) -> list[dict[str, Any]]:
        """Per (model, level, scenario) of these runs, over its attempts (score.scenario_stats)."""
        marks = ", ".join("?" * len(run_ids))
        rows = await self.db.fetchall(
            "SELECT s.model_id, s.level, s.scenario_id, s.category, s.title, s.score, "
            "s.duration_s, s.error, s.attempt FROM benchmark_scenarios s "
            f"JOIN benchmark_models m ON m.id = s.model_id WHERE m.run_id IN ({marks}) "
            "ORDER BY s.id",
            tuple(run_ids),
        )
        return scenario_stats(dict(r) for r in rows)

    # ------------------------------------------------------------------ results, for comparing

    async def results(self) -> list[dict[str, Any]]:
        """Every stored result (a model of a run), newest first: the model row without its facts,
        with the run's start, status and attempts, the levels it played and how many scenarios
        (or cases) it played."""
        rows = await self.db.fetchall(
            "SELECT m.id, m.run_id, m.server, m.base_url, m.model, m.role, m.context_size, "
            "m.status, m.started_at, m.finished_at, r.started_at AS run_started_at, "
            "r.status AS run_status, r.attempts, "
            "(SELECT COUNT(DISTINCT s.scenario_id) FROM benchmark_scenarios s "
            "WHERE s.model_id = m.id) AS scenarios "
            "FROM benchmark_models m JOIN benchmark_runs r ON r.id = m.run_id "
            "ORDER BY r.started_at DESC, m.run_id DESC, m.position"
        )
        levels = await self.db.fetchall(
            "SELECT model_id, level FROM benchmark_levels ORDER BY position, id"
        )
        by: dict[int, list[str | None]] = {}
        for row in levels:
            by.setdefault(int(row["model_id"]), []).append(row["level"])
        return [{**dict(r), "levels": by.get(int(r["id"]), [])} for r in rows]

    async def results_by_ids(self, model_ids: Sequence[int]) -> list[dict[str, Any]]:
        """These results (models of runs) with their levels and their run (without its models),
        in the order asked; an id that is not stored is left out."""
        out: list[dict[str, Any]] = []
        runs: dict[int, dict[str, Any] | None] = {}
        for model_id in model_ids:
            row = await self.db.fetchone("SELECT * FROM benchmark_models WHERE id = ?", (model_id,))
            if row is None:
                continue
            result = _model_row(row)
            levels = await self.db.fetchall(
                "SELECT * FROM benchmark_levels WHERE model_id = ? ORDER BY position, id",
                (model_id,),
            )
            result["levels"] = [_level(r) for r in levels]
            run_id = int(result["run_id"])
            if run_id not in runs:
                head = await self.db.fetchone(
                    "SELECT * FROM benchmark_runs WHERE id = ?", (run_id,)
                )
                runs[run_id] = _run(head) if head is not None else None
            result["run"] = runs[run_id]
            out.append(result)
        return out

    async def result_scenarios(self, model_ids: Sequence[int]) -> list[dict[str, Any]]:
        """The stored scenario rows of these results (every attempt), without the transcripts."""
        marks = ", ".join("?" * len(model_ids))
        rows = await self.db.fetchall(
            "SELECT model_id, level, scenario_id, category, title, score, duration_s, error, "
            "attempt, reasoning_chars, tokens_out, answer_issue FROM benchmark_scenarios "
            f"WHERE model_id IN ({marks}) ORDER BY id",
            tuple(model_ids),
        )
        return [dict(r) for r in rows]

    async def model(self, model_id: int) -> dict[str, Any] | None:
        """One model of a run with every scenario it played."""
        row = await self.db.fetchone("SELECT * FROM benchmark_models WHERE id = ?", (model_id,))
        if row is None:
            return None
        out = _model_row(row)
        levels = await self.db.fetchall(
            "SELECT * FROM benchmark_levels WHERE model_id = ? ORDER BY position, id", (model_id,)
        )
        out["levels"] = [_level(r) for r in levels]
        scenarios = await self.db.fetchall(
            "SELECT * FROM benchmark_scenarios WHERE model_id = ? ORDER BY id", (model_id,)
        )
        out["scenarios"] = [
            {**dict(s), "checks": _loads(s["checks"]), "judge": _loads(s["judge"])}
            for s in scenarios
        ]
        return out
