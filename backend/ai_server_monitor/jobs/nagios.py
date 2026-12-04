"""The output of a check script, read as a Nagios plugin's output.

https://nagios-plugins.org/doc/guidelines.html#AEN200 : line 1 is the status text, optionally
followed by `|` and performance data; the lines after it are the long text, and from a `|` on
a long-text line to the end every line is performance data.

Why this is code and not a package (researched 2026-12): `nagiosplugin` (GPL-free, maintained)
is a framework for *writing* plugins and cannot read their output; `pynag` has a
`PluginOutput` parser but its last release is from 2015, it is GPL-2 and it pulls in the whole
Nagios-configuration library; no other maintained Python package parses plugin output. The
format is small, so a parser of about a hundred lines with the project's own rules (tagged
finding lines, `U` values, quoted labels, bad tokens skipped) is the cleaner choice.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

Status = Literal["ok", "warn", "crit", "error"]

EXIT_STATUS: dict[int, Status] = {0: "ok", 1: "warn", 2: "crit"}
TAGS: dict[str, str] = {"CRITICAL:": "crit", "WARNING:": "warn", "INFO:": "info"}
UNITS = ("s", "ms", "us", "%", "B", "KB", "MB", "GB", "TB", "c")

NO_DATA = "no data: the script printed only its status line"
NO_OUTPUT = "no output"

_NUMBER = r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?"
_NUMBER_RE = re.compile(rf"^{_NUMBER}$")
_VALUE_RE = re.compile(rf"^({_NUMBER})({'|'.join(re.escape(u) for u in UNITS)})?$")


@dataclass(frozen=True)
class ScriptResult:
    status: Status
    summary: str
    """The status text: line 1 without its performance data, trimmed."""
    findings: list[dict[str, Any]] = field(default_factory=list)
    """{severity, title, detail, evidence, verified} as the job runs store them."""
    perf: list[dict[str, Any]] = field(default_factory=list)
    """{label, value, uom, warn, crit, warn_value, crit_value, min, max}: warn and crit as the
    raw range strings (None when empty), `*_value` the number when the range is a plain
    number, value / min / max numbers or None (`U`, empty or not a number)."""
    error: str | None = None


def number(text: str) -> int | float | None:
    """`text` as a number if it is one (an integer stays an integer), else None."""
    text = text.strip()
    if not _NUMBER_RE.match(text):
        return None
    try:
        return int(text)
    except ValueError:
        return float(text)


def _split_tokens(text: str) -> list[str]:
    """Space-separated tokens; a single-quoted label may hold spaces, `=` and doubled quotes
    (an unclosed quote ends at the next space, so it spoils only its own token)."""
    tokens: list[str] = []
    i, n = 0, len(text)
    while i < n:
        if text[i].isspace():
            i += 1
            continue
        start = i
        if text[i] == "'":
            j = i + 1
            while j < n:
                if text[j] == "'":
                    if j + 1 < n and text[j + 1] == "'":
                        j += 2
                        continue
                    i = j + 1
                    break
                j += 1
        while i < n and not text[i].isspace():
            i += 1
        tokens.append(text[start:i])
    return tokens


def _label_and_rest(token: str) -> tuple[str, str] | None:
    if token.startswith("'"):
        i, n, label = 1, len(token), []
        while i < n:
            if token[i] == "'":
                if i + 1 < n and token[i + 1] == "'":
                    label.append("'")
                    i += 2
                    continue
                break
            label.append(token[i])
            i += 1
        else:
            return None  # no closing quote
        if i + 1 >= n or token[i + 1] != "=":
            return None
        return "".join(label), token[i + 2 :]
    label, sep, rest = token.partition("=")
    return (label, rest) if sep and label else None


def parse_perf(text: str) -> list[dict[str, Any]]:
    """The metrics of a performance-data string. A token that is not `label=value...` is
    skipped: bad performance data never fails a run."""
    metrics: list[dict[str, Any]] = []
    for token in _split_tokens(text):
        split = _label_and_rest(token)
        if split is None:
            continue
        label, rest = split
        fields = rest.split(";")
        raw = fields[0]
        if raw == "U":
            value: int | float | None = None
            uom = ""
        else:
            match = _VALUE_RE.match(raw)
            if match is None:
                continue
            value, uom = number(match.group(1)), match.group(2) or ""
        fields += [""] * (5 - len(fields))
        warn, crit = fields[1] or None, fields[2] or None
        metrics.append(
            {
                "label": label,
                "value": value,
                "uom": uom,
                "warn": warn,
                "crit": crit,
                "warn_value": number(warn) if warn else None,
                "crit_value": number(crit) if crit else None,
                "min": number(fields[3]),
                "max": number(fields[4]),
            }
        )
    return metrics


def _findings(lines: list[str]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for line in lines:
        tag = next((t for t in TAGS if line.startswith(t)), None)
        if tag is not None:
            out.append(
                {
                    "severity": TAGS[tag],
                    "title": line[len(tag) :].strip(),
                    "detail": "",
                    "evidence": [],
                    "verified": True,
                }
            )
        elif out and line.strip():
            out[-1]["evidence"].append(line)
    return out


def _seconds(value: float | None) -> str:
    if value is None:
        return "?"
    return str(int(value)) if float(value).is_integer() else f"{value:.1f}"


def parse(
    output: str,
    exit_code: int | None,
    *,
    timed_out: bool = False,
    timeout_s: float | None = None,
    failure: str | None = None,
) -> ScriptResult:
    """What a finished script run says. `failure`: the sandbox's own error (no bash, output
    over the limit): the run is an error with that text, whatever was printed."""
    lines = output.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    while lines and not lines[-1].strip():
        lines.pop()
    first = lines[0] if lines else ""
    status_text, bar, perf_text = first.partition("|")
    summary = status_text.strip()
    long_text = lines[1:]
    perf = perf_text if bar else ""
    for index, line in enumerate(long_text):
        before, bar, after = line.partition("|")
        if bar:
            long_text, perf = (
                [*long_text[:index], before],
                "\n".join([perf, after, *long_text[index + 1 :]]),
            )
            break
    metrics = parse_perf(perf)
    text_lines = [line for line in long_text if line.strip()]
    findings = _findings(long_text)
    code = exit_code if exit_code in EXIT_STATUS else None

    def done(status: Status, error: str | None = None) -> ScriptResult:
        return ScriptResult(status, summary, findings, metrics, error)

    if failure:
        return done("error", failure)
    if timed_out:
        return done("error", f"timed out after {_seconds(timeout_s)}s")
    if exit_code is None:
        return done("error", "stopped")
    if code is None:
        label = "UNKNOWN" if exit_code == 3 else f"exit code {exit_code}"
        return done("error", f"{label}: {summary}" if summary else label)
    if not lines:
        return done("error", NO_OUTPUT)
    status = EXIT_STATUS[code]
    if not metrics and not text_lines:
        return done("error", NO_DATA)
    if not findings and status in ("warn", "crit") and summary:
        findings = [
            {
                "severity": status,
                "title": summary,
                "detail": "",
                "evidence": text_lines,
                "verified": True,
            }
        ]
    return done(status)
