"""Check scripts: what a script declares, whether it may be saved, and one run of it.

A script is any text that starts with a shebang line. Comment lines (leader `#`, `//` or `--`,
then a space) declare what the owner can set:

    # param WARN_PCT=80 Percent used at which the check warns
    # secret GITHUB_TOKEN Token for the GitHub API

A parameter is an environment variable with the owner's value (or the default); a secret is
one with the value from Settings -> Scripts. Names are upper case (`[A-Z][A-Z0-9_]*`), do not
start with `ASM_` and are not one of the shell's own variables.
"""

from __future__ import annotations

import dataclasses
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from ..agent.shell import HostShell, ScriptRun, shebang_argv
from ..config import script_variable_problem
from .nagios import ScriptResult, parse
from .script_mcp import McpAccess

__all__ = [
    "Param",
    "ScriptRun",
    "SecretDecl",
    "build_environment",
    "declarations",
    "missing_secrets",
    "run_check",
    "shebang_argv",
    "validate",
]

_DECLARATION = re.compile(r"^[ \t]*(?:#|//|--)[ \t]+(param|secret)[ \t]+(\S+)[ \t]*(.*?)[ \t]*$")


@dataclass(frozen=True)
class Param:
    name: str
    default: str
    description: str


@dataclass(frozen=True)
class SecretDecl:
    name: str
    description: str


def declarations(script: str) -> tuple[list[Param], list[SecretDecl]]:
    """The parameters and secrets a script declares, in the order of the lines. ValueError
    (with the line number) for a bad or repeated name."""
    params: list[Param] = []
    secrets: list[SecretDecl] = []
    seen: dict[str, int] = {}
    for number, line in enumerate(script.splitlines(), 1):
        match = _DECLARATION.match(line)
        if match is None:
            continue
        kind, token, rest = match.groups()
        if kind == "param":
            if "=" not in token:
                raise ValueError(
                    f"line {number}: write a parameter as `# param NAME=default description`"
                )
            name, _, default = token.partition("=")
        else:
            name, default = token, ""
        if problem := script_variable_problem(name):
            raise ValueError(f"line {number}: {problem}")
        if name in seen:
            raise ValueError(f"line {number}: {name} is already declared on line {seen[name]}")
        seen[name] = number
        if kind == "param":
            params.append(Param(name, default, rest))
        else:
            secrets.append(SecretDecl(name, rest))
    return params, secrets


def validate(script: str) -> None:
    """Raises ValueError, with a message the owner can act on, if the script may not be saved."""
    shebang_argv(script, "-")
    declarations(script)


def missing_secrets(script: str, secrets: Mapping[str, str]) -> list[str]:
    """The secrets the script declares that Settings does not have (or has empty)."""
    return [d.name for d in declarations(script)[1] if not secrets.get(d.name)]


def build_environment(
    script: str,
    *,
    values: Mapping[str, str],
    secrets: Mapping[str, str],
    since: float | None,
    slug: str | None,
    mcp: McpAccess | None,
) -> dict[str, str]:
    """What the script adds to the shell's usual environment: its declared parameters (the
    owner's value, else the default), only the declared secrets that are set, and the monitor's
    own `ASM_*` variables. A declared secret that is not set stays unset."""
    params, wanted = declarations(script)
    env = {p.name: str(values.get(p.name, p.default)) for p in params}
    env.update({d.name: secrets[d.name] for d in wanted if secrets.get(d.name)})
    env["ASM_CHECK"] = slug or ""
    env["ASM_SINCE"] = "" if since is None else str(int(since))
    if mcp is not None:
        env.update(mcp.environment())
    return env


async def run_check(
    shell: HostShell,
    script: str,
    *,
    values: Mapping[str, str],
    secrets: Mapping[str, str],
    since: float | None,
    slug: str | None,
    timeout_s: float,
    mcp: McpAccess | None,
    scrub: Callable[[str], str] | None = None,
) -> tuple[ScriptRun, ScriptResult]:
    """Run a check script and read its output: a scheduled run, a manual one or the editor's
    Test run (`slug` and `since` empty). Nothing is stored here.

    `scrub` (the app's `Scrubber.text`) is applied to the output before it is read, so no
    secret of Settings appears in the output, the status text, the findings or the metrics;
    this run's MCP token is removed too. A declared secret that Settings lacks is simply not set
    in the environment: `missing_secrets` names them for the API and the editor."""
    try:
        env = build_environment(
            script, values=values, secrets=secrets, since=since, slug=slug, mcp=mcp
        )
    except ValueError as exc:
        run = ScriptRun(None, "", 0, False, 0.0, str(exc))
    else:
        run = await shell.run_script(script, env, timeout_s)

    def clean(text: str) -> str:
        if mcp is not None:
            text = text.replace(mcp.token, "[redacted]")
        return scrub(text) if scrub is not None else text

    run = dataclasses.replace(
        run, output=clean(run.output), failure=clean(run.failure) if run.failure else None
    )
    result = parse(
        run.output,
        run.exit_code,
        timed_out=run.timed_out,
        timeout_s=timeout_s,
        failure=run.failure,
    )
    return run, result
