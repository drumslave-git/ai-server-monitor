"""Testing a check's rules against its runs and carrying out their actions.

`JobRunner` calls `RuleEngine.fire` after it stored a check's run (not after a run that was
stopped, nor when the run could not be stored). The rules are tested and their actions run in
a background task the engine keeps; the run does not wait for them. Each rule is tested on its
own: one whose conditions cannot be tested gets a failed firing and the others go on. Actions
of one firing run in order, and one that fails does not stop the next. Before each action the
rule is read again: once it is switched off the actions left are skipped, and once it is
deleted (its firings go with it) they are not run. Firings of the same or other rules run side
by side; a host command or MCP call waits for the action service's single lock like any
action, so when actions take longer than the check's interval their firings wait in turn: none
is dropped.
"""

from __future__ import annotations

import asyncio
import html
import json
import logging
import operator
import re
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ..actions import ActionError
from ..benchmarks.lock import BenchmarkRunning
from .schemas import PLACEHOLDER, RuleError
from .store import INTERRUPTED, RuleStore

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

EVENT = "rule.fired"
"""Published when a firing starts and when it ends: {firing_id, rule_id, check_slug, status}."""

COMMAND_LIMIT = 4000
"""The host command's own limit (`HostCommandArgs.command`), counted on the command as it runs:
with the references its placeholders become (the values are in its environment, not in it)."""
TOO_LONG = (
    f"with the references to the values the command is longer than {COMMAND_LIMIT} characters"
)

ENV_OF = {
    "check": "ASM_CHECK",
    "status": "ASM_STATUS",
    "summary": "ASM_SUMMARY",
    "findings": "ASM_FINDINGS",
    "output": "ASM_OUTPUT",
}
"""The environment variable of each placeholder a host command can have. `{perf.<label>}` has
`ASM_PERF_<n>`, n counting the distinct labels in the command from 1. ASM_CHECK, ASM_STATUS
and ASM_SUMMARY are also set by `run_env` (the same values)."""

_OPS: dict[str, Callable[[float, float], bool]] = {
    "<": operator.lt,
    "<=": operator.le,
    "=": operator.eq,
    "!=": operator.ne,
    ">=": operator.ge,
    ">": operator.gt,
}


class MissingValue(Exception):
    """A placeholder names a performance value the run does not have."""


# ---------------------------------------------------------------------- reading a run


def number_text(value: float) -> str:
    """45.0 → "45", 12.5 → "12.5"."""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def findings_text(findings: list[dict[str, Any]]) -> str:
    """One line per finding: "WARN: title — detail"."""
    lines = []
    for f in findings:
        line = f"{str(f.get('severity', '')).upper()}: {f.get('title', '')}"
        if f.get("detail"):
            line += f" — {f['detail']}"
        lines.append(line)
    return "\n".join(lines)


def _perf(run: dict[str, Any], label: str) -> dict[str, Any] | None:
    return next((p for p in run.get("perf") or [] if p.get("label") == label), None)


def _text_of(run: dict[str, Any], source: str) -> str:
    if source == "summary":
        return run.get("summary") or ""
    if source == "output":
        return run.get("output") or ""
    parts: list[str] = []
    for f in run.get("findings") or []:
        parts += [f.get("title") or "", f.get("detail") or "", *(f.get("evidence") or [])]
    return "\n".join(parts)


def holds(condition: dict[str, Any], run: dict[str, Any]) -> tuple[bool, str]:
    """Whether `condition` holds for `run`, and what the run had."""
    kind = condition["kind"]
    if kind == "status":
        return run["status"] in condition["statuses"], f"status is {run['status']}"
    if kind == "perf":
        label = condition["label"]
        item = _perf(run, label)
        if item is None:
            return False, f"no performance value {label!r}"
        if item.get("value") is None:
            return False, f"{label} has no number"
        value = item["value"]
        held = _OPS[condition["op"]](value, condition["value"])
        return held, f"{label} = {number_text(value)}{item.get('uom') or ''}"
    found = condition["text"].casefold() in _text_of(run, condition["source"]).casefold()
    held = found if condition["op"] == "contains" else not found
    verb = "contains" if found else "does not contain"
    return held, f"{condition['source']} {verb} {condition['text']!r}"


def matches(conditions: list[dict[str, Any]], run: dict[str, Any]) -> bool:
    return all(holds(c, run)[0] for c in conditions)


def _value(name: str, run: dict[str, Any], slug: str) -> str:
    if name == "check":
        return slug
    if name == "status":
        return str(run["status"])
    if name == "summary":
        return run.get("summary") or ""
    if name == "output":
        return run.get("output") or ""
    if name == "findings":
        return findings_text(run.get("findings") or [])
    label = name.removeprefix("perf.")
    item = _perf(run, label)
    if item is None or item.get("value") is None:
        raise MissingValue(f"the run has no performance value {label!r}")
    return number_text(item["value"])


def fill(text: str, run: dict[str, Any], slug: str) -> str:
    """`text` with its placeholders replaced by the run's values. Raises MissingValue."""
    return PLACEHOLDER.sub(lambda m: _value(m.group(1), run, slug), text)


_HEREDOC = re.compile(r"<<(-?)[ \t]*(?:'([^'\n]*)'|\"([^\"\n]*)\"|\\?([^\s;&|<>()'\"]+))")
_COMMENT_AFTER = " \t\n;&|()"


def _quote_states(template: str, wanted: set[int]) -> dict[int, str]:
    """How the shell reads the template at each position in `wanted`: "none" (outside quotes),
    "double", "single" or "heredoc" (the body of a heredoc: `${VAR}` expands in it). A small
    scan of quotes, backslashes, comments, heredocs, `$(...)`, parentheses and backticks (each
    starts its own quoting); it knows nothing of `$'...'`, a quoted heredoc delimiter, backticks
    nested in backticks (an escaped \\` inside `...`) or the `)` that ends a `case` pattern
    inside `$(...)` or `(...)` (it takes it for the end of those), where its reading can be
    off. Being off only makes a reference come out as a different, still harmless, text (see
    `host_command`)."""
    states: dict[int, str] = {}
    state = "none"
    pending: list[tuple[str, bool]] = []  # heredocs whose body starts at the next line
    body: tuple[str, bool] | None = None
    outer: list[tuple[str, str]] = []  # (state around, what opened the inner part: "(" or "`")
    i, n = 0, len(template)

    def move(to: int, as_state: str) -> None:
        for k in range(i, to):
            if k in wanted:
                states[k] = as_state

    while i < n:
        if body is not None:
            end = template.find("\n", i)
            end = n if end < 0 else end
            move(end, "heredoc")
            line = template[i:end]
            if (line.lstrip("\t") if body[1] else line) == body[0]:
                body = pending.pop(0) if pending else None
            i = end + 1
            continue
        c = template[i]
        step = 1
        if state == "single":
            if c == "'":
                move(i + 1, state)
                state = "none"
        elif c == "\\":
            step = 2
        elif c == "$" and template.startswith("$(", i):
            outer.append((state, "("))
            state, step = "none", 2
        elif c == "`":
            if state == "none" and outer and outer[-1][1] == "`":
                state = outer.pop()[0]
            else:
                outer.append((state, "`"))
                state = "none"
        elif c == '"':
            move(i + 1, state)
            state = "none" if state == "double" else "double"
        elif state == "double":
            pass
        elif c == "(":
            outer.append((state, "("))
        elif c == ")":
            if outer and outer[-1][1] == "(":
                state = outer.pop()[0]
        elif c == "'":
            move(i + 1, state)
            state = "single"
        elif c == "#" and (i == 0 or template[i - 1] in _COMMENT_AFTER):
            end = template.find("\n", i)
            step = (n if end < 0 else end) - i
        elif c == "\n" and pending:
            body = pending.pop(0)
        elif c == "<" and template.startswith("<<", i) and not template.startswith("<<<", i):
            if m := _HEREDOC.match(template, i):
                strip, single, double, bare = m.groups()
                pending.append(
                    (next(d for d in (single, double, bare) if d is not None), bool(strip))
                )
                step = m.end() - i
            else:
                step = 2
        move(i + step, state)
        i += step
    return states


def host_command(command: str, run: dict[str, Any], slug: str) -> tuple[str, dict[str, str]]:
    """A rule's host command as it runs, and the environment variables its references name.
    A value is never written into the command: each placeholder becomes a reference to a
    variable (`ENV_OF`; `ASM_PERF_<n>` for a performance value) that holds it, so the shell
    that reads this command reaches it only by parameter expansion and never runs it as code,
    whatever it contains and wherever the placeholder stands. What the command does with it
    then is the command's own: handed to another shell (`ssh`, `bash -c`, `eval`, `xargs sh
    -c`) or read in arithmetic (`$(( ))`, `[[ -eq ]]`, `let`), a value is code there. The
    reference is `"${VAR}"` outside quotes,
    `${VAR}` inside double quotes and in a heredoc, and `'"${VAR}"'` inside single quotes (close
    the quote, refer, open it again); `_quote_states` reads the quotes. A reading that is off
    (inside `$(...)`, a quoted heredoc delimiter, backticks nested in backticks, a `case`
    pattern) can leave the value unquoted (the shell splits it into words) or printed as
    `${VAR}`, never run. Raises MissingValue."""
    found = list(PLACEHOLDER.finditer(command))
    states = _quote_states(command, {m.start() for m in found})
    env: dict[str, str] = {}
    labels: dict[str, str] = {}

    def refer(m: re.Match[str]) -> str:
        name = m.group(1)
        if name.startswith("perf."):
            var = labels.setdefault(name, f"ASM_PERF_{len(labels) + 1}")
        else:
            var = ENV_OF[name]
        env[var] = _value(name, run, slug)
        ref = "${" + var + "}"
        return {"double": ref, "heredoc": ref, "single": "'\"" + ref + "\"'"}.get(
            states[m.start()], '"' + ref + '"'
        )

    return PLACEHOLDER.sub(refer, command), env


def fill_args(value: Any, run: dict[str, Any], slug: str) -> Any:
    """MCP arguments with the placeholders filled in their string values."""
    if isinstance(value, str):
        return fill(value, run, slug)
    if isinstance(value, list):
        return [fill_args(v, run, slug) for v in value]
    if isinstance(value, dict):
        return {k: fill_args(v, run, slug) for k, v in value.items()}
    return value


def run_env(rule: dict[str, Any], run: dict[str, Any], slug: str) -> dict[str, str]:
    """The run's values every rule's host command gets as environment variables: the rule,
    check, run, status and summary. The placeholders of the command add the variables they
    refer to (`host_command`), so ASM_OUTPUT and ASM_FINDINGS can be megabytes; the audit row
    keeps the whole environment."""
    return {
        "ASM_RULE": rule["name"],
        "ASM_CHECK": slug,
        "ASM_RUN": str(run["id"]),
        "ASM_STATUS": str(run["status"]),
        "ASM_SUMMARY": run.get("summary") or "",
    }


def run_document(rule: dict[str, Any], run: dict[str, Any], slug: str) -> bytes:
    """The whole run as one JSON document: what a rule's host command reads on stdin."""
    return json.dumps(
        {
            "rule": rule["name"],
            "check": slug,
            "run": run["id"],
            "status": run["status"],
            "summary": run.get("summary"),
            "output": run.get("output"),
            "findings": run.get("findings") or [],
            "perf": run.get("perf") or [],
        },
        ensure_ascii=False,
    ).encode()


def preview(action: dict[str, Any], run: dict[str, Any], slug: str) -> dict[str, Any]:
    """What the action would send with this run (the editor's test; nothing runs)."""
    kind = action["kind"]
    try:
        if kind == "telegram":
            text = fill(action["text"], run, slug)
        elif kind == "host_command":
            command, env = host_command(action["command"], run, slug)
            text = command + "".join(f"\n\n{var}={value}" for var, value in env.items())
            if len(command) > COMMAND_LIMIT:
                return {"kind": kind, "text": text, "error": TOO_LONG}
        elif kind == "mcp_call":
            text = json.dumps(fill_args(action["arguments"], run, slug), ensure_ascii=False)
        else:
            text = None
    except MissingValue as exc:
        return {"kind": kind, "error": str(exc)}
    return {"kind": kind, "text": text}


def _from_record(record: dict[str, Any]) -> dict[str, Any]:
    """An action log row → the firing's result for that action."""
    status, result = record["status"], record.get("result") or {}
    out: dict[str, Any] = {"action_id": record["id"]}
    if status == "executed":
        if record["action"] == "host_command":
            if result.get("stopped"):
                return {**out, "status": "failed", "detail": f"stopped: {result['stopped']}"}
            code = result.get("exit_code")
            return {**out, "status": "ok" if code == 0 else "failed", "detail": f"exit code {code}"}
        return {**out, "status": "ok", "detail": "done"}
    if status == "dry_run":
        return {**out, "status": "dry_run", "detail": f"dry run: {result.get('would', '')}"}
    if status == "suggested":
        return {**out, "status": "suggested", "detail": "the policy is suggest: recorded, not run"}
    # No "queued": host_command and mcp_call have no hourly cap (`ActionService._run`).
    why = result.get("error") or result.get("detail") or status
    return {**out, "status": "failed", "detail": f"{status}: {why}"}


# ---------------------------------------------------------------------- the engine


class RuleEngine:
    def __init__(self, app: AppContext):
        self.app = app
        self.store = RuleStore(app.db)
        self._tasks: set[asyncio.Task[Any]] = set()
        self._closed = False

    def fire(self, slug: str, run_id: int) -> None:
        """Test `slug`'s enabled rules against its stored run `run_id` and carry out the actions
        of those that hold, in the background. Does nothing once the engine is closed."""
        if self._closed:
            return
        task = asyncio.create_task(self._fire(slug, run_id), name=f"rules:{slug}#{run_id}")
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def wait(self) -> None:
        """Wait until no firing is in flight (tests)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def close(self) -> None:
        """At stop: fire nothing more, and cancel the firings in flight; their actions that had
        not finished are stored as interrupted."""
        self._closed = True
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def try_rule(
        self,
        slug: str,
        conditions: list[dict[str, Any]],
        actions: list[dict[str, Any]],
        run_id: int | None = None,
    ) -> dict[str, Any]:
        """Test a rule as written against one stored run of `slug` (`run_id`, or the check's
        last run as its page shows it: the newest finished one, a run a stop interrupted left
        out when the check has a real result; `JobStore.latest_runs`). Each condition's result
        and each action's filled text; nothing runs. Raises RuleError for a run of another
        check."""
        if run_id is None:
            last = (await self.app.jobs.store.latest_runs()).get(slug)
            run_id = int(last["id"]) if last else None
        run = await self.app.jobs.store.get_run(run_id) if run_id is not None else None
        if run is not None and run["job_slug"] != slug:
            raise RuleError(f"run {run_id} is not a run of {slug!r}")
        if run is None:
            if run_id is not None:
                raise RuleError(f"no run {run_id}")
            return {"run": None, "matches": False, "conditions": [], "actions": []}
        tested = [holds(c, run) for c in conditions]
        return {
            "run": {k: run[k] for k in ("id", "status", "started", "summary")},
            "matches": all(held for held, _ in tested),
            "conditions": [{"holds": held, "detail": detail} for held, detail in tested],
            "actions": [preview(a, run, slug) for a in actions],
        }

    async def _fire(self, slug: str, run_id: int) -> None:
        try:
            rules = await self.store.enabled_for(slug)
            if not rules:
                return
            run = await self.app.jobs.store.get_run(run_id)
            if run is None:
                return
        except Exception:
            log.exception("the rules of %s could not be read for run %s", slug, run_id)
            return
        outcomes = await asyncio.gather(
            *(self._rule(rule, run, slug) for rule in rules), return_exceptions=True
        )
        for rule, outcome in zip(rules, outcomes, strict=True):
            if isinstance(outcome, BaseException):
                log.error("rule %r failed on run %s", rule["name"], run_id, exc_info=outcome)

    async def _rule(self, rule: dict[str, Any], run: dict[str, Any], slug: str) -> None:
        """Test one rule and carry out its actions when it holds. A rule whose conditions
        cannot be tested gets a failed firing; the other rules go on."""
        try:
            held = matches(rule["conditions"], run)
        except Exception as exc:
            log.exception("rule %r: its conditions could not be tested", rule["name"])
            detail = f"its conditions could not be tested: {type(exc).__name__}: {exc}"
            results = [
                {"kind": a["kind"], "status": "failed", "detail": detail, "action_id": None}
                for a in rule["actions"]
            ]
            firing_id = await self.store.start_firing(rule["id"], run["id"], slug, results)
            if firing_id is None:
                log.info("rule %r was deleted: it does not fire", rule["name"])
                return
            await self.store.save_results(firing_id, results, finished=True)
            self._announce(firing_id, rule, slug, "failed")
            return
        if held:
            await self._carry_out(rule, run, slug)

    async def _carry_out(self, rule: dict[str, Any], run: dict[str, Any], slug: str) -> None:
        results: list[dict[str, Any]] = [
            {"kind": a["kind"], "status": "pending", "detail": "", "action_id": None}
            for a in rule["actions"]
        ]
        firing_id = await self.store.start_firing(rule["id"], run["id"], slug, results)
        if firing_id is None:
            log.info("rule %r was deleted: it does not fire", rule["name"])
            return
        self._announce(firing_id, rule, slug, "running")
        log.info("rule %r fired on run %s of %s", rule["name"], run["id"], slug)
        try:
            for index, action in enumerate(rule["actions"]):
                why = await self._skip(rule)
                if why is not None:
                    results[index] = {**results[index], "status": "skipped", "detail": why}
                else:
                    results[index] = await self._action(rule, action, run, slug)
                await self.store.save_results(firing_id, results)
        except asyncio.CancelledError:
            for result in results:
                if result["status"] == "pending":
                    result.update(status="interrupted", detail=INTERRUPTED)
            await asyncio.shield(self.store.save_results(firing_id, results, finished=True))
            raise
        await self.store.save_results(firing_id, results, finished=True)
        bad = any(r["status"] in ("failed", "interrupted") for r in results)
        self._announce(firing_id, rule, slug, "failed" if bad else "ok")

    async def _skip(self, rule: dict[str, Any]) -> str | None:
        """Why the rule's next action is not run: the rule was switched off or deleted while
        its firing ran. A deleted rule took its firings with it, so its skips are only
        logged."""
        enabled = await self.store.enabled(rule["id"])
        if enabled is None:
            log.info("rule %r was deleted: its next action is skipped", rule["name"])
            return "skipped: the rule was deleted"
        if not enabled:
            return "skipped: the rule was switched off"
        return None

    def _announce(self, firing_id: int, rule: dict[str, Any], slug: str, status: str) -> None:
        self.app.events.publish(
            EVENT,
            {"firing_id": firing_id, "rule_id": rule["id"], "check_slug": slug, "status": status},
        )

    async def _action(
        self, rule: dict[str, Any], action: dict[str, Any], run: dict[str, Any], slug: str
    ) -> dict[str, Any]:
        """Carry out one action; returns its result (a failure is a result, not an error)."""
        kind = action["kind"]
        out: dict[str, Any] = {"kind": kind, "status": "ok", "detail": "", "action_id": None}
        by = f"rule: {rule['name']}"
        try:
            if kind == "telegram":
                out.update(await self._telegram(fill(action["text"], run, slug)))
            elif kind == "pause_llm":
                was = self.app.automation.paused
                cancelled = await self.app.pause_llm(by)
                out["detail"] = "already paused" if was else "paused"
                if await self.app.benchmark_lock.keep_paused(by):
                    out["detail"] += "; stays paused after the benchmark"
                if cancelled:
                    out["detail"] += f"; cancelled {', '.join(cancelled)}"
            elif kind == "resume_llm":
                was = self.app.automation.paused
                await self.app.resume_llm(by)
                out["detail"] = "resumed" if was else "was not paused"
            elif kind == "host_command":
                command, values = host_command(action["command"], run, slug)
                if len(command) > COMMAND_LIMIT:
                    raise ActionError(TOO_LONG)
                args = {
                    "title": rule["name"],
                    "command": command,
                    "env": {**run_env(rule, run, slug), **values},
                }
                record = await self.app.actions.run_now(
                    "host_command",
                    args,
                    f"rule:{rule['id']}",
                    decided_by=by,
                    stdin=run_document(rule, run, slug),
                )
                out.update(_from_record(record))
            else:
                args = {
                    "title": rule["name"],
                    "server": action["server"],
                    "tool": action["tool"],
                    "arguments": fill_args(action["arguments"], run, slug),
                }
                record = await self.app.actions.run_now(
                    "mcp_call", args, f"rule:{rule['id']}", decided_by=by
                )
                out.update(_from_record(record))
        except (MissingValue, ActionError, BenchmarkRunning) as exc:
            out.update(status="failed", detail=str(exc))
        except Exception as exc:
            log.exception("rule %r: its %s action crashed", rule["name"], kind)
            out.update(status="failed", detail=f"{type(exc).__name__}: {exc}")
        return out

    async def _telegram(self, text: str) -> dict[str, Any]:
        bot = self.app.telegram
        if bot is None:
            return {"status": "failed", "detail": "Telegram is not configured"}
        if not bot.allowed:
            return {"status": "failed", "detail": "no allowed chat IDs are set"}
        # markdown=False sends the text as HTML (the bot's send also splits it at Telegram's
        # 4096 characters), so it is escaped to arrive as written.
        failed = await bot.broadcast(html.escape(text, quote=False), markdown=False)
        if failed:
            sent = len(bot.allowed) - len(failed)
            why = "; ".join(f"chat {chat}: {reason}" for chat, reason in failed)
            return {"status": "failed", "detail": f"sent to {sent} of {len(bot.allowed)}; {why}"}
        return {"status": "ok", "detail": f"sent to {len(bot.allowed)} chat(s)"}
