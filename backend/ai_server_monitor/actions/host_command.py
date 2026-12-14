"""The `host_command` action: one changing shell command on the host, proposed by the chat's
`bash_write` tool or run by a rule. The audit row keeps the command (args), the model's
reason (reason) and the exit code with the whole output (result); the model gets the output
through the runtime (whole, or kept and previewed when it is too big for its context).

A rule's command also gets `env`, its `ASM_*` values, kept whole in the audit row: the run's
short ones (rule, check, run, status, summary) and the value of each placeholder the command
has, so ASM_OUTPUT and ASM_FINDINGS can be megabytes (one past what the system lets a command
start with fails it: "could not start"). It also gets the whole run as JSON on stdin (not kept:
it can be megabytes too; the result says how many bytes)."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

ACTION_NAME = "host_command"
DESCRIPTION = "Run a shell command on the host that changes something (as root)."


class HostCommandArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default="", max_length=200)
    command: str = Field(min_length=1, max_length=4000)
    reason: str = Field(default="", max_length=500)
    env: dict[str, str] = Field(default_factory=dict, exclude_if=lambda env: not env)
    """Added to the command's environment. Only a rule sets it (`bash_write` passes command
    and reason only); left out of the audit row when empty."""


def policy_of(settings: Any, args: HostCommandArgs) -> str:
    """Settings → Approvals → changing shell commands: off | approve | auto."""
    return str(settings.approvals.shell_changes)


def target(args: HostCommandArgs) -> str:
    command = " ".join(args.command.split())
    return command if len(command) <= 120 else command[:119] + "…"


def summary(items: list[HostCommandArgs]) -> str:
    """The approval's title: short and fixed (the command itself is shown with each item)."""
    return "command on the host" if len(items) == 1 else f"{len(items)} commands on the host"


def check(service: Any) -> str | None:
    shell = getattr(service, "change_shell", None)
    if shell is None or not shell.status.available:
        return (shell.status.reason if shell is not None else None) or "no change shell"
    return None


async def execute(
    service: Any, args: HostCommandArgs, stdin: bytes | None = None
) -> dict[str, Any]:
    from .registry import ActionError

    if reason := check(service):
        raise ActionError(f"cannot run commands on the host: {reason}")
    timeout = service.settings.chat.command_timeout.total_seconds()
    extra: dict[str, Any] = {"env": args.env} if args.env else {}
    if stdin is not None:
        extra["stdin"] = stdin
    try:
        result = await service.change_shell.run(args.command, timeout_s=timeout, **extra)
    except OSError as exc:  # could not start, e.g. E2BIG: a rule's {output} made it too long
        raise ActionError(f"the command could not start: {exc}") from None
    if result.stopped == "error":
        raise ActionError(result.output)
    return {
        "exit_code": result.exit_code,
        "output": result.output,
        "duration_s": result.duration_s,
        "stopped": result.stopped,
        **({"stdin_bytes": len(stdin)} if stdin is not None else {}),
    }
