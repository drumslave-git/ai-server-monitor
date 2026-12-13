"""The `jobs`, `summary_members` and `job_runs` tables.

A job is a check (a script with its own schedule, run without the language model) or a
summary (the model's write-up over the runs of its member checks). A summary's members are
any checks; they keep their own schedules."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Mapping
from typing import Any

from cron_descriptor import (
    FormatError,
    MissingFieldError,
    Options,
    WrongArgumentError,
    get_description,
)

from ..db import Database
from . import script as scripts
from .examples import Example

INTERRUPTED = "interrupted (the service stopped)"
"""The error of a run the service stopped in the middle of (it is rerun after the start)."""
SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$")
SLUG_MIN, SLUG_MAX = 2, 40
SLUG_RULE = (
    "slug: 2-40 characters, lowercase letters, digits, - and _, parts joined by ':' "
    "(e.g. docker:status)"
)
NOTIFY = ("always", "changed", "warn_crit", "never")
KINDS = ("check", "summary")
_EDITABLE = (
    "name",
    "prompt",
    "script",
    "note",
    "interval_s",
    "cron",
    "enabled",
    "notify",
    "timeout_s",
)
_JOB_COLUMNS = (
    "slug, name, kind, prompt, script, note, interval_s, cron, enabled, timeout_s, params, "
    "example, example_hash, created_by, created, updated, notify"
)
_DOMAINS = (
    "(SELECT json_group_array(name) FROM (SELECT d.name FROM job_domains jd "
    "JOIN mcp_domains d ON d.id = jd.domain_id WHERE jd.job_id = jobs.id ORDER BY d.name)) "
    "AS domains"
)
"""The names of a summary's MCP domains (a JSON array)."""
_MEMBERS = (
    "(SELECT json_group_array(slug) FROM (SELECT j.slug FROM summary_members m "
    "JOIN jobs j ON j.id = m.job_id WHERE m.summary_id = jobs.id ORDER BY m.position)) "
    "AS members"
)
"""A summary's checks in their order (a JSON array)."""
_SUMMARIES = (
    "(SELECT json_group_array(slug) FROM (SELECT s.slug FROM summary_members m "
    "JOIN jobs s ON s.id = m.summary_id WHERE m.job_id = jobs.id ORDER BY s.slug)) "
    "AS summaries"
)
"""The summaries a check is in (a JSON array)."""
_SELECT = f"SELECT {_JOB_COLUMNS}, {_DOMAINS}, {_MEMBERS}, {_SUMMARIES} FROM jobs"
_RUN_COLUMNS = (
    "id, job_slug, trigger, started, finished, status, summary, findings, error, model, "
    "prompt_tokens, completion_tokens, steps, trace_turn, topics, mcp, exit_code, "
    "output_bytes, perf, duration_s, period_start, period_end, chunks"
)
_JSON_RUN_FIELDS = ("findings", "topics", "mcp", "perf", "chunks")


class JobError(Exception):
    """A request about jobs that cannot be done (unknown job, a bad script...)."""


class UnknownDomain(JobError):
    """A domain name that does not exist (the message names the existing ones)."""


def valid_slug(slug: str) -> bool:
    return SLUG_MIN <= len(slug) <= SLUG_MAX and bool(SLUG.match(slug))


def job_dict(row: Any) -> dict[str, Any]:
    out = dict(row)
    out["enabled"] = bool(out["enabled"])
    for key in ("domains", "members", "summaries"):
        out[key] = json.loads(out.get(key) or "[]")
    out["params"] = json.loads(out["params"]) if out.get("params") else {}
    return out


def run_dict(row: Any) -> dict[str, Any]:
    out = dict(row)
    for key in ("findings", "topics", "perf"):
        raw = out.get(key)
        try:
            out[key] = json.loads(raw) if raw else []
        except ValueError:
            out[key] = []
    for key in ("mcp", "chunks"):
        out[key] = json.loads(out[key]) if out.get(key) else None
    started, finished = out.get("started"), out.get("finished")
    if out.get("duration_s") is None:
        out["duration_s"] = round(finished - started, 1) if finished and started else None
    return out


_UNITS = (("days", 86400), ("hours", 3600), ("minutes", 60))
_CRON_WORDS = Options(use_24hour_time_format=True, locale_code="en_US")


def schedule_words(job: Mapping[str, Any]) -> str:
    """The schedule as the Jobs form shows it: "every 6 hours", "at 02:30". Same rules as the
    page's intervalText and scheduleWord (cronstrue there, its Python sibling cron-descriptor
    here); a cron expression it cannot read is shown as written. "no schedule" when none."""
    seconds = job.get("interval_s")
    if seconds:
        for unit, size in _UNITS:
            if seconds >= size and seconds % size == 0:
                n = seconds // size
                return f"every {unit[:-1]}" if n == 1 else f"every {n} {unit}"
        return f"every {seconds} seconds"
    if not job.get("cron"):
        return "no schedule"
    try:
        words = get_description(job["cron"], _CRON_WORDS)
    except (FormatError, MissingFieldError, WrongArgumentError):
        return str(job["cron"])
    return words[:1].lower() + words[1:]


_schedule_words = schedule_words


def own_values(script: str, values: Mapping[str, Any]) -> dict[str, str]:
    """The owner's parameter values worth storing: declared parameters whose value differs
    from the script's default. ValueError for a name the script does not declare."""
    declared = {p.name: p for p in scripts.declarations(script)[0]}
    unknown = sorted(set(values) - set(declared))
    if unknown:
        raise ValueError(f"the script declares no parameter {', '.join(unknown)}")
    out = {}
    for name, value in values.items():
        text = str(value).strip() if not isinstance(value, bool) else str(value).lower()
        if text != declared[name].default:
            out[name] = text
    return out


class JobStore:
    def __init__(self, db: Database):
        self.db = db

    # ------------------------------------------------------------------ jobs

    async def list(self) -> list[dict[str, Any]]:
        """The summaries, then the checks, each by slug."""
        rows = await self.db.fetchall(f"{_SELECT} ORDER BY kind = 'summary' DESC, slug")
        return [job_dict(r) for r in rows]

    async def get(self, slug: str) -> dict[str, Any] | None:
        row = await self.db.fetchone(f"{_SELECT} WHERE slug = ?", (slug,))
        return job_dict(row) if row else None

    async def require(self, slug: str) -> dict[str, Any]:
        job = await self.get(slug)
        if job is None:
            raise JobError(f"no job {slug!r}")
        return job

    async def members(self, slug: str) -> list[dict[str, Any]]:
        """A summary's checks in their order."""
        rows = await self.db.fetchall(
            f"{_SELECT} WHERE id IN (SELECT job_id FROM summary_members WHERE summary_id = "
            "(SELECT id FROM jobs WHERE slug = ?))",
            (slug,),
        )
        jobs = {r["slug"]: job_dict(r) for r in rows}
        return [jobs[s] for s in await self._member_slugs(slug) if s in jobs]

    async def create(
        self,
        data: dict[str, Any],
        created_by: str,
        *,
        example: Example | None = None,
    ) -> dict[str, Any]:
        """A new check or summary. `example`: the gallery entry it is a copy of."""
        slug = data["slug"]
        if not valid_slug(slug):
            raise JobError(SLUG_RULE)
        if await self.get(slug) is not None:
            raise JobError(f"a job {slug!r} exists already")
        kind = data.get("kind") or "check"
        if kind not in KINDS:
            raise JobError(f"kind: one of {', '.join(KINDS)}")
        notify = data.get("notify") or ("changed" if kind == "summary" else "never")
        if notify not in NOTIFY:
            raise JobError(f"notify: one of {', '.join(NOTIFY)}")
        self._schedule_ok(data.get("interval_s"), data.get("cron"))
        script_text, params, timeout_s = None, None, None
        if kind == "check":
            for key in ("members", "domains", "prompt"):
                if data.get(key):
                    raise JobError(f"only a summary has {key}")
            script_text = data.get("script") or ""
            self._validate_script(script_text)
            try:
                own = own_values(script_text, data.get("params") or {})
            except ValueError as exc:
                raise JobError(str(exc)) from exc
            params = json.dumps(own) if own else None
            timeout_s = self._timeout(data.get("timeout_s"))
        else:
            for key in ("script", "params", "timeout_s", "note"):
                if data.get(key):
                    raise JobError(f"only a check has {key}")
            if not (data.get("prompt") or "").strip():
                raise JobError("a summary needs instructions (prompt)")
        domain_ids = await self.domain_ids(data.get("domains") or [])
        members = await self._check_members(slug, data.get("members") or [])
        now = time.time()
        await self.db.execute(
            f"INSERT INTO jobs ({_JOB_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "
            "?, ?, ?, ?)",
            (
                slug,
                data["name"],
                kind,
                data.get("prompt") or "",
                script_text,
                data.get("note") or "",
                data.get("interval_s"),
                data.get("cron"),
                int(data.get("enabled", True)),
                timeout_s,
                params,
                example.slug if example else None,
                example.content_hash if example else None,
                created_by,
                now,
                now,
                notify,
            ),
        )
        if domain_ids:
            await self._set_domains(slug, domain_ids)
        if kind == "summary":
            await self._set_members(slug, members)
        return await self.require(slug)

    async def update(self, slug: str, changes: dict[str, Any]) -> dict[str, Any]:
        """Apply the given fields (a schedule change sets interval_s and cron together).
        The returned `notice` says what was dropped on the way (parameters the changed script
        no longer declares). A new `slug` renames the job (`rename`); the returned job has it."""
        job = await self.require(slug)
        new_slug = changes.get("slug")
        if new_slug is not None and new_slug != slug:
            await self._rename_ok(job, new_slug)
        else:
            new_slug = None
        is_check = job["kind"] == "check"
        wrong = (
            ("prompt", "members", "domains")
            if is_check
            else (
                "script",
                "note",
                "timeout_s",
                "params",
            )
        )
        for key in wrong:
            if changes.get(key) not in (None, "", [], {}):
                raise JobError(f"only a {'summary' if is_check else 'check'} has {key}")
        notice: str | None = None
        fields: dict[str, Any] = {k: v for k, v in changes.items() if k in _EDITABLE}
        if fields.get("notify") is not None and fields["notify"] not in NOTIFY:
            raise JobError(f"notify: one of {', '.join(NOTIFY)}")
        for key in ("notify", "name", "enabled"):
            if key in fields and fields[key] is None:
                del fields[key]
        if "interval_s" in fields or "cron" in fields:
            fields.setdefault("interval_s", None)
            fields.setdefault("cron", None)
            self._schedule_ok(fields["interval_s"], fields["cron"])
        if is_check:
            script_text = fields.get("script", job["script"]) or ""
            if "script" in fields:
                self._validate_script(script_text)
            if "timeout_s" in fields:
                fields["timeout_s"] = self._timeout(fields["timeout_s"])
            if "params" in changes or "script" in fields:
                wanted = changes["params"] if changes.get("params") is not None else job["params"]
                if "params" not in changes or changes["params"] is None:
                    declared = {p.name for p in scripts.declarations(script_text)[0]}
                    gone = sorted(set(wanted) - declared)
                    wanted = {k: v for k, v in wanted.items() if k in declared}
                    if gone:
                        names = ", ".join(gone)
                        notice = f"parameters the script no longer declares were dropped: {names}"
                try:
                    own = own_values(script_text, wanted)
                except ValueError as exc:
                    raise JobError(str(exc)) from exc
                fields["params"] = json.dumps(own) if own else None
        elif "prompt" in fields and not (fields["prompt"] or "").strip():
            raise JobError("a summary needs instructions (prompt)")
        if changes.get("domains") is not None and sorted(set(changes["domains"])) != job["domains"]:
            await self._set_domains(slug, await self.domain_ids(changes["domains"]))
        if changes.get("members") is not None:
            members = await self._check_members(slug, changes["members"])
            if members != job["members"]:
                await self._set_members(slug, members)
        await self._save(slug, fields)
        if new_slug is not None:
            await self._rename(slug, new_slug)
            slug = new_slug
        out = await self.require(slug)
        out["notice"] = notice
        return out

    async def _rename_ok(self, job: dict[str, Any], new: str) -> None:
        """JobError when `job` cannot get the slug `new`: a bad or taken slug, or a run of the
        job, or of a summary it is in, that is still going (it writes under the old slug)."""
        if not valid_slug(new):
            raise JobError(SLUG_RULE)
        if await self.get(new) is not None:
            raise JobError(f"a job {new!r} exists already")
        running = await self.running_runs()
        if job["slug"] in running:
            raise JobError("the job is running: change its slug when the run has finished")
        for summary in job["summaries"]:
            if summary in running:
                raise JobError(
                    f"the summary {summary!r} it is in is running: change the slug when that "
                    "run has finished"
                )

    async def _rename(self, old: str, new: str) -> None:
        """Move the job and everything that names it by its slug to `new`, in one transaction:
        its runs, a summary's chunk summaries, a check's rules and their firings, proposals
        about it, its token rates, the job label of memory notes its runs wrote, its LLM and
        tool calls in the trace, the conversations that write or explain it, and a summary's
        last Telegram signature."""
        from ..outputs.telegram import SUMMARY_KEY  # telegram imports the jobs package

        async with self.db.transaction() as conn:
            await conn.execute(
                "UPDATE jobs SET slug = ?, updated = ? WHERE slug = ?", (new, time.time(), old)
            )
            for table in ("job_runs", "chunk_summaries"):
                await conn.execute(
                    f"UPDATE {table} SET job_slug = ? WHERE job_slug = ?", (new, old)
                )
            for table in ("rules", "rule_firings"):
                await conn.execute(
                    f"UPDATE {table} SET check_slug = ? WHERE check_slug = ?", (new, old)
                )
            # a new check's proposal names a check that does not exist yet, never this one
            await conn.execute(
                "UPDATE proposals SET job_slug = ? WHERE job_slug = ? AND kind != 'new_check'",
                (new, old),
            )
            await conn.execute(
                "UPDATE OR REPLACE token_rates SET scope = ? WHERE scope = ?", (new, old)
            )
            await conn.execute(
                "UPDATE memory_notes SET source_label = ? "
                "WHERE source_kind = 'run' AND source_label = ?",
                (new, old),
            )
            for table in ("llm_calls", "llm_tool_calls"):
                await conn.execute(
                    f"UPDATE {table} SET link_id = ? WHERE link_kind = 'job' AND link_id = ?",
                    (new, old),
                )
            for path in ("$.author.check", "$.explain.job"):
                await conn.execute(
                    "UPDATE chat_messages SET meta = json_set(meta, ?, ?) "
                    "WHERE json_valid(meta) AND json_extract(meta, ?) = ?",
                    (path, new, path, old),
                )
            await conn.execute(
                "UPDATE OR REPLACE kv SET key = ? WHERE key = ?",
                (f"{SUMMARY_KEY}:{new}", f"{SUMMARY_KEY}:{old}"),
            )

    async def _save(self, slug: str, fields: dict[str, Any]) -> None:
        if not fields:
            return
        sets = [f"{k} = ?" for k in fields]
        params = [int(v) if k == "enabled" else v for k, v in fields.items()]
        await self.db.execute(
            f"UPDATE jobs SET {', '.join(sets)}, updated = ? WHERE slug = ?",
            (*params, time.time(), slug),
        )

    async def delete(self, slug: str) -> None:
        """Delete a check or summary and its runs; a check takes its rules and their firings
        with it. A summary's checks stay."""
        await self.require(slug)
        async with self.db.transaction() as conn:
            await conn.execute("DELETE FROM job_runs WHERE job_slug = ?", (slug,))
            await conn.execute("DELETE FROM chunk_summaries WHERE job_slug = ?", (slug,))
            await conn.execute("DELETE FROM rule_firings WHERE check_slug = ?", (slug,))
            await conn.execute("DELETE FROM rules WHERE check_slug = ?", (slug,))
            await conn.execute("DELETE FROM jobs WHERE slug = ?", (slug,))

    # ------------------------------------------------------------------ gallery copies

    async def unused_slug(self, wanted: str) -> str:
        """`wanted`, or `wanted-2`, `wanted-3`... when taken."""
        if await self.get(wanted) is None:
            return wanted
        n = 2
        while await self.get(f"{wanted}-{n}") is not None:
            n += 1
        return f"{wanted}-{n}"

    async def add_example(
        self, example: Example, slug: str | None = None, created_by: str = "user"
    ) -> dict[str, Any]:
        """The owner's own copy of a gallery example (its schedule, notify and, for a summary,
        the members that exist). `slug`: another slug for the copy, needed when the
        example's own is taken."""
        slug = slug or example.slug
        if await self.get(slug) is not None:
            raise JobError(f"a job {slug!r} exists already: give the copy another slug")
        data: dict[str, Any] = {
            "slug": slug,
            "name": example.name,
            "kind": example.kind,
            "interval_s": example.interval_s,
            "cron": example.cron,
            "notify": example.notify,
        }
        if example.kind == "check":
            data.update(script=example.text, note=example.note)
        else:
            known = {j["slug"] for j in await self.list() if j["kind"] == "check"}
            data.update(prompt=example.text, members=[m for m in example.members if m in known])
        return await self.create(data, created_by, example=example)

    async def update_from_example(self, slug: str, example: Example) -> dict[str, Any]:
        """Replace a copy's script and note (a summary's prompt) with the example's current
        text and record its hash. Schedule, parameters, notify, enabled and members stay."""
        job = await self.require(slug)
        if job["example"] != example.slug:
            raise JobError(f"{slug!r} is not a copy of the example {example.slug!r}")
        if job["kind"] == "check":
            self._validate_script(example.text)
            fields: dict[str, Any] = {"script": example.text, "note": example.note}
            declared = {p.name for p in scripts.declarations(example.text)[0]}
            kept = {k: v for k, v in job["params"].items() if k in declared}
            fields["params"] = json.dumps(kept) if kept else None
        else:
            fields = {"prompt": example.text}
        fields["example_hash"] = example.content_hash
        await self._save(slug, fields)
        return await self.require(slug)

    # ------------------------------------------------------------------ validation

    @staticmethod
    def _validate_script(script_text: str) -> None:
        if not script_text.strip():
            raise JobError("a check needs a script")
        try:
            scripts.validate(script_text)
        except ValueError as exc:
            raise JobError(str(exc)) from exc

    @staticmethod
    def _timeout(value: Any) -> int | None:
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            raise JobError("timeout_s: a positive number of seconds, or empty")
        return value

    @staticmethod
    def _schedule_ok(interval_s: Any, cron: Any) -> None:
        if interval_s and cron:
            raise JobError("a job has an interval or a cron schedule, not both")

    # ------------------------------------------------------------------ membership

    async def _member_slugs(self, summary: str) -> list[str]:
        rows = await self.db.fetchall(
            "SELECT j.slug FROM summary_members m JOIN jobs j ON j.id = m.job_id "
            "WHERE m.summary_id = (SELECT id FROM jobs WHERE slug = ?) ORDER BY m.position",
            (summary,),
        )
        return [r["slug"] for r in rows]

    async def _check_members(self, summary: str, slugs: list[str]) -> list[str]:
        """Members must be existing checks, each once."""
        if len(set(slugs)) != len(slugs):
            twice = sorted({s for s in slugs if slugs.count(s) > 1})
            raise JobError(f"a check can be in a summary only once: {', '.join(twice)}")
        for member in slugs:
            job = await self.get(member)
            if job is None:
                raise JobError(f"no check {member!r}")
            if job["kind"] != "check":
                raise JobError(f"{member!r} is a summary: only checks can be members")
        return list(slugs)

    async def set_members(self, summary: str, members: list[str]) -> None:
        await self._set_members(summary, members)

    async def _set_members(self, summary: str, members: list[str]) -> None:
        """Replace a summary's member list."""
        async with self.db.transaction() as conn:
            async with conn.execute("SELECT id FROM jobs WHERE slug = ?", (summary,)) as cur:
                row = await cur.fetchone()
            assert row is not None
            await conn.execute("DELETE FROM summary_members WHERE summary_id = ?", (row["id"],))
            await conn.executemany(
                "INSERT INTO summary_members (summary_id, job_id, position) "
                "VALUES (?, (SELECT id FROM jobs WHERE slug = ?), ?)",
                [(row["id"], m, i) for i, m in enumerate(members)],
            )

    # ------------------------------------------------------------------ MCP domains

    async def domain_ids(self, names: list[str]) -> list[int]:
        """The ids of the named domains; an unknown name raises `UnknownDomain`."""
        rows = await self.db.fetchall("SELECT id, name FROM mcp_domains ORDER BY name")
        known = {r["name"]: r["id"] for r in rows}
        unknown = sorted({n for n in names if n not in known})
        if unknown:
            existing = ", ".join(known) or "none yet"
            raise UnknownDomain(
                f"unknown domain {', '.join(unknown)} (existing domains: {existing})"
            )
        return sorted({known[n] for n in names})

    async def _set_domains(self, slug: str, domain_ids: list[int]) -> None:
        async with self.db.transaction() as conn:
            async with conn.execute("SELECT id FROM jobs WHERE slug = ?", (slug,)) as cur:
                row = await cur.fetchone()
            assert row is not None
            await conn.execute("DELETE FROM job_domains WHERE job_id = ?", (row["id"],))
            await conn.executemany(
                "INSERT INTO job_domains (job_id, domain_id) VALUES (?, ?)",
                [(row["id"], d) for d in domain_ids],
            )

    # ------------------------------------------------------------------ runs

    async def start_run(self, slug: str, trigger: str, model: str | None = None) -> int:
        async with self.db.transaction() as conn:
            cur = await conn.execute(
                "INSERT INTO job_runs (job_slug, trigger, started, status, model) "
                "VALUES (?, ?, ?, 'running', ?)",
                (slug, trigger, time.time(), model),
            )
            return int(cur.lastrowid or 0)

    async def finish_run(self, run_id: int, **fields: Any) -> None:
        for key in _JSON_RUN_FIELDS:
            if key in fields and fields[key] is not None:
                fields[key] = json.dumps(fields[key], ensure_ascii=False)
        fields["finished"] = time.time()
        sets = ", ".join(f"{k} = ?" for k in fields)
        await self.db.execute(
            f"UPDATE job_runs SET {sets} WHERE id = ?", (*fields.values(), run_id)
        )

    async def get_run(self, run_id: int) -> dict[str, Any] | None:
        """One run with its whole output."""
        row = await self.db.fetchone("SELECT * FROM job_runs WHERE id = ?", (run_id,))
        return run_dict(row) if row else None

    async def runs(
        self,
        slug: str,
        limit: int = 20,
        status: str | None = None,
        trigger: str | None = None,
    ) -> list[dict[str, Any]]:
        """The job's runs, newest first, without their output (`output` is None); only those
        with `status` / `trigger` when given."""
        rows = await self.db.fetchall(
            f"SELECT {_RUN_COLUMNS}, NULL AS output FROM job_runs WHERE job_slug = ? "
            "AND (? IS NULL OR status = ?) AND (? IS NULL OR trigger = ?) "
            "ORDER BY started DESC, id DESC LIMIT ?",
            (slug, status, status, trigger, trigger, limit),
        )
        return [run_dict(r) for r in rows]

    async def previous_start(self, slug: str, run_id: int) -> float | None:
        """When the job's run before `run_id` started (any status), None for the first."""
        row = await self.db.fetchone(
            "SELECT MAX(started) AS t FROM job_runs WHERE job_slug = ? AND id < ?",
            (slug, run_id),
        )
        return row["t"] if row else None

    async def previous_run(self, slug: str, run_id: int) -> dict[str, Any] | None:
        """The finished run before `run_id`, without its output."""
        row = await self.db.fetchone(
            f"SELECT {_RUN_COLUMNS}, NULL AS output FROM job_runs WHERE job_slug = ? "
            "AND id < ? AND status != 'running' ORDER BY id DESC LIMIT 1",
            (slug, run_id),
        )
        return run_dict(row) if row else None

    async def period_counts(self, slug: str, start: float, end: float) -> dict[str, int]:
        """How many finished runs that started in [start, end] ended in each status."""
        rows = await self.db.fetchall(
            "SELECT status, COUNT(*) AS n FROM job_runs WHERE job_slug = ? AND started >= ? "
            "AND started <= ? AND status != 'running' GROUP BY status",
            (slug, start, end),
        )
        return {r["status"]: int(r["n"]) for r in rows}

    async def period_latest(self, slug: str, start: float, end: float) -> dict[str, Any] | None:
        """The latest finished run that started in [start, end], with its output."""
        row = await self.db.fetchone(
            "SELECT * FROM job_runs WHERE job_slug = ? AND started >= ? AND started <= ? "
            "AND status != 'running' ORDER BY started DESC, id DESC LIMIT 1",
            (slug, start, end),
        )
        return run_dict(row) if row else None

    async def latest_runs(self, *, finished_only: bool = True) -> dict[str, dict[str, Any]]:
        """The newest (finished) run of every job, by slug, without output. A run interrupted
        by a stop is skipped when the job has a real result: it says nothing about the host."""
        status = "AND status != 'running'" if finished_only else ""
        rows = await self.db.fetchall(
            f"SELECT {', '.join('r.' + c.strip() for c in _RUN_COLUMNS.split(','))}, "
            "NULL AS output FROM job_runs r JOIN ("
            "  SELECT job_slug, COALESCE(MAX(CASE WHEN error IS NOT ? THEN id END), MAX(id)) AS id"
            f"  FROM job_runs WHERE 1 {status} GROUP BY job_slug"
            ") last ON last.id = r.id",
            (INTERRUPTED,),
        )
        return {r["job_slug"]: run_dict(r) for r in rows}

    async def interrupted_slugs(self) -> list[str]:
        """Jobs whose newest run was interrupted by a stop (they are rerun after the start)."""
        rows = await self.db.fetchall(
            "SELECT job_slug FROM job_runs WHERE id IN "
            "(SELECT MAX(id) FROM job_runs GROUP BY job_slug) AND error = ? ORDER BY job_slug",
            (INTERRUPTED,),
        )
        return [r["job_slug"] for r in rows]

    async def running_runs(self) -> dict[str, int]:
        """slug -> id of its newest run in progress."""
        rows = await self.db.fetchall(
            "SELECT job_slug, MAX(id) AS id FROM job_runs WHERE status = 'running' "
            "GROUP BY job_slug"
        )
        return {r["job_slug"]: int(r["id"]) for r in rows}

    async def mark_interrupted(self) -> int:
        """Runs still 'running' from before a restart: stored as error, never left dangling.
        Returns how many (a row count: `Database.execute` returns the last inserted id)."""
        return await self.db.write(
            "UPDATE job_runs SET status = 'error', error = ?, finished = ? "
            "WHERE status = 'running'",
            (INTERRUPTED, time.time()),
        )

    async def perf_points(self, slug: str, since: float) -> list[dict[str, Any]]:
        """The finished runs of a check since `since` with performance data, oldest first:
        `{started, perf}`."""
        rows = await self.db.fetchall(
            "SELECT started, perf FROM job_runs WHERE job_slug = ? AND started >= ? "
            "AND perf IS NOT NULL AND perf != '[]' AND status != 'running' ORDER BY started, id",
            (slug, since),
        )
        out = []
        for r in rows:
            try:
                out.append({"started": r["started"], "perf": json.loads(r["perf"])})
            except ValueError:
                continue
        return out
