"""The agents' tools: `bash`, `delegate`, `bash_write`, and the filing of MCP write calls."""

from __future__ import annotations

import json
import os
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any, Literal

from ..llm.text import strip_reasoning
from ..llm.window import run_result_chars
from .output import scrub_output
from .runtime import (
    MINUTE_S,
    AgentConfig,
    AgentTool,
    PendingApproval,
    ToolError,
    run_agent,
    sub_run,
)
from .safety import Scrubber
from .shell import HostShell

if TYPE_CHECKING:
    from ..context import AppContext

Audit = Callable[..., Awaitable[None]]

BASH_DESCRIPTION = (
    "Run a bash script on the server, read-only (it cannot change anything). Returns stdout "
    "and stderr as printed plus the exit code; long output keeps its head and tail."
)
DELEGATE_DESCRIPTION = (
    "Hand one self-contained sub-task to a smaller, faster model that has only `bash` on the "
    "same server. It returns its findings as text. Write the whole task in `task`: it sees "
    "nothing of this conversation and cannot ask back."
)


def _guarded(guard: Callable[[], None]) -> None:
    try:
        guard()
    except RuntimeError as exc:
        raise ToolError(str(exc)) from None


def bash_tool(
    shell: HostShell,
    *,
    default_timeout_s: float,
    max_timeout_s: float,
    max_chars: Callable[[], int],
    audit: Audit | None = None,
    guard: Callable[[], None] | None = None,
) -> AgentTool:
    """`guard`: called before every command; what it raises (the emergency stop) is the
    tool's error, so the model reads that nothing ran."""

    async def handler(args: dict[str, Any]) -> str:
        if guard is not None:
            _guarded(guard)
        command = args.get("command")
        if not isinstance(command, str) or not command.strip():
            raise ToolError("bash needs `command`: the script to run")
        timeout = args.get("timeout_s") or default_timeout_s
        try:
            timeout = min(max(float(timeout), 1.0), max_timeout_s)
        except (TypeError, ValueError):
            raise ToolError("timeout_s must be a number of seconds") from None
        result = await shell.run(command, timeout_s=timeout, max_chars=max_chars())
        if audit is not None:
            await audit(
                cmd=command[:500],
                exit=result.exit_code,
                seconds=result.duration_s,
                bytes=result.output_bytes,
                stopped=result.stopped,
            )
        if result.stopped == "error":
            raise ToolError(f"bash could not run: {result.output}")
        return scrub_output(result.text())

    return AgentTool(
        name="bash",
        description=BASH_DESCRIPTION,
        parameters={
            "type": "object",
            "properties": {
                "command": {
                    "type": "string",
                    "description": "The bash script. Pipes, loops, subshells and 2>&1 work.",
                },
                "timeout_s": {
                    "type": "integer",
                    "description": (
                        f"Seconds it may run (default {default_timeout_s:.0f}, "
                        f"at most {max_timeout_s:.0f})."
                    ),
                },
            },
            "required": ["command"],
        },
        handler=handler,
    )


def delegate_tool(run_worker: Callable[[str], Awaitable[str]]) -> AgentTool:
    async def handler(args: dict[str, Any]) -> str:
        task = args.get("task")
        if not isinstance(task, str) or not task.strip():
            raise ToolError("delegate needs `task`: the whole sub-task in words")
        return await run_worker(task.strip())

    return AgentTool(
        name="delegate",
        description=DELEGATE_DESCRIPTION,
        parameters={
            "type": "object",
            "properties": {
                "task": {
                    "type": "string",
                    "description": "The sub-task, complete: what to find out and how to report it.",
                }
            },
            "required": ["task"],
        },
        handler=handler,
    )


MCP_NOTES = {
    "pending": "NOT DONE: waiting for the owner's approval (approval #{batch}). Say \"waiting "
    'for your approval", never "saved" or "done". Tell the owner to approve or reject it in '
    "the approvals list; it has NOT been done yet.",
    "suggested": "Recorded as a suggestion only; the policy does not let it run. It has NOT been "
    "done.",
    "executed": "Done.",
    "dry_run": "Dry-run mode is on: nothing was sent. It has NOT been done.",
    "failed": "The request failed (see result.error). It has NOT been done.",
    "rejected": "Rejected (see result.detail). It has NOT been done.",
    "queued": "Approved, but held back by the hourly limit; it runs by itself when the limit "
    "frees up. It has NOT been done yet.",
    "deferred": "Held back by the hourly limit (see result.detail). It has NOT been done.",
}


async def request_mcp_write(
    app: AppContext, server: str, tool: str, args: dict[str, Any], source: str, run_key: str
) -> dict[str, Any]:
    """File one MCP write call as an `mcp_call` action (the server's policy decides) and
    return what the model is told."""
    from ..actions import ActionError
    from ..mcp_client.actions import ACTION_NAME

    try:
        record = await app.actions.request(
            ACTION_NAME,
            {"server": server, "tool": tool, "arguments": args},
            source,
            reason="requested by the model",
            run_key=run_key,
            label="Chat" if source.startswith("chat") else "Job",
        )
    except ActionError as exc:
        raise ToolError(str(exc)) from exc
    return {
        "action_id": record["id"],
        "approval_id": record.get("batch_id"),
        "status": record["status"],
        "policy": record["policy"],
        "target": record["target"],
        "result": record["result"],
        "note": MCP_NOTES[record["status"]].format(batch=record.get("batch_id")),
    }


def mcp_approval_tool(app: AppContext, source: str, run_key: str) -> Callable[[str], AgentTool]:
    """`AgentConfig.approval_tool` of the chat: a deferred MCP write call (`<server>_<tool>`)
    is filed by a tool whose handler requests the `mcp_call` action."""
    from ..mcp_client import split_name

    def tool_for(name: str) -> AgentTool:
        server, tool = split_name(name)

        async def handler(args: dict[str, Any]) -> Any:
            return await request_mcp_write(app, server, tool, args, source, run_key)

        return AgentTool(name=name, description="", parameters={}, handler=handler)

    return tool_for


async def file_for_approval(tool: AgentTool, args: dict[str, Any]) -> str | PendingApproval:
    """`on_approval` of the chat: the tool's own handler files the request with the approval
    service (Approvals page, Telegram buttons). Waiting for a person: PendingApproval (the
    run stops and is resumed when it is decided); anything else is the result right away."""
    result = await tool.handler(args)
    if isinstance(result, str):
        return result
    if isinstance(result, dict) and result.get("status") == "pending" and result.get("action_id"):
        return PendingApproval([int(result["action_id"])], waiting_text(result))
    return json.dumps(result, ensure_ascii=False, separators=(",", ":"), default=str)


def waiting_text(record: dict[str, Any]) -> str:
    approval = record.get("approval_id") or record.get("batch_id")
    what = record.get("target") or "the request"
    return (
        f"Waiting for approval #{approval}: {what}. Nothing has been done yet; it runs when "
        "approved (Approvals page or Telegram), and the answer continues here."
    )


BASH_WRITE_DESCRIPTION = (
    "Run a command that CHANGES the server (restart or stop a service or container, delete or "
    "edit files, install packages), as root. Use it only when the owner asked for that "
    "change; for looking at anything use `bash`. The owner approves each command first "
    "unless they switched approval off; you get its output when it ran, or why it did not."
)


def bash_write_tool(app: AppContext, source: str, run_key: str) -> AgentTool:
    """`bash_write`: files a `host_command` action (Settings -> Approvals -> changing shell
    commands decides: approve / auto)."""
    from ..actions import ActionError
    from ..actions.host_command import ACTION_NAME

    async def handler(args: dict[str, Any]) -> Any:
        _guarded(app.guard_emergency)
        command = str(args.get("command") or "").strip()
        reason = str(args.get("reason") or "").strip()
        if not command:
            raise ToolError("bash_write needs `command`")
        try:
            record = await app.actions.request(
                ACTION_NAME,
                {"command": command, "reason": reason[:500]},
                source,
                reason=reason[:500] or None,
                run_key=run_key,
                label="Chat",
            )
        except ActionError as exc:
            raise ToolError(str(exc)) from None
        return command_outcome(record)

    return AgentTool(
        name="bash_write",
        description=BASH_WRITE_DESCRIPTION,
        parameters={
            "type": "object",
            "properties": {
                "command": {"type": "string", "description": "The bash command to run as root."},
                "reason": {
                    "type": "string",
                    "description": "One sentence for the owner: what it changes and why.",
                },
            },
            "required": ["command", "reason"],
        },
        handler=handler,
        requires_approval=True,
    )


def command_outcome(record: dict[str, Any]) -> dict[str, Any] | str:
    """What the model reads about a filed or finished `host_command`."""
    status = record.get("status")
    result = record.get("result") or {}
    if status == "executed":
        output = str(result.get("output") or "").rstrip() or "(no output)"
        how = f"exit code {result.get('exit_code')}, {result.get('duration_s')}s"
        if result.get("stopped"):
            how = f"stopped ({result['stopped']}) after {result.get('duration_s')}s"
        return f"{output}\n[ran as root on the host: {how}]"
    if status == "pending":
        return {
            "action_id": record["id"],
            "approval_id": record.get("batch_id"),
            "status": "pending",
            "target": record.get("target"),
        }
    detail = result.get("error") or result.get("detail") or ""
    if result.get("interrupted"):
        return f"The command was {detail}; it may have run partly. Check before trying again."
    texts = {
        "rejected": "The owner rejected this command; it was not run.",
        "expired": "Nobody approved this command in time (it expired); it was not run.",
        "failed": f"The command could not be run: {detail}",
        "dry_run": "Dry run: the command was not run.",
        "suggested": "Only suggested: the command was not run.",
    }
    return texts.get(str(status), f"Not run ({status}). {detail}".strip())


# --------------------------------------------------------------------------- built for the app


def docker_url(app: AppContext) -> str | None:
    """The Docker API the app uses: Settings → General → Docker URL, else $DOCKER_HOST."""
    return app.settings.general.docker_url.strip() or os.environ.get("DOCKER_HOST") or None


def app_shell(app: AppContext) -> HostShell:
    """The host shell as the app is configured (Settings → General → Docker URL). A benchmark's
    scratch app answers from its fake server instead (`app.shell_override`)."""
    override = getattr(app, "shell_override", None)
    if override is not None:
        return override  # type: ignore[no-any-return]
    return HostShell(app.host_env.root, docker_host=docker_url(app))


def app_bash(
    app: AppContext,
    audit_session: str | None,
    shell: HostShell | None = None,
    profile: Literal["main", "worker"] = "main",
) -> AgentTool:
    """`bash` with the chat's limits; every command goes to the chat audit trail under
    `audit_session` (a chat session id). None = not audited there (job runs: their commands
    are in the run's trace already, and would flood the trail). A command may ask for as long
    as the no-progress limit of the model of `profile` (it would be stopped with its run after
    that anyway)."""
    from ..chat.audit import record_call  # (chat imports this module)

    chat = app.settings.chat
    longest = app.models.config(profile).no_progress_minutes * MINUTE_S

    async def audit(**fields: Any) -> None:
        await record_call(app.db, "shell", audit_session, **fields)

    return bash_tool(
        shell or app_shell(app),
        default_timeout_s=min(chat.command_timeout.total_seconds(), longest),
        max_timeout_s=longest,
        max_chars=lambda: max(run_result_chars() - 400, 400),
        audit=audit if audit_session is not None else None,
        guard=app.guard_emergency,
    )


def app_delegate(
    app: AppContext,
    audit_session: str | None,
    scrub: Scrubber,
    host: str,
    shell: HostShell | None = None,
) -> AgentTool:
    """`delegate`: a fresh worker-model agent with only `bash` (traced as `subagent`)."""
    from ..chat.explain import host_zone
    from .prompts import worker_prompt

    settings = app.settings

    async def run_worker(task: str) -> str:
        cfg = AgentConfig(
            model=app.models.model("worker"),
            instructions=worker_prompt(
                host, settings.general.language, owner=settings.general.instructions
            ),
            tools=[app_bash(app, audit_session, shell, "worker")],
            no_progress_minutes=app.models.config("worker").no_progress_minutes,
            context_window=app.models.context_window("worker"),
            summarizer=app.models.model("worker"),
            scrub=scrub,
            tracing=app.tracing,
            trace={"purpose": "subagent"},
            zone=host_zone(app),
            trace_tool_prefix="worker:",
        )
        output, steps, stopped = "", 0, None
        with sub_run():  # the main run does not stall while this one runs; this one may
            async for event in run_agent(cfg, task):
                if event["type"] == "end":
                    output, steps, stopped = event["output"], event["steps"], event["stopped"]
        if stopped == "stalled":
            return str(output)  # the sentence says it: the sub-task was given up on
        text = strip_reasoning(str(output)) or "(the worker gave no answer)"
        return f"{text}\n[worker model {app.models.name('worker')}: {steps} steps]"

    return delegate_tool(run_worker)
