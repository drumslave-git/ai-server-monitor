"""The jobs as tools of the main model in chat: few and plain. No approval step (they change
nothing but run a check or summary the owner already has); every call goes to the chat audit
trail.

Checks are scripts on their own schedules; a summary is the model's write-up over the runs of
its member checks. The chat reads and runs them. It never saves one: a new or changed script,
schedule or switch-off goes through `propose`, which the owner approves (Proposals page,
Telegram). `proposal_tools` is the part another agent (the summary run) gets too."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..agent.runtime import AgentTool, ToolError
from .authoring import TestedScripts, check_test_tool, declared_params
from .prompts import schedule_text
from .proposals import KINDS, SCRIPT_KINDS, ProposalError

if TYPE_CHECKING:
    from ..context import AppContext

MAX_RESULTS = 10


def _slug_schema(description: str, required: bool = True) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {"slug": {"type": "string", "description": description}},
        "required": ["slug"] if required else [],
    }


def _job_line(job: dict[str, Any], last: dict[str, Any] | None, pending: int = 0) -> dict[str, Any]:
    return {
        "slug": job["slug"],
        "name": job["name"],
        "kind": job["kind"],
        "schedule": schedule_text(job),
        "enabled": job["enabled"],
        "notify": job["notify"],
        **({"members": job["members"]} if job["kind"] == "summary" else {}),
        **({"pending_proposals": pending} if pending else {}),
        "last_status": last["status"] if last else None,
        "last_finished": last["finished"] if last else None,
        "last_summary": (last.get("summary") or last.get("error")) if last else None,
    }


def _run_view(run: dict[str, Any]) -> dict[str, Any]:
    keep = ("id", "job_slug", "trigger", "status", "summary", "findings", "error", "finished")
    return {k: run.get(k) for k in keep} | {"duration_s": run.get("duration_s")}


def proposal_tools(
    app: AppContext,
    source_kind: str,
    source_id: str,
    *,
    audit_session: str | None = None,
) -> list[AgentTool]:
    """`check_test` and `propose` for one run of a model. `source_kind` / `source_id` say where
    the proposals come from (the chat: `chat` and the session id; a summary run: `summary_run`
    and the run id). A script proposal is refused unless this toolset Test-ran exactly that
    script; the test result is kept with the proposal. `audit_session`: file the calls in the
    chat audit trail under it (None: not audited, e.g. a job run, which has its own trace)."""
    tested = TestedScripts()

    async def audit(tool: str, **fields: Any) -> None:
        if audit_session is not None:
            from ..chat.audit import record_call

            await record_call(app.db, "jobs", audit_session, tool=tool, **fields)

    async def propose(args: dict[str, Any]) -> Any:
        kind = str(args.get("kind") or "")
        slug = str(args.get("slug") or "")
        if kind not in KINDS:
            raise ToolError(f"kind: one of {', '.join(KINDS)}")
        reason = str(args.get("reason") or "").strip()
        if not reason:
            raise ToolError("reason: say why, in a sentence the owner can judge")
        fields = {
            "improve_script": ("script", "note"),
            "new_check": ("name", "script", "note", "interval_s", "cron", "notify"),
            "schedule": ("interval_s", "cron"),
            "disable": (),
        }[kind]
        payload = {k: args[k] for k in fields if args.get(k) not in (None, "")}
        if kind == "new_check":
            payload["slug"] = slug
        test = None
        if kind in SCRIPT_KINDS:
            script = payload.get("script")
            if not isinstance(script, str) or not script.strip():
                raise ToolError("script: the whole script, shebang first")
            result = tested.results.get(script)
            if result is None:
                raise ToolError(
                    "this script differs from the one you tested: run check_test with exactly "
                    "this script, then propose it"
                    if tested.results
                    else "test the script first: run check_test with exactly this script, then "
                    "propose it"
                )
            test = result.model_dump()
        try:
            proposal = await app.proposals.create(
                kind, slug, payload, reason, source_kind, source_id, test
            )
        except ProposalError as exc:
            raise ToolError(str(exc)) from None
        await audit("propose", change=kind, slug=proposal["job_slug"], proposal=proposal["id"])
        return {
            "proposal": proposal["id"],
            "status": "pending",
            "note": "Filed. NOT applied: the owner approves or rejects it (Proposals page, "
            "Telegram). Never say it is done.",
        }

    return [
        check_test_tool(app, tested, audit),
        AgentTool(
            "propose",
            "Suggest a change to the owner, who approves or rejects it; nothing changes until "
            "then. Kinds: improve_script (a new script and note for an existing check), "
            "new_check (a new check: slug, name, script, optional schedule and notify), "
            "schedule (interval_s or cron of a check), disable (switch a check off). A script "
            "must be tested with check_test first, exactly as proposed.",
            {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": list(KINDS)},
                    "slug": {
                        "type": "string",
                        "description": "The check's slug (new_check: the slug for the new one).",
                    },
                    "reason": {"type": "string", "description": "Why, for the owner."},
                    "script": {"type": "string", "description": "The whole new script."},
                    "note": {
                        "type": "string",
                        "description": "How a model should read the check's output.",
                    },
                    "name": {"type": "string", "description": "new_check: the check's name."},
                    "interval_s": {"type": "integer", "description": "Seconds between runs."},
                    "cron": {"type": "string", "description": "5-field crontab expression."},
                    "notify": {
                        "type": "string",
                        "enum": ["always", "changed", "warn_crit", "never"],
                    },
                },
                "required": ["kind", "slug", "reason"],
            },
            propose,
        ),
    ]


def job_tools(app: AppContext, session: str) -> list[AgentTool]:
    store = app.jobs.store

    async def audit(tool: str, **fields: Any) -> None:
        from ..chat.audit import record_call

        await record_call(app.db, "jobs", session, tool=tool, **fields)

    async def checks_list(args: dict[str, Any]) -> Any:
        latest = await store.latest_runs()
        pending = await app.proposals.pending_by_check()
        return [
            _job_line(j, latest.get(j["slug"]), pending.get(j["slug"], 0))
            for j in await store.list()
        ]

    async def check_read(args: dict[str, Any]) -> Any:
        slug = str(args.get("slug") or "")
        job = await store.get(slug)
        if job is None or job["kind"] != "check":
            raise ToolError(f"no check {slug!r} (checks_list shows them)")
        limit = max(1, min(int(args.get("limit") or 5), MAX_RESULTS))
        runs = await store.runs(slug, limit)
        latest = await store.get_run(runs[0]["id"]) if runs else None
        return {
            "slug": slug,
            "name": job["name"],
            "schedule": schedule_text(job),
            "enabled": job["enabled"],
            "script": job["script"],
            "note": job["note"],
            "params": [p.model_dump() for p in declared_params(job["script"] or "", job["params"])],
            "last_runs": [_run_view(r) for r in runs],
            "latest_output": latest["output"] if latest else None,
        }

    async def job_results(args: dict[str, Any]) -> Any:
        slug = args.get("slug")
        if not slug:  # the latest run of every enabled summary
            latest = await store.latest_runs()
            return {
                j["slug"]: _run_view(latest[j["slug"]]) if j["slug"] in latest else "not run yet"
                for j in await store.list()
                if j["kind"] == "summary" and j["enabled"]
            } or "no summary is enabled"
        if await store.get(slug) is None:
            raise ToolError(f"no job {slug!r} (checks_list shows them)")
        limit = max(1, min(int(args.get("limit") or 1), MAX_RESULTS))
        runs = await store.runs(slug, limit)
        return [_run_view(r) for r in runs] or f"{slug} has not run yet"

    async def job_run(args: dict[str, Any]) -> Any:
        slug = str(args.get("slug") or "")
        if await store.get(slug) is None:
            raise ToolError(f"no job {slug!r} (checks_list shows them)")
        await audit("job_run", slug=slug)
        return _run_view(await app.jobs.run(slug, "llm"))

    return [
        AgentTool(
            "checks_list",
            "The monitor's jobs: checks (scripts such as storage:usage or docker:status, each "
            "on its own schedule) and the summaries that write up their runs, with kind, "
            "schedule and latest status.",
            {"type": "object", "properties": {}},
            checks_list,
        ),
        AgentTool(
            "check_read",
            "One check in full: its script, note, parameters, the status of its last runs and "
            "the whole output of the latest one.",
            {
                "type": "object",
                "properties": {
                    "slug": {"type": "string", "description": "Check id."},
                    "limit": {"type": "integer", "description": "How many runs (1-10)."},
                },
                "required": ["slug"],
            },
            check_read,
        ),
        AgentTool(
            "job_results",
            "The latest results of one job: status, summary and findings. Without a slug: the "
            "latest run of every enabled summary.",
            {
                "type": "object",
                "properties": {
                    "slug": {"type": "string", "description": "Job id (default: every summary)."},
                    "limit": {"type": "integer", "description": "How many runs (1-10)."},
                },
            },
            job_results,
        ),
        AgentTool(
            "job_run",
            "Run one check or summary now and return its finished result (takes as long as "
            "the check).",
            _slug_schema("Job id."),
            job_run,
        ),
        *proposal_tools(app, "chat", session, audit_session=session),
    ]
