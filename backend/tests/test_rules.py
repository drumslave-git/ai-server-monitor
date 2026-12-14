"""Rules: a check's stored run tested against a rule's conditions, and the rule's actions carried
out at once (rules/). The four cases the owner asked for are the `test_acceptance_*` tests."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shlex
import shutil
import sqlite3
import subprocess
import sys
import time
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.actions.host_command import HostCommandArgs
from ai_server_monitor.agent.shell import ShellResult
from ai_server_monitor.benchmarks.lock import BenchmarkRunning
from ai_server_monitor.chat import audit
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.context import AppContext
from ai_server_monitor.jobs.schemas import JobCreate
from ai_server_monitor.rules.engine import (
    COMMAND_LIMIT,
    EVENT,
    MissingValue,
    _from_record,
    fill,
    fill_args,
    findings_text,
    holds,
    host_command,
    matches,
    number_text,
    preview,
    run_document,
    run_env,
)
from ai_server_monitor.rules.schemas import RuleCreate
from ai_server_monitor.rules.store import INTERRUPTED

from .conftest import CTX, LLM_URL
from .jobfakes import ScriptedModels, ScriptShell, tool
from .mcp_fake import FakeMcp
from .test_chat import ask
from .test_jobs import SCRIPT, make_app, make_check, run

ECOFLOW = "power:ecoflow"
LOW = (1, "WARN - battery 45%, discharging | battery=45%;50;20\n")
FULL = (0, "OK - battery 100%, charging | battery=100%;50;20\n")

linux_only = pytest.mark.skipif(os.name != "posix", reason="runs a real process group")

RUN: dict[str, Any] = {
    "id": 7,
    "status": "warn",
    "summary": "WARN - battery 45%, discharging",
    "output": "WARN - battery 45%, discharging | battery=45%;50;20 watts=U\nslot 2 stalled\n",
    "findings": [
        {
            "severity": "warn",
            "title": "Battery low",
            "detail": "45% left",
            "evidence": ["slot 2 STALLED"],
        }
    ],
    "perf": [
        {"label": "battery", "value": 45.0, "uom": "%"},
        {"label": "watts", "value": None, "uom": ""},
    ],
}

LOW_BATTERY = [
    {"kind": "perf", "label": "battery", "op": "<", "value": 50},
    {"kind": "text", "source": "summary", "op": "contains", "text": "discharging"},
]


# ---------------------------------------------------------------- reading a run


def test_a_status_condition_holds_for_the_listed_statuses() -> None:
    assert holds({"kind": "status", "statuses": ["warn", "crit"]}, RUN) == (True, "status is warn")
    assert holds({"kind": "status", "statuses": ["ok"]}, RUN) == (False, "status is warn")


@pytest.mark.parametrize(
    ("op", "value", "held"),
    [
        ("<", 50, True),
        ("<", 45, False),
        ("<=", 45, True),
        ("=", 45, True),
        ("!=", 45, False),
        (">=", 46, False),
        (">", 44.5, True),
    ],
)
def test_a_perf_condition_compares_the_value(op: str, value: float, held: bool) -> None:
    condition = {"kind": "perf", "label": "battery", "op": op, "value": value}
    assert holds(condition, RUN) == (held, "battery = 45%")


def test_a_perf_condition_without_the_value_or_its_number_does_not_hold() -> None:
    missing = {"kind": "perf", "label": "input", "op": ">", "value": 0}
    assert holds(missing, RUN) == (False, "no performance value 'input'")
    unknown = {"kind": "perf", "label": "watts", "op": ">", "value": 0}
    assert holds(unknown, RUN) == (False, "watts has no number")


def test_a_text_condition_reads_its_source_and_ignores_case() -> None:
    def text(source: str, op: str, value: str) -> tuple[bool, str]:
        return holds({"kind": "text", "source": source, "op": op, "text": value}, RUN)

    assert text("summary", "contains", "DISCHARGING") == (
        True,
        "summary contains 'DISCHARGING'",
    )
    assert text("output", "not_contains", "stalled") == (False, "output contains 'stalled'")
    # findings: title, detail and evidence
    assert text("findings", "contains", "slot 2 stalled")[0] is True
    assert text("findings", "contains", "45% LEFT")[0] is True
    assert text("findings", "not_contains", "nothing") == (
        True,
        "findings does not contain 'nothing'",
    )
    assert text("summary", "contains", "x")[0] is False


def test_all_conditions_must_hold_and_none_holds_for_every_run() -> None:
    assert matches([], RUN) is True
    assert matches(LOW_BATTERY, RUN) is True
    assert matches([*LOW_BATTERY, {"kind": "status", "statuses": ["ok"]}], RUN) is False


def test_numbers_and_findings_as_text() -> None:
    assert (number_text(45.0), number_text(12.5), number_text(3)) == ("45", "12.5", "3")
    assert findings_text(RUN["findings"]) == "WARN: Battery low — 45% left"
    assert findings_text([{"severity": "crit", "title": "Disk full"}]) == "CRIT: Disk full"


# ---------------------------------------------------------------- placeholders


def test_placeholders_are_filled_and_other_braces_stay() -> None:
    assert fill("{check} is {status}: {perf.battery}%", RUN, ECOFLOW) == (
        "power:ecoflow is warn: 45%"
    )
    assert fill("{summary}|{findings}", RUN, ECOFLOW) == (
        "WARN - battery 45%, discharging|WARN: Battery low — 45% left"
    )
    assert fill("{output}", RUN, ECOFLOW) == RUN["output"]
    shell = "echo ${HOME} | awk '{print $1}' {nope} {perf.} {STATUS} jq '{a: .b}'"
    assert fill(shell, RUN, ECOFLOW) == shell
    # after a `$` a placeholder's name is the shell's own variable
    shell = 'echo "${output}" ${status} ${perf.battery} {status}'
    assert fill(shell, RUN, ECOFLOW) == 'echo "${output}" ${status} ${perf.battery} warn'
    assert fill("costs ${check}", RUN, ECOFLOW) == "costs ${check}"


def test_a_perf_condition_needs_a_real_number() -> None:
    from pydantic import ValidationError

    base = {"name": "n", "check_slug": ECOFLOW, "actions": [{"kind": "pause_llm"}]}
    for bad in (float("nan"), float("inf"), float("-inf")):
        condition = {"kind": "perf", "label": "battery", "op": "<", "value": bad}
        with pytest.raises(ValidationError, match="finite number"):
            RuleCreate.model_validate({**base, "conditions": [condition]})
    condition = {"kind": "perf", "label": "battery", "op": "<", "value": 50}
    assert RuleCreate.model_validate({**base, "conditions": [condition]}).conditions


def test_a_host_command_refers_to_its_values_instead_of_holding_them() -> None:
    command, env = host_command("echo {summary} {perf.battery} {check}", RUN, ECOFLOW)
    assert command == 'echo "${ASM_SUMMARY}" "${ASM_PERF_1}" "${ASM_CHECK}"'
    assert env == {
        "ASM_SUMMARY": "WARN - battery 45%, discharging",
        "ASM_PERF_1": "45",
        "ASM_CHECK": ECOFLOW,
    }
    run = {**RUN, "summary": "it's $(rm -rf /)"}
    assert host_command("echo {summary}", run, ECOFLOW) == (
        'echo "${ASM_SUMMARY}"',
        {"ASM_SUMMARY": "it's $(rm -rf /)"},
    )


def test_every_placeholder_has_its_variable_and_the_same_label_shares_one() -> None:
    template = (
        "{check} {status} {summary} {findings} {output} {perf.battery} {perf.watts} {perf.battery}"
    )
    run = {**RUN, "perf": [*RUN["perf"][:1], {"label": "watts", "value": 3.5, "uom": "W"}]}
    command, env = host_command(template, run, ECOFLOW)
    names = ["CHECK", "STATUS", "SUMMARY", "FINDINGS", "OUTPUT", "PERF_1", "PERF_2", "PERF_1"]
    assert command == " ".join(f'"${{ASM_{name}}}"' for name in names)
    assert env == {
        "ASM_CHECK": ECOFLOW,
        "ASM_STATUS": "warn",
        "ASM_SUMMARY": RUN["summary"],
        "ASM_FINDINGS": findings_text(RUN["findings"]),
        "ASM_OUTPUT": RUN["output"],
        "ASM_PERF_1": "45",
        "ASM_PERF_2": "3.5",
    }


def test_the_variables_the_rule_already_sets_hold_what_the_placeholders_give() -> None:
    rule = {"name": "r"}
    fixed = run_env(rule, RUN, ECOFLOW)
    _, env = host_command("{check} {status} {summary}", RUN, ECOFLOW)
    assert {k: fixed[k] for k in env} == env


@pytest.mark.parametrize(
    ("template", "command"),
    [
        ("echo {summary}", 'echo "${ASM_SUMMARY}"'),
        ('echo "{summary}"', 'echo "${ASM_SUMMARY}"'),
        ("echo '{summary}'", "echo ''\"${ASM_SUMMARY}\"''"),
        ("echo 'it''s {summary}'", "echo 'it''s '\"${ASM_SUMMARY}\"''"),
        ('echo "a" {summary} "b"', 'echo "a" "${ASM_SUMMARY}" "b"'),
        ('echo \\"{summary}\\"', 'echo \\""${ASM_SUMMARY}"\\"'),
        ('echo "say \\"hi\\" {summary}"', 'echo "say \\"hi\\" ${ASM_SUMMARY}"'),
        ("echo '\\' {summary}", "echo '\\' \"${ASM_SUMMARY}\""),
        (
            "cat <<EOF\nis {summary}\nEOF\necho {status}",
            'cat <<EOF\nis ${ASM_SUMMARY}\nEOF\necho "${ASM_STATUS}"',
        ),
        ("cat <<-EOF\n\t'{summary}'\n\tEOF", "cat <<-EOF\n\t'${ASM_SUMMARY}'\n\tEOF"),
        ('cat <<"EOF"\n{summary}\nEOF', 'cat <<"EOF"\n${ASM_SUMMARY}\nEOF'),
        (
            "echo \"$(printf %s '{summary}') {summary}\" {summary}",
            'echo "$(printf %s \'\'"${ASM_SUMMARY}"\'\') ${ASM_SUMMARY}" "${ASM_SUMMARY}"',
        ),
        (
            "echo `echo '{summary}'` '{summary}'",
            "echo `echo ''\"${ASM_SUMMARY}\"''` ''\"${ASM_SUMMARY}\"''",
        ),
        (
            '(echo "{summary}"; echo {status}) # {summary}\necho {summary}',
            '(echo "${ASM_SUMMARY}"; echo "${ASM_STATUS}") # "${ASM_SUMMARY}"\n'
            'echo "${ASM_SUMMARY}"',
        ),
        ("echo ${output} {summary}", 'echo ${output} "${ASM_SUMMARY}"'),
        ("echo {not a placeholder} {summary}", 'echo {not a placeholder} "${ASM_SUMMARY}"'),
    ],
)
def test_the_scan_of_the_quotes_picks_the_form_of_each_reference(
    template: str, command: str
) -> None:
    assert host_command(template, RUN, ECOFLOW)[0] == command


NASTY = "$(touch MARK) `touch MARK` \"a b\" 'c' \\ ${HOME} $HOME\n  two  lines \n"


def _bash() -> str | None:
    if os.name == "posix":
        return shutil.which("bash")
    git = Path("C:/Program Files/Git/bin/bash.exe")  # not Windows' own WSL launcher
    return str(git) if git.exists() else None


@pytest.mark.skipif(_bash() is None, reason="needs a bash to run the command with")
@pytest.mark.parametrize(
    ("template", "written"),
    [
        ('printf %s "{summary}" > OUT', NASTY),
        ("printf %s '{summary}' > OUT", NASTY),
        ("printf %s {summary} > OUT", NASTY),
        ('echo "{summary}" > OUT', NASTY + "\n"),
        ("echo '{summary}' > OUT", NASTY + "\n"),
        ("cat > OUT <<EOF\n{summary}\nEOF", NASTY + "\n"),
        ('echo "a {summary} b" "{status}" > OUT', f"a {NASTY} b warn\n"),
        # a command substitution drops the newlines at the end of what it prints
        ("echo \"$(printf %s '{summary}')\" > OUT", NASTY.rstrip("\n") + "\n"),
    ],
)
def test_a_value_is_written_exactly_and_never_runs_as_code(
    template: str, written: str, tmp_path: Path
) -> None:
    run = {**RUN, "summary": NASTY}
    command, env = host_command(template, run, ECOFLOW)
    done = subprocess.run(
        [_bash(), "-c", command],
        cwd=tmp_path,
        env={**os.environ, **run_env({"name": "r"}, run, ECOFLOW), **env},
        capture_output=True,
        timeout=30,
        check=False,
    )
    assert not (tmp_path / "MARK").exists(), done.stderr
    assert (tmp_path / "OUT").read_bytes().decode() == written, done.stderr


def test_a_missing_perf_value_cannot_be_filled() -> None:
    with pytest.raises(MissingValue, match="the run has no performance value 'input'"):
        fill("{perf.input}", RUN, ECOFLOW)
    with pytest.raises(MissingValue, match="'watts'"):
        fill("{perf.watts}", RUN, ECOFLOW)


def test_mcp_arguments_are_filled_in_their_strings() -> None:
    arguments = {"room": "{check}", "list": ["{status}", 3, {"left": "{perf.battery}"}], "on": True}
    assert fill_args(arguments, RUN, ECOFLOW) == {
        "room": ECOFLOW,
        "list": ["warn", 3, {"left": "45"}],
        "on": True,
    }


def test_the_command_gets_the_short_values_as_env_and_the_run_on_stdin() -> None:
    rule = {"name": "low battery"}
    assert run_env(rule, RUN, ECOFLOW) == {
        "ASM_RULE": "low battery",
        "ASM_CHECK": ECOFLOW,
        "ASM_RUN": "7",
        "ASM_STATUS": "warn",
        "ASM_SUMMARY": "WARN - battery 45%, discharging",
    }
    assert json.loads(run_document(rule, RUN, ECOFLOW)) == {
        "rule": "low battery",
        "check": ECOFLOW,
        "run": 7,
        "status": "warn",
        "summary": RUN["summary"],
        "output": RUN["output"],
        "findings": RUN["findings"],
        "perf": RUN["perf"],
    }


def test_the_editor_preview_fills_each_action() -> None:
    def show(action: dict[str, Any], run: dict[str, Any] = RUN) -> dict[str, Any]:
        return preview(action, run, ECOFLOW)

    assert show({"kind": "telegram", "text": "at {perf.battery}%"}) == {
        "kind": "telegram",
        "text": "at 45%",
    }
    assert show({"kind": "host_command", "command": "echo {status}"}) == {
        "kind": "host_command",
        "text": 'echo "${ASM_STATUS}"\n\nASM_STATUS=warn',
    }
    # the command is counted as it runs, with the references: a long value is no matter
    long_run = {**RUN, "output": "x" * COMMAND_LIMIT}
    long_value = show({"kind": "host_command", "command": "echo {output}"}, long_run)
    assert long_value == {
        "kind": "host_command",
        "text": 'echo "${ASM_OUTPUT}"\n\nASM_OUTPUT=' + "x" * COMMAND_LIMIT,
    }
    too_long = show({"kind": "host_command", "command": "echo " + "{status} " * 300})
    assert too_long["error"] == (
        "with the references to the values the command is longer than 4000 characters"
    )
    assert show({"kind": "host_command", "command": "echo {perf.input}"}) == {
        "kind": "host_command",
        "error": "the run has no performance value 'input'",
    }
    mcp = {"kind": "mcp_call", "server": "qbit", "tool": "remove", "arguments": {"c": "{check}"}}
    assert show(mcp) == {"kind": "mcp_call", "text": '{"c": "power:ecoflow"}'}
    assert show({"kind": "pause_llm"}) == {"kind": "pause_llm", "text": None}


@pytest.mark.parametrize(
    ("record", "status", "detail"),
    [
        (
            {"action": "host_command", "status": "executed", "result": {"exit_code": 0}},
            "ok",
            "exit code 0",
        ),
        (
            {"action": "host_command", "status": "executed", "result": {"exit_code": 3}},
            "failed",
            "exit code 3",
        ),
        (
            {"action": "host_command", "status": "executed", "result": {"stopped": "timeout"}},
            "failed",
            "stopped: timeout",
        ),
        ({"action": "mcp_call", "status": "executed", "result": {"result": "x"}}, "ok", "done"),
        (
            {"action": "mcp_call", "status": "dry_run", "result": {"would": "set_heating → home"}},
            "dry_run",
            "dry run: set_heating → home",
        ),
        (
            {"action": "mcp_call", "status": "suggested", "result": None},
            "suggested",
            "the policy is suggest: recorded, not run",
        ),
        (
            {"action": "host_command", "status": "rejected", "result": {"detail": "policy off"}},
            "failed",
            "rejected: policy off",
        ),
        (
            {"action": "mcp_call", "status": "failed", "result": {"error": "boom"}},
            "failed",
            "failed: boom",
        ),
        ({"action": "mcp_call", "status": "expired", "result": None}, "failed", "expired: expired"),
    ],
)
def test_an_action_log_row_becomes_the_firings_result(
    record: dict[str, Any], status: str, detail: str
) -> None:
    assert _from_record({"id": 4, **record}) == {
        "action_id": 4,
        "status": status,
        "detail": detail,
    }


def test_the_audit_row_of_a_command_without_env_has_no_env() -> None:
    assert "env" not in HostCommandArgs(command="uptime").model_dump()
    assert HostCommandArgs(command="uptime", env={"A": "1"}).model_dump()["env"] == {"A": "1"}


# ---------------------------------------------------------------- fakes


class FakeBot:
    """The Telegram bot, as the rules see it: who is allowed, and a broadcast that reports
    the chats it could not reach."""

    def __init__(self, allowed: set[int], failed: list[tuple[int, str]] | None = None) -> None:
        self.allowed = allowed
        self.failed = failed or []
        self.sent: list[tuple[str, bool]] = []

    async def broadcast(self, text: str, *, markdown: bool = True) -> list[tuple[int, str]]:
        self.sent.append((text, markdown))
        return self.failed

    async def stop(self) -> None:
        pass


class RootShell:
    """The change shell, working, replaced: records command, env and stdin of each run."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.exit_code: int | None = 0
        self.stopped: str | None = None
        self.raises: Exception | None = None
        self.block: asyncio.Event | None = None

    async def run(
        self,
        command: str,
        *,
        timeout_s: float,
        env: dict[str, str] | None = None,
        stdin: bytes | None = None,
    ) -> ShellResult:
        self.calls.append({"command": command, "env": env, "stdin": stdin})
        if self.raises is not None:
            raise self.raises
        if self.block is not None:
            await self.block.wait()
        return ShellResult(self.exit_code, "done\n", 0.1, stopped=self.stopped)


@pytest.fixture
def root(monkeypatch: pytest.MonkeyPatch) -> RootShell:
    from ai_server_monitor.agent.change_shell import ChangeShell, ChangeShellStatus

    fake = RootShell()

    async def probe(self: ChangeShell) -> ChangeShellStatus:
        self.status = ChangeShellStatus(True)
        return self.status

    async def run(self: ChangeShell, command: str, **kwargs: Any) -> ShellResult:
        return await fake.run(command, **kwargs)

    monkeypatch.setattr(ChangeShell, "probe", probe)
    monkeypatch.setattr(ChangeShell, "run", run)
    return fake


def ctx_of(client: TestClient) -> Any:
    return client.app.state.ctx  # type: ignore[attr-defined]


def settle(client: TestClient) -> None:
    """Wait until the rules fired by the last runs are done."""
    client.portal.call(ctx_of(client).rules.wait)  # type: ignore[union-attr]


def add_rule(client: TestClient, **fields: Any) -> dict[str, Any]:
    body = {
        "name": "low battery",
        "check_slug": ECOFLOW,
        "conditions": LOW_BATTERY,
        "actions": [{"kind": "telegram", "text": "EcoFlow at {perf.battery}%"}],
        **fields,
    }
    created = client.post("/api/rules", json=body)
    assert created.status_code == 201, created.text
    return created.json()


def firings(client: TestClient, **params: Any) -> list[dict[str, Any]]:
    response = client.get("/api/rules/firings", params=params)
    assert response.status_code == 200, response.text
    return response.json()["firings"]


def action_row(client: TestClient, action_id: int) -> dict[str, Any]:
    response = client.get(f"/api/actions/{action_id}")
    assert response.status_code == 200, response.text
    return response.json()


def wait_until(condition: Callable[[], Any], timeout: float = 8.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


# ---------------------------------------------------------------- the API


def test_rules_are_created_listed_changed_and_deleted(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, ECOFLOW)
        made = add_rule(client)
        assert made["name"] == "low battery" and made["enabled"] is True
        assert made["conditions"][0] == {"kind": "perf", "label": "battery", "op": "<", "value": 50}
        assert made["last_firing"] is None

        again = client.post("/api/rules", json={**made, "id": None} | {"id": 0})
        assert again.status_code == 422  # extra fields are refused
        body = {"name": "low battery", "check_slug": ECOFLOW, "actions": made["actions"]}
        duplicate = client.post("/api/rules", json=body)
        assert duplicate.status_code == 409
        # a refusal about one field names it (FastAPI's loc): the editor shows it under that field
        taken = "a rule named 'low battery' exists"
        assert duplicate.json()["detail"] == [
            {"loc": ["body", "name"], "msg": taken, "type": "value_error"}
        ]
        unknown = client.post("/api/rules", json={**body, "name": "x", "check_slug": "nope"})
        assert (unknown.status_code, unknown.json()["detail"]) == (
            422,
            [{"loc": ["body", "check_slug"], "msg": "no check 'nope'", "type": "value_error"}],
        )
        summary = client.post(
            "/api/rules", json={**body, "name": "x", "check_slug": "summary:daily"}
        )
        assert summary.status_code == 422
        no_action = client.post("/api/rules", json={**body, "name": "x", "actions": []})
        assert no_action.status_code == 422

        other = add_rule(client, name="any run", check_slug="storage:usage", conditions=[])
        assert [r["name"] for r in client.get("/api/rules").json()["rules"]] == [
            "low battery",
            "any run",
        ]
        mine = client.get("/api/rules", params={"check": ECOFLOW}).json()["rules"]
        assert [r["id"] for r in mine] == [made["id"]]
        assert client.get(f"/api/rules/{made['id']}").json()["name"] == "low battery"
        assert client.get("/api/rules/9999").status_code == 404

        changed = client.patch(
            f"/api/rules/{made['id']}", json={"name": "battery low", "enabled": False}
        )
        assert changed.status_code == 200, changed.text
        assert (changed.json()["name"], changed.json()["enabled"]) == ("battery low", False)
        assert changed.json()["conditions"] == made["conditions"]  # the rest stays
        taken = client.patch(f"/api/rules/{made['id']}", json={"name": "any run"})
        assert taken.status_code == 409
        for field in ("name", "enabled", "check_slug", "conditions", "actions"):
            empty = client.patch(f"/api/rules/{made['id']}", json={field: None})
            assert (empty.status_code, empty.json()["detail"]) == (422, f"{field} cannot be empty")
        moved = client.patch(f"/api/rules/{made['id']}", json={"check_slug": "nope"})
        assert moved.status_code == 422
        assert client.patch("/api/rules/9999", json={"enabled": True}).status_code == 404

        assert client.delete(f"/api/rules/{other['id']}").status_code == 204
        assert client.delete(f"/api/rules/{other['id']}").status_code == 404
        assert [r["id"] for r in client.get("/api/rules").json()["rules"]] == [made["id"]]


def test_the_editor_tests_a_rule_against_a_stored_run(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, ECOFLOW)
        body = {
            "check_slug": ECOFLOW,
            "conditions": LOW_BATTERY,
            "actions": [
                {"kind": "telegram", "text": "{check}: {summary}"},
                {"kind": "host_command", "command": "echo {perf.input}"},
            ],
        }
        never = client.post("/api/rules/test", json=body).json()
        assert never == {"run": None, "matches": False, "conditions": [], "actions": []}

        script_shell.by_slug[ECOFLOW] = LOW
        low = run(client, ECOFLOW)
        script_shell.by_slug[ECOFLOW] = FULL
        full = run(client, ECOFLOW)

        newest = client.post("/api/rules/test", json=body).json()
        assert newest["run"]["id"] == full["id"] and newest["run"]["status"] == "ok"
        assert newest["matches"] is False
        assert newest["conditions"] == [
            {"holds": False, "detail": "battery = 100%"},
            {"holds": False, "detail": "summary does not contain 'discharging'"},
        ]
        older = client.post("/api/rules/test", json={**body, "run_id": low["id"]}).json()
        assert older["matches"] is True
        assert older["actions"] == [
            {
                "kind": "telegram",
                "text": "power:ecoflow: WARN - battery 45%, discharging",
                "error": None,
            },
            {
                "kind": "host_command",
                "text": None,
                "error": "the run has no performance value 'input'",
            },
        ]
        assert firings(client) == []  # nothing ran: no rule is saved

        other = run(client, "storage:usage")
        foreign = client.post("/api/rules/test", json={**body, "run_id": other["id"]})
        assert foreign.status_code == 422
        assert foreign.json()["detail"] == f"run {other['id']} is not a run of 'power:ecoflow'"
        gone = client.post("/api/rules/test", json={**body, "run_id": 9999})
        assert (gone.status_code, gone.json()["detail"]) == (422, "no run 9999")
        nope = client.post("/api/rules/test", json={**body, "check_slug": "nope"})
        assert nope.status_code == 422


def test_the_editor_tests_against_the_run_the_check_page_shows(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    # a run a stop interrupted says nothing about the host: the check's page shows the run
    # before it as the last one, and Test reads that same run
    from ai_server_monitor.jobs.store import INTERRUPTED as RUN_INTERRUPTED

    script_shell.by_slug[ECOFLOW] = LOW
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, ECOFLOW)
        real = run(client, ECOFLOW)
        client.portal.call(ctx_of(client).jobs.store.start_run, ECOFLOW, "schedule")  # at the kill
    with TestClient(make_app(bootstrap)) as client:
        runs = client.get(f"/api/jobs/{ECOFLOW}/runs").json()["items"]
        assert [r["error"] for r in runs] == [RUN_INTERRUPTED, None]
        shown = client.get(f"/api/jobs/{ECOFLOW}").json()["last_run"]
        body = {"check_slug": ECOFLOW, "conditions": LOW_BATTERY, "actions": []}
        tested = client.post("/api/rules/test", json=body).json()
        assert tested["run"]["id"] == shown["id"] == real["id"]
        assert tested["run"]["status"] == "warn" and tested["matches"] is True


# ---------------------------------------------------------------- the owner's four cases


def test_acceptance_1_low_battery_while_discharging_sends_a_telegram_message(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    from .test_telegram import CHAT, FakeTelegram, running
    from .test_telegram import make_app as telegram_app

    tg = FakeTelegram()
    app = telegram_app(bootstrap, tg, telegram={"allowed_chat_ids": [CHAT, 222]})
    with running(app, tg) as client:
        make_check(client, ECOFLOW)
        made = add_rule(
            client, actions=[{"kind": "telegram", "text": "EcoFlow {perf.battery}%: {summary}"}]
        )
        script_shell.by_slug[ECOFLOW] = LOW
        low = run(client, ECOFLOW)
        settle(client)
        message = "EcoFlow 45%: WARN - battery 45%, discharging"
        assert tg.texts(CHAT).count(message) == 1 and tg.texts(222).count(message) == 1
        [firing] = firings(client, rule=made["id"])
        assert (firing["status"], firing["run_id"], firing["check_slug"]) == (
            "ok",
            low["id"],
            ECOFLOW,
        )
        assert firing["rule_name"] == "low battery" and firing["finished"] is not None
        assert firing["results"] == [
            {"kind": "telegram", "status": "ok", "detail": "sent to 2 chat(s)", "action_id": None}
        ]
        assert client.get(f"/api/rules/{made['id']}").json()["last_firing"]["id"] == firing["id"]

        # charging again: the rule does not hold, nothing is sent
        script_shell.by_slug[ECOFLOW] = FULL
        run(client, ECOFLOW)
        settle(client)
        assert len(firings(client)) == 1 and tg.texts().count(message) == 2

        # the bot cannot reach anybody
        tg.refuse_sends = "Forbidden: bot was blocked by the user"
        script_shell.by_slug[ECOFLOW] = LOW
        run(client, ECOFLOW)
        settle(client)
        newest = firings(client)[0]
        assert newest["status"] == "failed"
        assert newest["results"][0]["detail"].startswith("sent to 0 of 2; chat 111: ")


def test_a_telegram_action_reports_what_it_could_not_do(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = ctx_of(client)
        make_check(client, ECOFLOW)
        add_rule(client, conditions=[], actions=[{"kind": "telegram", "text": "{status}"}])

        def detail() -> str:
            run(client, ECOFLOW)
            settle(client)
            return firings(client)[0]["results"][0]["detail"]

        assert detail() == "Telegram is not configured"
        ctx.telegram = FakeBot(set())
        assert detail() == "no allowed chat IDs are set"
        bot = FakeBot({1, 2}, [(2, "Forbidden: bot was blocked by the user")])
        ctx.telegram = bot
        assert detail() == "sent to 1 of 2; chat 2: Forbidden: bot was blocked by the user"
        assert bot.sent == [("ok", False)]  # plain text, not markdown
        bot.failed = []
        assert detail() == "sent to 2 chat(s)"
        ctx.telegram = None


def test_a_telegram_message_arrives_as_written(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    """The bot sends plain text as HTML: <, > and & are escaped, and a long message is split
    by the bot's own send."""
    from .test_telegram import CHAT, FakeTelegram, running
    from .test_telegram import make_app as telegram_app

    tg = FakeTelegram()
    with running(telegram_app(bootstrap, tg), tg) as client:
        make_check(client, ECOFLOW)
        script_shell.by_slug[ECOFLOW] = (0, "OK - <b>5 & 6</b>\n")
        long = "x" * 5000
        add_rule(client, conditions=[], actions=[{"kind": "telegram", "text": "{summary}"}])
        add_rule(client, name="long", conditions=[], actions=[{"kind": "telegram", "text": long}])
        run(client, ECOFLOW)
        settle(client)
        texts = tg.texts(CHAT)
        assert "OK - &lt;b&gt;5 &amp; 6&lt;/b&gt;" in texts
        assert [t for t in texts if t.startswith("x")] == ["x" * 4096, "x" * 904]
        assert {f["status"] for f in firings(client)} == {"ok"}


@pytest.mark.parametrize("policy", ["approve", "auto"])
def test_acceptance_2_a_container_restarting_too_often_is_stopped(
    bootstrap: Bootstrap, script_shell: ScriptShell, root: RootShell, policy: str
) -> None:
    slug = "docker:restarts"
    with TestClient(make_app(bootstrap, approvals={"shell_changes": policy})) as client:
        make_check(client, slug)
        command = (
            "jq -r '.summary' | awk '{print $3}' | xargs docker stop && "
            'echo "$ASM_RULE: {check} restarted {perf.restarts} times, {summary}"'
        )
        made = add_rule(
            client,
            name="stop the restarting container",
            check_slug=slug,
            conditions=[{"kind": "perf", "label": "restarts", "op": ">=", "value": 10}],
            actions=[{"kind": "host_command", "command": command}],
        )
        script_shell.by_slug[slug] = (2, "CRIT - container web restarts | restarts=9;5;10\n")
        run(client, slug)
        settle(client)
        assert root.calls == [] and firings(client) == []  # 9 restarts: below the line

        script_shell.by_slug[slug] = (2, "CRIT - container web restarts | restarts=12;5;10\n")
        ran = run(client, slug)
        settle(client)
        [call] = root.calls
        assert call["command"] == (
            "jq -r '.summary' | awk '{print $3}' | xargs docker stop && "
            'echo "$ASM_RULE: ${ASM_CHECK} restarted ${ASM_PERF_1} times, ${ASM_SUMMARY}"'
        )
        assert call["env"] == {
            "ASM_RULE": "stop the restarting container",
            "ASM_CHECK": slug,
            "ASM_RUN": str(ran["id"]),
            "ASM_STATUS": "crit",
            "ASM_SUMMARY": "CRIT - container web restarts",
            "ASM_PERF_1": "12",
        }
        document = json.loads(call["stdin"])
        assert document["output"] == ran["output"] and document["perf"] == ran["perf"]
        assert (document["rule"], document["run"], document["status"]) == (
            "stop the restarting container",
            ran["id"],
            "crit",
        )

        [firing] = firings(client)
        [result] = firing["results"]
        assert (firing["status"], result["status"], result["detail"]) == ("ok", "ok", "exit code 0")
        row = action_row(client, result["action_id"])
        assert (row["action"], row["status"], row["policy"]) == ("host_command", "executed", policy)
        assert row["source"] == f"rule:{made['id']}"
        assert row["decided_by"] == "rule: stop the restarting container"
        assert row["args"]["env"]["ASM_CHECK"] == slug
        assert row["result"]["stdin_bytes"] == len(call["stdin"])

        # a command that fails or is stopped makes the firing fail; the action log says executed
        root.exit_code = 1
        run(client, slug)
        settle(client)
        failed = firings(client)[0]
        assert failed["status"] == "failed" and failed["results"][0]["detail"] == "exit code 1"
        assert action_row(client, failed["results"][0]["action_id"])["status"] == "executed"
        root.exit_code, root.stopped = None, "timeout"
        run(client, slug)
        settle(client)
        assert firings(client)[0]["results"][0]["detail"] == "stopped: timeout"


def test_a_host_command_that_cannot_run_fails_the_firing(
    bootstrap: Bootstrap, script_shell: ScriptShell, root: RootShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, ECOFLOW)
        add_rule(
            client,
            conditions=[],
            actions=[
                {"kind": "host_command", "command": "echo {perf.input}"},
                {"kind": "host_command", "command": "echo " + "{output} " * 300},
                {"kind": "host_command", "command": "echo {output}"},
                {"kind": "host_command", "command": "uptime"},
            ],
        )
        script_shell.by_slug[ECOFLOW] = (0, "OK - " + "x" * COMMAND_LIMIT + " | battery=99%\n")
        root.raises = OSError(7, "Argument list too long")
        run(client, ECOFLOW)
        settle(client)
        [firing] = firings(client)
        missing, too_long, long_value, e2big = firing["results"]
        assert firing["status"] == "failed"
        assert missing == {
            "kind": "host_command",
            "status": "failed",
            "detail": "the run has no performance value 'input'",
            "action_id": None,
        }
        assert too_long["status"] == "failed"
        assert too_long["detail"] == (
            "with the references to the values the command is longer than 4000 characters"
        )
        # a value longer than the command's limit is no matter: it is in the environment
        assert long_value["status"] == "failed"  # the fake root shell refuses every command
        assert len(root.calls[0]["env"]["ASM_OUTPUT"]) > COMMAND_LIMIT
        assert e2big["status"] == "failed"  # the next action still ran
        assert (
            e2big["detail"]
            == "failed: the command could not start: [Errno 7] Argument list too long"
        )
        assert [c["command"] for c in root.calls] == ['echo "${ASM_OUTPUT}"', "uptime"]


def test_a_host_command_is_refused_when_its_policy_is_off(
    bootstrap: Bootstrap, script_shell: ScriptShell, root: RootShell
) -> None:
    with TestClient(make_app(bootstrap, approvals={"shell_changes": "off"})) as client:
        make_check(client, ECOFLOW)
        add_rule(client, conditions=[], actions=[{"kind": "host_command", "command": "uptime"}])
        run(client, ECOFLOW)
        settle(client)
        [result] = firings(client)[0]["results"]
        assert (result["status"], result["detail"]) == (
            "failed",
            "rejected: policy for this action is off",
        )
        assert action_row(client, result["action_id"])["status"] == "rejected"
        assert root.calls == []


def mcp_settings(url: str, policy: str, *, dry_run: bool = False) -> Settings:
    server = {
        "name": "qbit",
        "url": url,
        "transport": "streamable_http",
        "timeout": "5s",
        "tool_filter": ["get_temperature", "set_heating"],
        "default_policy": policy,
    }
    return Settings.model_validate(
        {
            "llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake"},
            "mcp": {"servers": [server], "dry_run": dry_run},
        }
    )


@pytest.fixture
async def fake_mcp() -> AsyncIterator[FakeMcp]:
    server = FakeMcp("streamable_http")
    await server.start()
    yield server
    await server.stop()


async def started(bootstrap: Bootstrap, settings: Settings) -> AppContext:
    app = AppContext(
        bootstrap,
        llm_transport=httpx.MockTransport(lambda r: httpx.Response(500)),
        seed_settings=settings,
    )
    await app.start()
    return app


async def add_check(app: AppContext, slug: str) -> None:
    body = JobCreate.model_validate({"slug": slug, "kind": "check", "name": slug, "script": SCRIPT})
    await app.jobs.store.create(body.model_dump(), created_by="user")


async def save_rule(app: AppContext, **fields: Any) -> int:
    rule = RuleCreate.model_validate({"name": "r", "check_slug": ECOFLOW, **fields})
    return await app.rules.store.create(rule.model_dump())


@pytest.mark.parametrize(
    ("policy", "dry_run", "status", "detail", "called"),
    [
        ("auto", False, "ok", "done", True),
        ("approve", False, "ok", "done", True),
        ("suggest", False, "suggested", "the policy is suggest: recorded, not run", False),
        ("auto", True, "dry_run", "dry run: ", False),
    ],
)
async def test_acceptance_3_stalled_torrents_are_removed_through_an_mcp_tool(
    bootstrap: Bootstrap,
    script_shell: ScriptShell,
    fake_mcp: FakeMcp,
    policy: str,
    dry_run: bool,
    status: str,
    detail: str,
    called: bool,
) -> None:
    slug = "torrents:stalled"
    script_shell.by_slug[slug] = (1, "WARN - 2 torrents stalled | stalled=2;0;5\nubuntu.iso\n")
    app = await started(bootstrap, mcp_settings(fake_mcp.url, policy, dry_run=dry_run))
    try:
        await add_check(app, slug)
        rule_id = await save_rule(
            app,
            name="remove stalled",
            check_slug=slug,
            conditions=[{"kind": "perf", "label": "stalled", "op": ">", "value": 0}],
            actions=[
                {
                    "kind": "mcp_call",
                    "server": "qbit",
                    "tool": "set_heating",
                    "arguments": {"room": "{check} {perf.stalled}", "on": False},
                }
            ],
        )
        await app.jobs.run(slug, "schedule")
        await app.rules.wait()
        [firing] = await app.rules.store.firings(rule=rule_id)
        [result] = firing["results"]
        assert result["status"] == status and result["detail"].startswith(detail)
        expected = [("set_heating", {"room": "torrents:stalled 2", "on": False})]
        assert fake_mcp.calls == (expected if called else [])
        row = await app.actions.get(result["action_id"])
        assert row["args"]["arguments"] == {"room": "torrents:stalled 2", "on": False}
        assert row["source"] == f"rule:{rule_id}"
    finally:
        await app.stop()


async def test_an_mcp_call_to_an_unknown_server_fails_the_firing(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    app = await started(bootstrap, mcp_settings("http://127.0.0.1:1/mcp", "auto"))
    try:
        await add_check(app, ECOFLOW)
        action = {"kind": "mcp_call", "server": "nas", "tool": "x", "arguments": {}}
        await save_rule(app, actions=[action])
        await app.jobs.run(ECOFLOW, "manual")
        await app.rules.wait()
        [firing] = await app.rules.store.firings()
        assert firing["results"][0]["detail"] == ("rejected: no enabled MCP server named 'nas'")
    finally:
        await app.stop()


def test_acceptance_4_the_llm_is_paused_on_battery_and_resumed_on_mains(
    bootstrap: Bootstrap, script_shell: ScriptShell, monkeypatch: pytest.MonkeyPatch
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = ctx_of(client)
        make_check(client, ECOFLOW)
        on_battery = [{"kind": "text", "source": "summary", "op": "contains", "text": "on battery"}]
        on_mains = [{"kind": "text", "source": "summary", "op": "contains", "text": "on mains"}]
        add_rule(client, name="on battery", conditions=on_battery, actions=[{"kind": "pause_llm"}])
        add_rule(client, name="on mains", conditions=on_mains, actions=[{"kind": "resume_llm"}])

        def step(output: str) -> str:
            script_shell.by_slug[ECOFLOW] = (0, output)
            run(client, ECOFLOW)
            settle(client)
            return firings(client)[0]["results"][0]["detail"]

        assert step("OK - on battery | battery=90%\n") == "paused"
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "rule: on battery"
        assert step("OK - on battery | battery=80%\n") == "already paused"
        assert step("OK - on mains | battery=81%\n") == "resumed"
        assert ctx.automation.paused is False
        assert step("OK - on mains | battery=82%\n") == "was not paused"

        # a benchmark that paused the app keeps it paused
        def held() -> None:
            raise BenchmarkRunning

        monkeypatch.setattr(ctx.benchmark_lock, "guard_resume", held)
        client.portal.call(ctx.pause_llm, "ui")
        assert step("OK - on mains | battery=83%\n") == str(BenchmarkRunning())
        assert firings(client)[0]["status"] == "failed" and ctx.automation.paused is True

        async def cancelled(by: str) -> list[str]:
            return ["summary:daily"]

        monkeypatch.setattr(ctx, "pause_llm", cancelled)
        assert step("OK - on battery | battery=70%\n") == "already paused; cancelled summary:daily"


def test_a_rules_pause_during_a_benchmark_stays_after_it(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = ctx_of(client)
        make_check(client, ECOFLOW)
        add_rule(client, name="on battery", conditions=[], actions=[{"kind": "pause_llm"}])
        client.portal.call(ctx.benchmark_lock.acquire, 5)
        assert ctx.automation.by == "benchmark"
        run(client, ECOFLOW)
        settle(client)
        detail = firings(client)[0]["results"][0]["detail"]
        assert detail == "already paused; stays paused after the benchmark"
        client.portal.call(ctx.benchmark_lock.release)
        assert ctx.automation.paused is True and ctx.automation.by == "rule: on battery"
        assert client.get("/api/automation").json()["paused"] is True


# ---------------------------------------------------------------- when rules fire


def test_rules_fire_on_every_stored_run_but_not_on_a_test_run(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str], script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = ctx_of(client)
        ctx.telegram = bot = FakeBot({1})
        make_check(client, ECOFLOW)
        made = add_rule(
            client,
            name="every run",
            conditions=[],
            actions=[{"kind": "telegram", "text": "{status}"}],
        )
        add_rule(
            client,
            name="off",
            enabled=False,
            conditions=[],
            actions=[{"kind": "telegram", "text": "disabled"}],
        )

        # the editor's test run fires nothing
        tested = client.post("/api/checks/test", json={"script": SCRIPT})
        assert tested.status_code == 200, tested.text
        settle(client)
        assert firings(client) == [] and bot.sent == []

        # a run the chat starts (trigger "llm") fires
        models.script = [tool("job_run", slug=ECOFLOW), "Done."]
        ask(client, "check the EcoFlow now")
        settle(client)
        [by_chat] = firings(client)
        assert by_chat["rule_id"] == made["id"]
        [chat_run] = client.get(f"/api/jobs/{ECOFLOW}/runs").json()["items"]
        assert chat_run["trigger"] == "llm" and by_chat["run_id"] == chat_run["id"]

        # and so does every run of the schedule or "run now", one firing each
        client.portal.call(ctx.jobs.run, ECOFLOW, "schedule")
        accepted = client.post(f"/api/jobs/{ECOFLOW}/run")
        assert accepted.status_code == 202
        wait_until(lambda: len(firings(client)) == 3)
        settle(client)
        assert {f["rule_id"] for f in firings(client)} == {made["id"]}  # never the disabled one
        assert bot.sent == [("ok", False)] * 3
        assert len({f["run_id"] for f in firings(client)}) == 3
        ctx.telegram = None


async def test_a_firing_is_announced_when_it_starts_and_ends(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    app = await started(bootstrap, mcp_settings("http://127.0.0.1:1/mcp", "auto"))
    try:
        await add_check(app, ECOFLOW)
        rule_id = await save_rule(app, actions=[{"kind": "telegram", "text": "x"}])
        with app.events.subscribe(EVENT) as sub:
            await app.jobs.run(ECOFLOW, "manual")
            await app.rules.wait()
            first, last = await sub.get(), await sub.get()
        assert first.type == last.type == EVENT
        assert (first.data["status"], last.data["status"]) == ("running", "failed")
        assert first.data["rule_id"] == rule_id and first.data["check_slug"] == ECOFLOW
        assert first.data["firing_id"] == last.data["firing_id"]
    finally:
        await app.stop()


def test_a_check_takes_its_rules_with_it(bootstrap: Bootstrap, script_shell: ScriptShell) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, ECOFLOW)
        made = add_rule(client, conditions=[])
        run(client, ECOFLOW)
        settle(client)
        renamed = client.patch(f"/api/jobs/{ECOFLOW}", json={"slug": "power:battery"})
        assert renamed.status_code == 200, renamed.text
        assert client.get(f"/api/rules/{made['id']}").json()["check_slug"] == "power:battery"
        assert firings(client)[0]["check_slug"] == "power:battery"
        run(client, "power:battery")
        settle(client)
        assert len(firings(client, check="power:battery")) == 2

        assert client.delete("/api/jobs/power:battery").status_code == 204
        assert client.get("/api/rules").json()["rules"] == []
        assert firings(client) == []


def test_deleting_a_rule_deletes_its_firings(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = ctx_of(client)
        make_check(client, ECOFLOW)
        gone = add_rule(client, conditions=[])
        kept = add_rule(client, name="kept", conditions=[])
        run(client, ECOFLOW)
        settle(client)
        assert len(firings(client)) == 2
        assert client.delete(f"/api/rules/{gone['id']}").status_code == 204
        rows = client.portal.call(ctx.db.fetchall, "SELECT rule_id FROM rule_firings")
        assert [r["rule_id"] for r in rows] == [kept["id"]]


# ---------------------------------------------------------------- which runs fire

SETTINGS = {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake"}}


async def finished_run(app: AppContext, slug: str) -> dict[str, Any]:
    """The newest run of `slug`, once it is stored."""
    async with asyncio.timeout(8):
        while True:
            [newest] = await app.jobs.store.runs(slug, limit=1)
            if newest["finished"] is not None:
                return newest
            await asyncio.sleep(0.01)


async def test_a_stopped_run_fires_no_rules_and_a_timed_out_run_does(
    bootstrap: Bootstrap, script_shell: ScriptShell, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The owner stops the chat turn that runs the check: whoever waited for the run went
    away and the run is cancelled. A check that ran out of time is an error run, and fires."""
    from ai_server_monitor.agent.shell import ScriptRun

    app = await started(bootstrap, Settings.model_validate(SETTINGS))
    try:
        app.telegram = bot = FakeBot({1})
        await add_check(app, ECOFLOW)
        await save_rule(
            app,
            conditions=[{"kind": "status", "statuses": ["error"]}],
            actions=[{"kind": "telegram", "text": "{status}"}],
        )
        script_shell.delay = 30
        waiter = asyncio.create_task(app.jobs.run(ECOFLOW, "llm"))
        async with asyncio.timeout(8):
            while not script_shell.calls:
                await asyncio.sleep(0.01)
        waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiter
        stopped = await finished_run(app, ECOFLOW)
        assert (stopped["status"], stopped["error"]) == (
            "error",
            "cancelled (the requester went away)",
        )
        await app.rules.wait()
        assert await app.rules.store.firings() == [] and bot.sent == []

        async def timed_out(script: str, env: dict[str, str], timeout_s: float) -> ScriptRun:
            return ScriptRun(None, "", 0, True, timeout_s)

        monkeypatch.setattr(script_shell, "run_script", timed_out)
        ran = await app.jobs.run(ECOFLOW, "llm")
        assert ran["status"] == "error" and ran["error"].startswith("timed out after")
        await app.rules.wait()
        [firing] = await app.rules.store.firings()
        assert firing["run_id"] == ran["id"] and firing["status"] == "ok"
        assert bot.sent == [("error", False)]
    finally:
        await app.stop()


async def test_a_run_that_could_not_be_stored_fires_no_rules(
    bootstrap: Bootstrap, script_shell: ScriptShell, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = await started(bootstrap, Settings.model_validate(SETTINGS))
    try:
        app.telegram = bot = FakeBot({1})
        await add_check(app, ECOFLOW)
        await save_rule(app, conditions=[], actions=[{"kind": "telegram", "text": "{status}"}])

        async def broken(run_id: int, **fields: Any) -> None:
            raise OSError("disk full")

        monkeypatch.setattr(app.jobs.store, "finish_run", broken)
        with app.events.subscribe("job.finished") as sub:
            await app.jobs.run(ECOFLOW, "manual")
            assert (await sub.get()).data["status"] == "ok"  # still announced
        await app.rules.wait()
        assert await app.rules.store.firings() == [] and bot.sent == []
    finally:
        await app.stop()


async def test_a_rule_whose_conditions_cannot_be_tested_fails_alone(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    app = await started(bootstrap, Settings.model_validate(SETTINGS))
    try:
        app.telegram = bot = FakeBot({1})
        await add_check(app, ECOFLOW)
        broken = await save_rule(
            app, name="broken", actions=[{"kind": "telegram", "text": "never"}]
        )
        # a stored rule the code cannot read: its perf condition has no label
        await app.db.write(
            "UPDATE rules SET conditions = ? WHERE id = ?", ('[{"kind": "perf"}]', broken)
        )
        fine = await save_rule(
            app, name="fine", conditions=[], actions=[{"kind": "telegram", "text": "{status}"}]
        )
        ran = await app.jobs.run(ECOFLOW, "manual")
        await app.rules.wait()
        by_rule = {f["rule_id"]: f for f in await app.rules.store.firings()}
        assert by_rule[fine]["status"] == "ok" and bot.sent == [("ok", False)]
        assert (by_rule[broken]["status"], by_rule[broken]["run_id"]) == ("failed", ran["id"])
        assert by_rule[broken]["results"] == [
            {
                "kind": "telegram",
                "status": "failed",
                "detail": "its conditions could not be tested: KeyError: 'label'",
                "action_id": None,
            }
        ]
    finally:
        await app.stop()


async def test_a_rule_switched_off_or_deleted_while_firing_runs_no_more_actions(
    bootstrap: Bootstrap, script_shell: ScriptShell, root: RootShell
) -> None:
    app = await started(bootstrap, Settings.model_validate(SETTINGS))
    try:
        app.telegram = bot = FakeBot({1})
        await add_check(app, ECOFLOW)
        actions = [
            {"kind": "host_command", "command": "sleep 1"},
            {"kind": "telegram", "text": "after the command"},
        ]
        rule_id = await save_rule(app, conditions=[], actions=actions)

        async def while_the_command_runs(change: Callable[[], Any]) -> None:
            root.block = asyncio.Event()
            count = len(root.calls)
            await app.jobs.run(ECOFLOW, "manual")
            async with asyncio.timeout(8):
                while len(root.calls) == count:
                    await asyncio.sleep(0.01)
            await change()
            root.block.set()
            await app.rules.wait()

        await while_the_command_runs(lambda: app.rules.store.update(rule_id, {"enabled": False}))
        [firing] = await app.rules.store.firings()
        assert firing["status"] == "ok" and bot.sent == []
        assert [(r["status"], r["detail"]) for r in firing["results"]] == [
            ("ok", "exit code 0"),
            ("skipped", "skipped: the rule was switched off"),
        ]

        await app.rules.store.update(rule_id, {"enabled": True})
        await while_the_command_runs(lambda: app.rules.store.delete(rule_id))
        assert await app.rules.store.firings() == [] and bot.sent == []
        assert len(root.calls) == 2
    finally:
        await app.stop()


async def test_a_rule_deleted_before_its_firing_is_stored_does_not_fire(
    bootstrap: Bootstrap, script_shell: ScriptShell, caplog: pytest.LogCaptureFixture
) -> None:
    app = await started(bootstrap, Settings.model_validate(SETTINGS))
    try:
        app.telegram = bot = FakeBot({1})
        await add_check(app, ECOFLOW)
        await save_rule(
            app, name="fires", conditions=[], actions=[{"kind": "telegram", "text": "{status}"}]
        )
        broken = await save_rule(
            app, name="broken", actions=[{"kind": "telegram", "text": "never"}]
        )
        await app.db.write(  # its conditions cannot be tested: it would store a failed firing
            "UPDATE rules SET conditions = ? WHERE id = ?", ('[{"kind": "perf"}]', broken)
        )
        read = app.rules.store.enabled_for

        async def read_then_deleted(check: str) -> list[dict[str, Any]]:
            rules = await read(check)
            for rule in rules:  # deleted between reading the rules and storing their firings
                await app.rules.store.delete(rule["id"])
            return rules

        app.rules.store.enabled_for = read_then_deleted  # type: ignore[method-assign]
        with caplog.at_level(logging.INFO, logger="ai_server_monitor.rules.engine"):
            await app.jobs.run(ECOFLOW, "manual")
            await app.rules.wait()
        assert await app.rules.store.firings() == [] and bot.sent == []
        messages = sorted(r.getMessage() for r in caplog.records if "was deleted" in r.getMessage())
        assert messages == [
            "rule 'broken' was deleted: it does not fire",
            "rule 'fires' was deleted: it does not fire",
        ]
        # logged plainly: no "failed on run" with the database's error and its trace
        errors = [r for r in caplog.records if r.levelno >= logging.ERROR]
        assert [r.getMessage() for r in errors] == [
            "rule 'broken': its conditions could not be tested"
        ]
    finally:
        await app.stop()


async def test_a_firing_refused_for_another_reason_than_its_rule_gone_raises(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    """Only a deleted rule makes a refused firing None: with the rule still there the
    database's error (here a check with no slug) is raised, never taken for a deleted rule."""
    app = await started(bootstrap, Settings.model_validate(SETTINGS))
    try:
        await add_check(app, ECOFLOW)
        rule_id = await save_rule(app, name="kept", actions=[{"kind": "telegram", "text": "x"}])
        with pytest.raises(sqlite3.IntegrityError, match="NOT NULL"):
            await app.rules.store.start_firing(rule_id, 1, None, [])  # type: ignore[arg-type]
        assert await app.rules.store.enabled(rule_id) is True
        assert await app.rules.store.firings() == []
    finally:
        await app.stop()


# ---------------------------------------------------------------- stopping


async def test_stopping_interrupts_a_firing_and_leaves_no_task(
    bootstrap: Bootstrap, script_shell: ScriptShell, root: RootShell
) -> None:
    settings = Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake"}}
    )
    app = await started(bootstrap, settings)
    try:
        await add_check(app, ECOFLOW)
        await save_rule(
            app,
            actions=[
                {"kind": "host_command", "command": "sleep 600"},
                {"kind": "telegram", "text": "never"},
            ],
        )
        root.block = asyncio.Event()  # never set: the command runs until the stop
        await app.jobs.run(ECOFLOW, "manual")
        async with asyncio.timeout(8):
            while not root.calls:
                await asyncio.sleep(0.01)
    finally:
        await app.stop()
    assert not app.rules._tasks
    assert not [t for t in asyncio.all_tasks() if t.get_name().startswith("rules:")]

    app.rules.fire(ECOFLOW, 1)  # closed: nothing more starts
    assert not app.rules._tasks

    again = await started(bootstrap, settings)
    try:
        [firing] = await again.rules.store.firings()
        assert firing["status"] == "failed" and firing["finished"] is not None
        assert [(r["status"], r["detail"]) for r in firing["results"]] == [
            ("interrupted", INTERRUPTED),
            ("interrupted", INTERRUPTED),
        ]
    finally:
        await again.stop()


async def test_a_firing_left_unfinished_is_marked_interrupted_at_start(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    settings = Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake"}}
    )
    app = await started(bootstrap, settings)
    try:
        await add_check(app, ECOFLOW)
        rule_id = await save_rule(app, actions=[{"kind": "pause_llm"}, {"kind": "resume_llm"}])
        run_ = await app.jobs.run(ECOFLOW, "manual")
        await app.rules.wait()
        done = {"kind": "pause_llm", "status": "ok", "detail": "paused", "action_id": None}
        pending = {"kind": "resume_llm", "status": "pending", "detail": "", "action_id": None}
        # as a crash leaves it: started, never finished
        await app.rules.store.start_firing(rule_id, run_["id"], ECOFLOW, [done, pending])
    finally:
        await app.stop()

    again = await started(bootstrap, settings)
    try:
        newest = (await again.rules.store.firings())[0]
        assert newest["status"] == "failed"
        assert [r["status"] for r in newest["results"]] == ["ok", "interrupted"]
        assert newest["results"][1]["detail"] == INTERRUPTED
    finally:
        await again.stop()


# ---------------------------------------------------------------- the chat drafts rules


def test_the_chat_drafts_a_rule_and_saves_nothing(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str], script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = ctx_of(client)
        make_check(client, ECOFLOW)
        script_shell.by_slug[ECOFLOW] = LOW
        run(client, ECOFLOW)
        draft = {
            "name": "low battery",
            "check_slug": ECOFLOW,
            "conditions": LOW_BATTERY,
            "actions": [{"kind": "telegram", "text": "EcoFlow at {perf.battery}%"}],
        }
        models.script = [tool("rule_draft", **draft), "Here is a draft."]
        events = ask(client, "tell me when the EcoFlow runs low")
        [result] = [e for e in events if e["type"] == "tool_result"]
        assert result["ok"] is True
        session = client.get(f"/api/chat/sessions/{events[0]['session_id']}").json()
        [told] = [m["content"] for m in session["messages"] if m["role"] == "tool"]
        answer = json.loads(told)
        assert answer["saved"] is False and "NOT saved" in answer["note"]
        assert answer["draft"]["conditions"] == LOW_BATTERY and answer["draft"]["enabled"] is True
        assert answer["test"]["matches"] is True
        assert answer["test"]["actions"][0]["text"] == "EcoFlow at 45%"
        assert client.get("/api/rules").json()["rules"] == []
        entries = client.portal.call(audit.recent, ctx.db, 50, "rules")
        assert [(e["tool"], e["check"]) for e in entries] == [("rule_draft", ECOFLOW)]

        models.script = [tool("rule_draft", **{**draft, "actions": []}), "Sorry."]
        [bad] = [e for e in ask(client, "again") if e["type"] == "tool_result"]
        assert bad["ok"] is False and "actions" in bad["preview"]

        models.script = [tool("rule_draft", **{**draft, "check_slug": "nope"}), "Sorry."]
        [unknown] = [e for e in ask(client, "again") if e["type"] == "tool_result"]
        assert unknown["ok"] is False and "no check 'nope'" in unknown["preview"]


# ---------------------------------------------------------------- a real process


@linux_only
def test_a_run_with_a_big_output_reaches_the_command_whole_on_stdin(
    bootstrap: Bootstrap, script_shell: ScriptShell, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The run goes to the command's stdin, not its arguments or environment, so an output
    far over what execve takes (E2BIG) still reaches it whole."""
    from ai_server_monitor.agent import change_shell
    from ai_server_monitor.agent.change_shell import ChangeShell, ChangeShellStatus

    async def probe(self: ChangeShell) -> ChangeShellStatus:
        self.status = ChangeShellStatus(True)
        return self.status

    monkeypatch.setattr(ChangeShell, "probe", probe)
    monkeypatch.setattr(change_shell, "nsenter_argv", lambda command: ["/bin/sh", "-c", command])
    lines = "".join(f"line {i:06d} {'x' * 40}\n" for i in range(5000))
    output = "OK - many lines | lines=5000\n" + lines
    assert len(output.encode()) > 200 * 1024
    script_shell.by_slug[ECOFLOW] = (0, output)
    reader = "import json, sys; d = json.load(sys.stdin); print(len(d['output']), d['run'])"
    command = (
        f"{shlex.quote(sys.executable)} -c {shlex.quote(reader)}; "
        'echo "$ASM_RULE|$ASM_CHECK|$ASM_RUN|$ASM_STATUS|$ASM_SUMMARY"'
    )
    with TestClient(make_app(bootstrap, approvals={"shell_changes": "auto"})) as client:
        make_check(client, ECOFLOW)
        add_rule(
            client,
            name="big",
            conditions=[],
            actions=[{"kind": "host_command", "command": command}],
        )
        ran = run(client, ECOFLOW)
        settle(client)
        assert len(ran["output"]) == len(output)
        [result] = firings(client)[0]["results"]
        assert (result["status"], result["detail"]) == ("ok", "exit code 0")
        row = action_row(client, result["action_id"])
        assert row["result"]["output"] == (
            f"{len(output)} {ran['id']}\nbig|{ECOFLOW}|{ran['id']}|ok|OK - many lines\n"
        )
        assert row["result"]["stdin_bytes"] > 200 * 1024


def test_the_host_command_docs_say_where_a_value_becomes_code() -> None:
    """A placeholder's value never becomes code to the shell that reads the command, but a
    command that hands it on to another shell, or reads it in arithmetic, runs it there: the
    docs say so instead of "a value is never shell code"."""
    import ai_server_monitor.rules.engine as engine
    from ai_server_monitor.rules.schemas import HostCommandAction
    from ai_server_monitor.rules.tools import _ACTION

    readme = (Path(__file__).resolve().parents[2] / "README.md").read_text(encoding="utf-8")
    tool_text = str(_ACTION["description"])
    for text in (engine.host_command.__doc__, HostCommandAction.__doc__, readme, tool_text):
        assert text is not None
        flat = " ".join(text.split())
        assert "never shell code" not in flat
        assert "bash -c" in flat and "eval" in flat and "$(( ))" in flat
