"""Benchmark runs in SQLite (migrations 0027, 0030): runs, their models (each played as a chat
model or as a decision model), the scenarios (or decision cases) of a model."""

from __future__ import annotations

import json
import time
from collections.abc import Sequence
from typing import Any, Literal, NamedTuple

from ..db import Database

Role = Literal["chat", "decision"]


class Pick(NamedTuple):
    """A model to run: where it is, its name, and how it is played (a chat model, or a decision
    model with only the decision cases)."""

    base_url: str
    model: str
    role: Role = "chat"


def _loads(raw: Any) -> Any:
    return json.loads(raw) if raw else None


def _model(row: Any) -> dict[str, Any]:
    out = dict(row)
    for key in ("scores", "speed", "verdict"):
        out[key] = _loads(out[key])
    return out


class BenchmarkStore:
    def __init__(self, db: Database):
        self.db = db

    # ------------------------------------------------------------------ writing

    async def create_run(self, models: Sequence[Pick], *, judge: str, pass_score: int) -> int:
        """A new run with its models queued, in order."""
        run_id = await self.db.execute(
            "INSERT INTO benchmark_runs (status, started_at, judge, pass_score) "
            "VALUES ('running', ?, ?, ?)",
            (time.time(), judge, pass_score),
        )
        await self.db.executemany(
            "INSERT INTO benchmark_models (run_id, position, base_url, model, role, status) "
            "VALUES (?, ?, ?, ?, ?, 'queued')",
            [(run_id, i, *Pick(*pick)) for i, pick in enumerate(models, 1)],
        )
        return run_id

    async def finish_run(self, run_id: int, status: str, error: str | None = None) -> None:
        await self.db.write(
            "UPDATE benchmark_runs SET status = ?, finished_at = ?, error = ? WHERE id = ?",
            (status, time.time(), error, run_id),
        )

    async def set_model(self, model_id: int, **fields: Any) -> None:
        """Update a model row; JSON columns (scores, speed, verdict) take Python values."""
        allowed = {
            "status",
            "phase",
            "started_at",
            "finished_at",
            "scores",
            "speed",
            "verdict",
            "invalid",
            "error",
        }
        assert set(fields) <= allowed, set(fields) - allowed
        values = [
            json.dumps(v) if k in ("scores", "speed", "verdict") else v for k, v in fields.items()
        ]
        sets = ", ".join(f"{k} = ?" for k in fields)
        await self.db.write(f"UPDATE benchmark_models SET {sets} WHERE id = ?", (*values, model_id))

    async def add_scenario(self, model_id: int, row: dict[str, Any]) -> None:
        await self.db.write(
            "INSERT INTO benchmark_scenarios (model_id, scenario_id, category, title, score, "
            "checks, judge, transcript, duration_s, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
            ),
        )

    async def update_scenario(self, model_id: int, scenario_id: str, **fields: Any) -> None:
        """Set `score`, `judge` (a dict) or `error` of one stored scenario."""
        values = [json.dumps(v) if k == "judge" else v for k, v in fields.items()]
        sets = ", ".join(f"{k} = ?" for k in fields)
        await self.db.write(
            f"UPDATE benchmark_scenarios SET {sets} WHERE model_id = ? AND scenario_id = ?",
            (*values, model_id, scenario_id),
        )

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
            dict(r) for r in await self.db.fetchall("SELECT * FROM benchmark_runs ORDER BY id DESC")
        ]
        for run in runs:
            run["models"] = await self._models(run["id"])
        return runs

    async def run(self, run_id: int) -> dict[str, Any] | None:
        row = await self.db.fetchone("SELECT * FROM benchmark_runs WHERE id = ?", (run_id,))
        if row is None:
            return None
        out = dict(row)
        out["models"] = await self._models(run_id)
        return out

    async def _models(self, run_id: int) -> list[dict[str, Any]]:
        rows = await self.db.fetchall(
            "SELECT * FROM benchmark_models WHERE run_id = ? ORDER BY position", (run_id,)
        )
        return [_model(r) for r in rows]

    async def model(self, model_id: int) -> dict[str, Any] | None:
        """One model of a run with every scenario it played."""
        row = await self.db.fetchone("SELECT * FROM benchmark_models WHERE id = ?", (model_id,))
        if row is None:
            return None
        out = _model(row)
        scenarios = await self.db.fetchall(
            "SELECT * FROM benchmark_scenarios WHERE model_id = ? ORDER BY id", (model_id,)
        )
        out["scenarios"] = [
            {**dict(s), "checks": _loads(s["checks"]), "judge": _loads(s["judge"])}
            for s in scenarios
        ]
        return out
