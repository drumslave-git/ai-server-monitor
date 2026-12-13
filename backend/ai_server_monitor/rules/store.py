"""The rules and their firings in the database (migration 0042)."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Any

from ..db import Database
from .schemas import RuleError

INTERRUPTED = "the service stopped"

_FIRING = "SELECT f.*, r.name AS rule_name FROM rule_firings f JOIN rules r ON r.id = f.rule_id"


def _rule(row: Any) -> dict[str, Any]:
    out = dict(row)
    out["enabled"] = bool(out["enabled"])
    out["conditions"] = json.loads(out["conditions"])
    out["actions"] = json.loads(out["actions"])
    return out


def firing_status(results: list[dict[str, Any]], finished: float | None) -> str:
    """running while its actions run; failed when one failed or was interrupted; else ok
    (skipped actions are not failures: the owner switched the rule off)."""
    if finished is None:
        return "running"
    bad = any(r["status"] in ("failed", "interrupted") for r in results)
    return "failed" if bad else "ok"


def _firing(row: Any) -> dict[str, Any]:
    out = dict(row)
    out["results"] = json.loads(out["results"])
    out["status"] = firing_status(out["results"], out["finished"])
    return out


class RuleStore:
    def __init__(self, db: Database):
        self.db = db

    # ------------------------------------------------------------------ rules

    async def list(self, check: str | None = None) -> list[dict[str, Any]]:
        """The rules (of `check`, or all) by check and name, each with its last firing."""
        rows = await self.db.fetchall(
            "SELECT * FROM rules WHERE (? IS NULL OR check_slug = ?) ORDER BY check_slug, name",
            (check, check),
        )
        rules = [_rule(r) for r in rows]
        last = await self._last_firings([r["id"] for r in rules])
        for rule in rules:
            rule["last_firing"] = last.get(rule["id"])
        return rules

    async def get(self, rule_id: int) -> dict[str, Any] | None:
        row = await self.db.fetchone("SELECT * FROM rules WHERE id = ?", (rule_id,))
        if row is None:
            return None
        rule = _rule(row)
        rule["last_firing"] = (await self._last_firings([rule_id])).get(rule_id)
        return rule

    async def enabled(self, rule_id: int) -> bool | None:
        """Whether the rule is switched on; None when it is gone."""
        row = await self.db.fetchone("SELECT enabled FROM rules WHERE id = ?", (rule_id,))
        return None if row is None else bool(row["enabled"])

    async def enabled_for(self, check: str) -> list[dict[str, Any]]:
        rows = await self.db.fetchall(
            "SELECT * FROM rules WHERE check_slug = ? AND enabled = 1 ORDER BY id", (check,)
        )
        return [_rule(r) for r in rows]

    async def create(self, data: dict[str, Any]) -> int:
        now = time.time()
        try:
            return await self.db.execute(
                "INSERT INTO rules (name, enabled, check_slug, conditions, actions, created, "
                "updated) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    data["name"],
                    int(data["enabled"]),
                    data["check_slug"],
                    json.dumps(data["conditions"]),
                    json.dumps(data["actions"]),
                    now,
                    now,
                ),
            )
        except sqlite3.IntegrityError:
            raise RuleError(f"a rule named {data['name']!r} exists") from None

    async def update(self, rule_id: int, changes: dict[str, Any]) -> None:
        sets, params = ["updated = ?"], [time.time()]
        for key, value in changes.items():
            sets.append(f"{key} = ?")
            if key in ("conditions", "actions"):
                params.append(json.dumps(value))
            elif key == "enabled":
                params.append(int(value))
            else:
                params.append(value)
        try:
            await self.db.write(
                f"UPDATE rules SET {', '.join(sets)} WHERE id = ?", (*params, rule_id)
            )
        except sqlite3.IntegrityError:
            raise RuleError(f"a rule named {changes.get('name')!r} exists") from None

    async def delete(self, rule_id: int) -> bool:
        """Delete the rule; its firings go with it (ON DELETE CASCADE)."""
        return await self.db.write("DELETE FROM rules WHERE id = ?", (rule_id,)) > 0

    # ------------------------------------------------------------------ firings

    async def start_firing(
        self, rule_id: int, run_id: int, check: str, results: list[dict[str, Any]]
    ) -> int | None:
        """The new firing's id; None when the rule was deleted since it was read (its firings
        would go with it)."""
        try:
            return await self.db.execute(
                "INSERT INTO rule_firings (rule_id, run_id, check_slug, ts, results) "
                "VALUES (?, ?, ?, ?, ?)",
                (rule_id, run_id, check, time.time(), json.dumps(results)),
            )
        except sqlite3.IntegrityError:
            if await self.enabled(rule_id) is None:
                return None
            raise

    async def save_results(
        self, firing_id: int, results: list[dict[str, Any]], *, finished: bool = False
    ) -> None:
        await self.db.write(
            "UPDATE rule_firings SET results = ?, finished = ? WHERE id = ?",
            (json.dumps(results), time.time() if finished else None, firing_id),
        )

    async def get_firing(self, firing_id: int) -> dict[str, Any] | None:
        row = await self.db.fetchone(f"{_FIRING} WHERE f.id = ?", (firing_id,))
        return _firing(row) if row else None

    async def firings(
        self, *, rule: int | None = None, check: str | None = None, limit: int = 50
    ) -> list[dict[str, Any]]:
        """Newest first; only those of `rule` / `check` when given."""
        rows = await self.db.fetchall(
            f"{_FIRING} WHERE (? IS NULL OR f.rule_id = ?) AND (? IS NULL OR f.check_slug = ?) "
            "ORDER BY f.ts DESC, f.id DESC LIMIT ?",
            (rule, rule, check, check, limit),
        )
        return [_firing(r) for r in rows]

    async def _last_firings(self, rule_ids: list[int]) -> dict[int, dict[str, Any]]:
        if not rule_ids:
            return {}
        marks = ", ".join("?" * len(rule_ids))
        rows = await self.db.fetchall(
            f"{_FIRING} WHERE f.id IN (SELECT MAX(id) FROM rule_firings "
            f"WHERE rule_id IN ({marks}) GROUP BY rule_id)",
            rule_ids,
        )
        return {int(r["rule_id"]): _firing(r) for r in rows}

    async def mark_interrupted(self) -> int:
        """At start: firings the last stop left running. Their actions that had not finished
        are marked interrupted (a host command or MCP call that was running is closed in the
        action log by `ActionService.close_interrupted`). Returns how many."""
        rows = await self.db.fetchall("SELECT id, results FROM rule_firings WHERE finished IS NULL")
        for row in rows:
            results = json.loads(row["results"])
            for result in results:
                if result["status"] == "pending":
                    result.update(status="interrupted", detail=INTERRUPTED)
            await self.save_results(int(row["id"]), results, finished=True)
        return len(rows)
