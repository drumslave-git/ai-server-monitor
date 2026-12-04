"""The jobs as tools of the main model in chat: few and plain. No approval step (they change
nothing but run a check or summary the owner already has); every call goes to the chat audit
trail.

Checks are scripts on their own schedules; a summary is the model's write-up over the runs of
its member checks. The chat reads them and runs them; creating or changing them is the
owner's (the Jobs page) or goes through a proposal the owner approves."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..agent.runtime import AgentTool, ToolError
from .prompts import schedule_text

if TYPE_CHECKING:
    from ..context import AppContext

MAX_RESULTS = 10


def _slug_schema(description: str, required: bool = True) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {"slug": {"type": "string", "description": description}},
        "required": ["slug"] if required else [],
    }


def _job_line(job: dict[str, Any], last: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "slug": job["slug"],
        "name": job["name"],
        "kind": job["kind"],
        "schedule": schedule_text(job),
        "enabled": job["enabled"],
        "notify": job["notify"],
        **({"members": job["members"]} if job["kind"] == "summary" else {}),
        "last_status": last["status"] if last else None,
        "last_finished": last["finished"] if last else None,
        "last_summary": (last.get("summary") or last.get("error")) if last else None,
    }


def _run_view(run: dict[str, Any]) -> dict[str, Any]:
    keep = ("id", "job_slug", "trigger", "status", "summary", "findings", "error", "finished")
    return {k: run.get(k) for k in keep} | {"duration_s": run.get("duration_s")}


def job_tools(app: AppContext, session: str) -> list[AgentTool]:
    store = app.jobs.store

    async def audit(tool: str, **fields: Any) -> None:
        from ..chat.audit import record_call

        await record_call(app.db, "jobs", session, tool=tool, **fields)

    async def jobs_list(args: dict[str, Any]) -> Any:
        latest = await store.latest_runs()
        return [_job_line(j, latest.get(j["slug"])) for j in await store.list()]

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
            raise ToolError(f"no job {slug!r} (jobs_list shows them)")
        limit = max(1, min(int(args.get("limit") or 1), MAX_RESULTS))
        runs = await store.runs(slug, limit)
        return [_run_view(r) for r in runs] or f"{slug} has not run yet"

    async def job_run(args: dict[str, Any]) -> Any:
        slug = str(args.get("slug") or "")
        if await store.get(slug) is None:
            raise ToolError(f"no job {slug!r} (jobs_list shows them)")
        await audit("job_run", slug=slug)
        return _run_view(await app.jobs.run(slug, "llm"))

    return [
        AgentTool(
            "jobs_list",
            "The monitor's jobs: checks (scripts such as storage:usage or docker:status, each "
            "on its own schedule) and the summaries that write up their runs, with kind, "
            "schedule and latest status.",
            {"type": "object", "properties": {}},
            jobs_list,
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
    ]
