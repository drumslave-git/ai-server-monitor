"""`rule_draft`: the chat drafts a rule for the owner. It checks the rule and tests it against
the check's newest run; nothing is saved. The owner opens the draft in the rule editor (the
button under the call) and saves it there."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pydantic import ValidationError

from ..agent.runtime import AgentTool, ToolError
from .schemas import RuleCreate, RuleError

if TYPE_CHECKING:
    from ..context import AppContext

NAME = "rule_draft"

_CONDITION = {
    "type": "object",
    "description": (
        'One of: {"kind": "status", "statuses": ["warn", "crit"]} (the run\'s status is one '
        'of ok, warn, crit, error); {"kind": "perf", "label": "battery", "op": "<", '
        '"value": 50} (a perf value of the run; op one of < <= = != >= >); {"kind": "text", '
        '"source": "summary", "op": "contains", "text": "AC off"} (source summary, output or '
        "findings; op contains or not_contains, case-insensitive)."
    ),
    "properties": {"kind": {"type": "string", "enum": ["status", "perf", "text"]}},
    "required": ["kind"],
}

_ACTION = {
    "type": "object",
    "description": (
        'One of: {"kind": "telegram", "text": "..."} (to every allowed chat); '
        '{"kind": "pause_llm"}; {"kind": "resume_llm"}; {"kind": "host_command", '
        '"command": "..."} (runs on the host at once; env ASM_RULE, ASM_CHECK, ASM_RUN, '
        "ASM_STATUS, ASM_SUMMARY; the whole run as one JSON document on stdin: rule, check, "
        'run, status, summary, output, findings, perf); {"kind": "mcp_call", "server": "...", '
        '"tool": "...", "arguments": {...}} (a tool of an enabled MCP server). Texts, commands '
        "and string arguments may hold {check} {status} {summary} {findings} {output} "
        "{perf.<label>}; in a command each becomes a reference to an environment variable that "
        "holds the value (never text in the command; a command that hands it to another "
        "shell, ssh, bash -c, eval, or reads it in arithmetic, $(( )), [[ -eq ]], runs it as "
        "code there), ${name} stays the shell's, and "
        "a jq object written like a placeholder is replaced too: read $ASM_* or stdin instead."
    ),
    "properties": {
        "kind": {
            "type": "string",
            "enum": ["telegram", "pause_llm", "resume_llm", "host_command", "mcp_call"],
        }
    },
    "required": ["kind"],
}


def _errors(exc: ValidationError) -> str:
    return "; ".join(
        f"{'.'.join(str(p) for p in e['loc']) or 'rule'}: {e['msg']}" for e in exc.errors()
    )


def rule_tools(app: AppContext, session: str) -> list[AgentTool]:
    async def rule_draft(args: dict[str, Any]) -> Any:
        try:
            draft = RuleCreate.model_validate(args)
        except ValidationError as exc:
            raise ToolError(_errors(exc)) from None
        job = await app.jobs.store.get(draft.check_slug)
        if job is None or job["kind"] != "check":
            raise ToolError(f"no check {draft.check_slug!r} (checks_list shows them)")
        data = draft.model_dump()
        try:
            test = await app.rules.try_rule(draft.check_slug, data["conditions"], data["actions"])
        except RuleError as exc:
            raise ToolError(str(exc)) from None
        from ..chat.audit import record_call

        await record_call(app.db, "rules", session, tool=NAME, check=draft.check_slug)
        return {
            "draft": data,
            "test": test,
            "saved": False,
            "note": "NOT saved: the owner opens it in the rule editor (the button under this "
            "call) and saves it there. Never say it is saved or active.",
        }

    return [
        AgentTool(
            NAME,
            "Draft a rule for the owner: when a run of one check meets every condition, the "
            "actions run at once, in order, with no approval (after every stored run of the "
            "check, while the conditions hold). Checks the rule and tests it against the "
            "check's newest run; saves nothing. Read the check's latest output first "
            "(check_read) to find its status, perf labels and texts.",
            {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "A short unique name."},
                    "check_slug": {"type": "string", "description": "The check it watches."},
                    "conditions": {
                        "type": "array",
                        "items": _CONDITION,
                        "description": "All must hold (none: every run).",
                    },
                    "actions": {"type": "array", "items": _ACTION, "minItems": 1},
                },
                "required": ["name", "check_slug", "actions"],
            },
            rule_draft,
        )
    ]
