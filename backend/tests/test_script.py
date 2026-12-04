"""Check scripts: declarations, validation, the environment of a run and one run end to end."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from ai_server_monitor.agent.safety import Scrubber
from ai_server_monitor.agent.shell import HostShell, ScriptRun, shebang_argv
from ai_server_monitor.config import Settings
from ai_server_monitor.jobs.script import (
    Param,
    SecretDecl,
    build_environment,
    declarations,
    missing_secrets,
    run_check,
    validate,
)
from ai_server_monitor.jobs.script_mcp import McpAccess, tokens

linux_only = pytest.mark.skipif(os.name != "posix", reason="runs real interpreters")

SCRIPT = """#!/bin/bash
# param WARN_PCT=80 Percent used at which it warns
// param EXCLUDE= Mount points to skip
-- param LABEL=a-b Free text
# secret API_TOKEN The token of the service
echo "OK - fine | n=1"
"""


def test_shebang_becomes_argv_as_linux_reads_it() -> None:
    assert shebang_argv("#!/bin/bash\nx", "/p") == ["/bin/bash", "/p"]
    assert shebang_argv("#!/usr/bin/env python3\n", "/p") == ["/usr/bin/env", "python3", "/p"]
    assert shebang_argv("#!/usr/bin/awk -f", "/p") == ["/usr/bin/awk", "-f", "/p"]
    assert shebang_argv("#! /bin/sh  \r\nx", "/p") == ["/bin/sh", "/p"]
    # one argument: the whole rest of the line, as the kernel passes it
    assert shebang_argv("#!/usr/bin/env -S python3 -u\n", "/p") == [
        "/usr/bin/env",
        "-S python3 -u",
        "/p",
    ]


@pytest.mark.parametrize(
    "script", ["", "echo hi", "\n#!/bin/bash", " #!/bin/bash", "#!\n", "#!   \n"]
)
def test_a_script_needs_a_shebang_line(script: str) -> None:
    with pytest.raises(ValueError, match="shebang"):
        validate(script)


def test_declarations_in_every_comment_style() -> None:
    params, secrets = declarations(SCRIPT)
    assert params == [
        Param("WARN_PCT", "80", "Percent used at which it warns"),
        Param("EXCLUDE", "", "Mount points to skip"),
        Param("LABEL", "a-b", "Free text"),
    ]
    assert secrets == [SecretDecl("API_TOKEN", "The token of the service")]
    validate(SCRIPT)


def test_only_comment_lines_declare() -> None:
    params, secrets = declarations(
        "#!/bin/bash\necho '# param X=1 not a comment'\nparam Y=2 no leader\n#param Z=3 no space\n"
        "   # param INDENTED=1 indented\n#  secret TOKEN  spaced \n"
    )
    assert [p.name for p in params] == ["INDENTED"]
    assert secrets == [SecretDecl("TOKEN", "spaced")]


@pytest.mark.parametrize(
    ("line", "message"),
    [
        ("# param lower=1 x", "upper case"),
        ("# param 1ST=1 x", "upper case"),
        ("# param BAD-NAME=1 x", "upper case"),
        ("# param NOEQUALS desc", "NAME=default"),
        ("# param =1 x", "upper case"),
        ("# param ASM_X=1 x", "ASM_"),
        ("# secret ASM_TOKEN x", "ASM_"),
        ("# secret path x", "upper case"),
        *[
            (f"# param {name}=1 x", "shell's own")
            for name in (
                "PATH",
                "HOME",
                "LANG",
                "TERM",
                "PAGER",
                "SYSTEMD_PAGER",
                "SYSTEMD_COLORS",
                "DOCKER_HOST",
            )
        ],
        ("# secret DOCKER_HOST x", "shell's own"),
    ],
)
def test_bad_names_are_refused_with_the_line_number(line: str, message: str) -> None:
    with pytest.raises(ValueError, match=message) as info:
        validate(f"#!/bin/bash\n{line}\n")
    assert str(info.value).startswith("line 2:")


def test_duplicate_names_are_refused() -> None:
    with pytest.raises(ValueError, match=r"line 3: A is already declared on line 2"):
        validate("#!/bin/bash\n# param A=1 x\n# param A=2 y\n")
    with pytest.raises(ValueError, match="already declared on line 2"):
        validate("#!/bin/bash\n# param A=1 x\n# secret A y\n")
    with pytest.raises(ValueError, match="already declared"):
        validate("#!/bin/bash\n# secret A x\n# secret A y\n")


def test_environment_has_the_declared_names_and_the_monitors_own() -> None:
    access = McpAccess("http://127.0.0.1:1/api/script-mcp", "tok")
    env = build_environment(
        SCRIPT,
        values={"WARN_PCT": "90", "OTHER": "ignored"},
        secrets={"API_TOKEN": "s3cr3t-value", "NOT_DECLARED": "never"},
        since=1700000000.9,
        slug="disk:usage",
        mcp=access,
    )
    assert env["WARN_PCT"] == "90" and env["EXCLUDE"] == "" and env["LABEL"] == "a-b"
    assert env["API_TOKEN"] == "s3cr3t-value"
    assert "OTHER" not in env and "NOT_DECLARED" not in env
    assert env["ASM_CHECK"] == "disk:usage" and env["ASM_SINCE"] == "1700000000"
    assert env["ASM_MCP_URL"] == access.url and env["ASM_MCP_TOKEN"] == "tok"
    assert env["BASH_FUNC_mcp%%"].startswith("() {")


def test_environment_without_secret_slug_since_or_mcp() -> None:
    env = build_environment(SCRIPT, values={}, secrets={}, since=None, slug=None, mcp=None)
    assert "API_TOKEN" not in env
    assert env["ASM_CHECK"] == "" and env["ASM_SINCE"] == ""
    assert not [k for k in env if "MCP" in k.upper()]
    empty = build_environment(
        SCRIPT, values={}, secrets={"API_TOKEN": ""}, since=0, slug="x", mcp=None
    )
    assert "API_TOKEN" not in empty and empty["ASM_SINCE"] == "0"


def test_missing_secrets_names_what_settings_lacks() -> None:
    script = "#!/bin/bash\n# secret A x\n# secret B y\n"
    assert missing_secrets(script, {"A": "1"}) == ["B"]
    assert missing_secrets(script, {"A": "1", "B": "2"}) == []
    assert missing_secrets(script, {"A": "", "C": "3"}) == ["A", "B"]


class RecordingShell:
    """Stands in for the host shell: what it was given and what it prints."""

    def __init__(self, run: ScriptRun):
        self.run = run
        self.calls: list[tuple[str, dict[str, str], float]] = []

    async def run_script(self, script: str, env: dict[str, str], timeout_s: float) -> ScriptRun:
        self.calls.append((script, env, timeout_s))
        return self.run


async def test_run_check_scrubs_settings_secrets_and_the_runs_token() -> None:
    settings = Settings(
        scripts={"secrets": [{"name": "API_TOKEN", "value": "hunter2-very-secret"}]}
    )
    scrubber = Scrubber(settings)
    printed = (
        "WARN - leaked hunter2-very-secret | 'hunter2-very-secret'=1\n"
        "WARNING: sent TOKEN-OF-THIS-RUN to hunter2-very-secret\n  and bearer abcdefgh12345678\n"
    )
    shell = RecordingShell(ScriptRun(1, printed, len(printed), False, 0.5))
    with tokens.grant(8080) as access:
        printed = printed.replace("TOKEN-OF-THIS-RUN", access.token)
        shell.run = ScriptRun(1, printed, len(printed), False, 0.5)
        run, result = await run_check(
            shell,  # type: ignore[arg-type]
            SCRIPT,
            values={},
            secrets=settings.scripts.secret_map(),
            since=None,
            slug="x",
            timeout_s=30,
            mcp=access,
            scrub=scrubber.text,
        )
    everything = repr((run, result))
    assert "hunter2-very-secret" not in everything and access.token not in everything
    assert "abcdefgh12345678" not in everything
    assert result.status == "warn" and "[redacted]" in result.summary
    assert result.perf[0]["label"] == "[redacted]"
    assert shell.calls[0][1]["API_TOKEN"] == "hunter2-very-secret"
    assert shell.calls[0][2] == 30


async def test_run_check_reports_the_sandbox_failure_and_a_bad_script() -> None:
    shell = RecordingShell(ScriptRun(None, "", 0, False, 0.0, "the host lacks bash"))
    run, result = await run_check(
        shell,  # type: ignore[arg-type]
        SCRIPT,
        values={},
        secrets={},
        since=None,
        slug=None,
        timeout_s=5,
        mcp=None,
    )
    assert result.status == "error" and result.error == "the host lacks bash"
    assert run.failure == "the host lacks bash"
    bad = "#!/bin/bash\n# param lower=1 x\n"
    run, result = await run_check(
        shell,  # type: ignore[arg-type]
        bad,
        values={},
        secrets={},
        since=None,
        slug=None,
        timeout_s=5,
        mcp=None,
    )
    assert result.status == "error" and "upper case" in (result.error or "")
    assert len(shell.calls) == 1  # the bad script never reached the shell


@linux_only
async def test_run_check_end_to_end_with_a_real_shell(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    script = """#!/bin/bash
# param LIMIT=5 The limit
# secret API_TOKEN The token
echo "WARNING - ${LIMIT} things | things=${LIMIT};4;9;0;100"
echo "WARNING: token is ${API_TOKEN:-unset}"
echo "  check=$ASM_CHECK since=[$ASM_SINCE]"
exit 1
"""
    run, result = await run_check(
        shell,
        script,
        values={"LIMIT": "7"},
        secrets={"API_TOKEN": "abcdef-secret"},
        since=1700000000,
        slug="things:count",
        timeout_s=20,
        mcp=None,
        scrub=Scrubber(
            Settings(scripts={"secrets": [{"name": "API_TOKEN", "value": "abcdef-secret"}]})
        ).text,
    )
    assert run.exit_code == 1 and not run.timed_out and run.failure is None
    assert result.status == "warn" and result.summary == "WARNING - 7 things"
    assert result.perf[0]["value"] == 7 and result.perf[0]["warn_value"] == 4
    (finding,) = result.findings
    assert finding["title"] == "token is [redacted]"
    assert finding["evidence"] == ["  check=things:count since=[1700000000]"]
    assert "abcdef-secret" not in run.output
    # the same script with the secret missing: the variable is unset, nothing is invented
    _, unset = await run_check(
        shell,
        script,
        values={},
        secrets={},
        since=None,
        slug=None,
        timeout_s=20,
        mcp=None,
    )
    assert unset.findings[0]["title"] == "token is unset"
    assert missing_secrets(script, {}) == ["API_TOKEN"]


@linux_only
async def test_run_check_with_a_python_script_and_a_timeout(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    _, ok = await run_check(
        shell,
        "#!/usr/bin/env python3\n# param N=4 n\nimport os\nprint('OK | v=' + os.environ['N'])\n",
        values={},
        secrets={},
        since=None,
        slug=None,
        timeout_s=20,
        mcp=None,
    )
    assert ok.status == "ok" and ok.perf[0]["value"] == 4
    run, slow = await run_check(
        shell,
        "#!/bin/bash\necho start\nsleep 30\n",
        values={},
        secrets={},
        since=None,
        slug=None,
        timeout_s=0.5,
        mcp=None,
    )
    assert run.timed_out and slow.status == "error" and slow.error == "timed out after 0.5s"
    assert slow.summary == "start"
