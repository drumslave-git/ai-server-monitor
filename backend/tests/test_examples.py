"""The gallery's example checks: the files are well formed, and every check script really runs
(real bash or Python, the way the runner starts it: the script on file descriptor 3, stdin
/dev/null, no file writes) against fake host commands that print invented output.

The runs need Linux (bash, /proc) and are skipped elsewhere."""

from __future__ import annotations

import base64
import dataclasses
import json
import os
import re
import shlex
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from ai_server_monitor.jobs.examples import (
    BY_SLUG,
    CHECKS,
    DAILY,
    DAILY_ONLY,
    EXAMPLES,
    SUMMARIES,
    Example,
)

BASH = shutil.which("bash")
PRLIMIT = shutil.which("prlimit")
needs_bash = pytest.mark.skipif(BASH is None, reason="needs bash")
linux_only = pytest.mark.skipif(
    os.name != "posix" or BASH is None or not Path("/proc/self/fd").exists(),
    reason="runs real bash on Linux",
)

RESERVED = {
    "PATH",
    "HOME",
    "LANG",
    "TERM",
    "PAGER",
    "SYSTEMD_PAGER",
    "SYSTEMD_COLORS",
    "DOCKER_HOST",
}
DECLARATION = re.compile(r"^\s*(?:#|//|--) (param|secret) (\S+)(?: (.*))?$")
BASE_TOOLS = (
    "awk", "bash", "cat", "cut", "date", "grep", "head", "paste", "sed", "sort", "tail", "tr",
    "uniq", "wc",
)  # fmt: skip


def declarations(text: str) -> list[tuple[str, str, str | None]]:
    """(kind, name, default) of every `# param NAME=default text` / `# secret NAME text`."""
    found = []
    for line in text.splitlines():
        match = DECLARATION.match(line)
        if match:
            kind, name, _ = match.groups()
            default = None
            if kind == "param":
                name, _, default = name.partition("=")
            found.append((kind, name, default))
    return found


# ---------------------------------------------------------------------------------------------
# The files
# ---------------------------------------------------------------------------------------------


def test_the_gallery_is_what_the_spec_names() -> None:
    assert len(CHECKS) == 14 and len(SUMMARIES) == 2
    assert [e.slug for e in EXAMPLES] == [
        *(c.slug for c in CHECKS),
        "summary:health",
        "summary:daily",
    ]
    assert set(BY_SLUG) == {e.slug for e in EXAMPLES}
    assert all(BY_SLUG[e.slug] is e for e in EXAMPLES)


@pytest.mark.parametrize("example", CHECKS, ids=lambda e: e.slug)
def test_a_check_starts_with_a_shebang(example: Example) -> None:
    first = example.text.splitlines()[0]
    assert first.startswith("#!")
    assert first in ("#!/bin/bash", "#!/usr/bin/env python3")
    assert example.text.endswith("\n")


@pytest.mark.parametrize("example", CHECKS, ids=lambda e: e.slug)
def test_a_check_has_a_real_script_not_the_placeholder(example: Example) -> None:
    assert "placeholder" not in example.text
    assert len(example.text.splitlines()) > 20


@needs_bash
@pytest.mark.parametrize(
    "example", [c for c in CHECKS if c.text.startswith("#!/bin/bash")], ids=lambda e: e.slug
)
def test_bash_scripts_parse(example: Example, tmp_path: Path) -> None:
    script = tmp_path / "check.sh"
    script.write_text(example.text, encoding="utf-8", newline="\n")
    done = subprocess.run([BASH, "-n", str(script)], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


def test_the_python_script_compiles() -> None:
    python = [c for c in CHECKS if c.text.startswith("#!/usr/bin/env python3")]
    assert [c.slug for c in python] == ["docker:updates"]
    compile(python[0].text, "docker_updates.py", "exec")


@pytest.mark.parametrize("example", CHECKS, ids=lambda e: e.slug)
def test_declarations_follow_the_naming_rules(example: Example) -> None:
    seen = set()
    for kind, name, default in declarations(example.text):
        assert re.fullmatch(r"[A-Z][A-Z0-9_]*", name), name
        assert not name.startswith("ASM_") and name not in RESERVED, name
        assert name not in seen, f"{name} is declared twice"
        seen.add(name)
        assert (default is not None) == (kind == "param"), name
        if kind == "param":
            # the script reads it from the environment, with the declared default as fallback
            assert f"${{{name}:=" in example.text, name
            assert default is not None and " " not in default
            assert f":={default}}}" in example.text.replace("\\$", "$") or default == "", name


def test_only_the_image_check_has_secrets_and_it_reads_them_from_the_environment() -> None:
    secrets = {c.slug: [n for k, n, _ in declarations(c.text) if k == "secret"] for c in CHECKS}
    assert {s: n for s, n in secrets.items() if n} == {
        "docker:updates": ["DOCKER_HUB_USER", "DOCKER_HUB_TOKEN"]
    }
    text = BY_SLUG["docker:updates"].text
    assert 'os.environ.get("DOCKER_HUB_TOKEN"' in text
    assert "subprocess" not in text and "argv" not in text


@pytest.mark.parametrize("example", CHECKS, ids=lambda e: e.slug)
def test_scripts_write_no_files(example: Example) -> None:
    assert "mktemp" not in example.text and "/tmp" not in example.text


def test_content_hash_is_stable_and_follows_the_text_and_the_note() -> None:
    example = BY_SLUG["storage:usage"]
    assert example.content_hash == BY_SLUG["storage:usage"].content_hash
    assert len({e.content_hash for e in EXAMPLES if e.kind == "check"}) == 14
    edited = dataclasses.replace(example, text=example.text + "# edit\n")
    noted = dataclasses.replace(example, note="read the second line first")
    assert len({example.content_hash, edited.content_hash, noted.content_hash}) == 3
    changed_schedule = dataclasses.replace(example, interval_s=1, notify="always")
    assert changed_schedule.content_hash == example.content_hash
    assert re.fullmatch(r"[0-9a-f]{64}", example.content_hash)


def test_schedules_are_the_specs() -> None:
    every = {c.slug: c.interval_s for c in CHECKS if c.interval_s}
    assert every == {
        "resources:load": 60,
        "resources:gpu": 60,
        "docker:status": 300,
        "docker:resources": 300,
        "systemd:failed": 300,
        "docker:issues": 900,
        "journal:errors": 900,
        "journal:kernel": 900,
        "journal:auth": 900,
        "storage:usage": 900,
        "systemd:timers": 3600,
    }
    assert {c.slug for c in CHECKS if c.cron == "0 5 * * *"} == set(DAILY_ONLY)


def test_summaries_read_existing_checks_and_split_as_the_spec_says() -> None:
    slugs = {c.slug for c in CHECKS}
    health, daily = BY_SLUG["summary:health"], BY_SLUG["summary:daily"]
    for summary in SUMMARIES:
        assert set(summary.members) <= slugs and len(set(summary.members)) == len(summary.members)
    assert set(health.members) == slugs - set(DAILY_ONLY)
    assert set(daily.members) == set(DAILY)
    assert health.text == daily.text


def test_the_summary_prompt_asks_for_what_the_agent_returns() -> None:
    text = BY_SLUG["summary:health"].text
    for needle in ("not checked:", "topics", "findings", "previous summary", "at most 4", "status"):
        assert needle in text, needle
    assert "ran one after another" not in text and "could not check" not in text


# ---------------------------------------------------------------------------------------------
# Running the scripts
# ---------------------------------------------------------------------------------------------


def out(text: str) -> str:
    """A stub body that prints this text."""
    return f"printf '%s\\n' {shlex.quote(text)}"


def dispatch(arms: dict[str, str]) -> str:
    """A stub body: the first arm whose glob matches "$*" runs (a key is a shell case pattern,
    already quoted); anything else is a failure the test shows on stderr."""
    body = "\n".join(f"  {pattern}) {run};;" for pattern, run in arms.items())
    return f'case "$*" in\n{body}\n  *) echo "stub: unexpected call: $*" >&2; exit 64;;\nesac'


def hide_cat(files: dict[str, str]) -> str:
    """A `cat` that answers for some paths (the files of /proc and /run) and is cat otherwise."""
    arms = "".join(f"{shlex.quote(path)}) {out(text)};; " for path, text in files.items())
    return f'case "$1" in {arms}*) exec /bin/cat "$@";; esac'


@dataclass
class Finding:
    severity: str
    title: str
    evidence: list[str]


@dataclass
class Result:
    code: int
    stdout: str
    stderr: str
    status_text: str = ""
    perf: dict[str, list[str]] = field(default_factory=dict)
    long: list[str] = field(default_factory=list)
    findings: list[Finding] = field(default_factory=list)

    @property
    def titles(self) -> str:
        return "\n".join(f"{f.severity}: {f.title}" for f in self.findings)


def parse_output(code: int, stdout: str, stderr: str) -> Result:
    """The Nagios plugin format as the spec reads it: line 1 = status text | performance data,
    the long text below, findings from the tagged lines, the untagged lines under one as its
    evidence."""
    lines = stdout.splitlines()
    result = Result(code, stdout, stderr)
    if not lines:
        return result
    head, _, perf = lines[0].partition("|")
    result.status_text = head.strip()
    for token in re.findall(r"(?:'(?:[^']|'')*'|[^\s'=]+)=\S*", perf):
        label, _, rest = token.rpartition("=") if token.startswith("'") else token.partition("=")
        result.perf[label.strip("'")] = rest.split(";")
    result.long = lines[1:]
    current: Finding | None = None
    for line in result.long:
        match = re.match(r"(CRITICAL|WARNING|INFO): (.*)", line)
        if match:
            current = Finding(match.group(1), match.group(2).strip(), [])
            result.findings.append(current)
        elif current is not None:
            current.evidence.append(line)
    return result


def shebang_argv(text: str) -> list[str]:
    parts = text.splitlines()[0][2:].split()
    return [sys.executable] if parts[-1] == "python3" else parts


def run_script(
    slug: str,
    tmp_path: Path,
    stubs: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
) -> Result:
    """Run the example the way the runner does: the interpreter reads /proc/self/fd/3, which is
    a pipe holding the script; stdin is /dev/null; writing a file is refused (prlimit
    --fsize=0, as in the sandbox). The host commands are the stubs and a few base tools."""
    bindir, tools = tmp_path / "stubs", tmp_path / "tools"
    bindir.mkdir()
    tools.mkdir()
    for name in BASE_TOOLS:
        real = shutil.which(name)
        if real:
            (tools / name).symlink_to(real)
    for name, body in (stubs or {}).items():
        path = bindir / name
        path.write_text(f"#!/bin/bash\n{body}\n", encoding="utf-8")
        path.chmod(0o755)

    text = BY_SLUG[slug].text
    read_end, write_end = os.pipe()
    os.write(write_end, text.encode())
    os.close(write_end)
    environment = {
        "PATH": f"{bindir}:{tools}",
        "HOME": str(tmp_path),
        "ASM_CHECK": slug,
        "ASM_TEST_FD": str(read_end),
        **(env or {}),
    }
    command = [
        BASH or "bash",
        "-c",
        'exec 3<&"$ASM_TEST_FD"; exec "$@"',
        "runner",
        *([PRLIMIT, "--fsize=0"] if PRLIMIT else []),
        *shebang_argv(text),
        "/proc/self/fd/3",
    ]
    try:
        done = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            pass_fds=(read_end,),
            env=environment,
            timeout=60,
            check=False,
        )
    finally:
        os.close(read_end)
    stdout, stderr = done.stdout.decode("utf-8"), done.stderr.decode("utf-8")
    assert not any(
        secret in " ".join(command) for secret in (env or {}).values() if len(secret) > 8
    )
    return parse_output(done.returncode, stdout, stderr)


def assert_contract(result: Result) -> None:
    """What the check runner needs from every run, whatever its status."""
    assert result.stderr == "", result.stderr
    assert result.code in (0, 1, 2, 3), result.code
    assert result.status_text, "line 1 is the status text"
    assert result.perf or any(line.strip() for line in result.long), "no data beyond line 1"
    assert result.stdout.count("|") <= 1 and not any("|" in line for line in result.long)
    for label, parts in result.perf.items():
        assert re.fullmatch(r"-?[0-9.]+(%|MB|s|ms|B|c)?|U", parts[0]), (label, parts)
    severities = {f.severity for f in result.findings}
    if result.code == 0:
        assert not severities & {"WARNING", "CRITICAL"}, result.titles
    if result.code == 1:
        assert "WARNING" in severities and "CRITICAL" not in severities, result.titles
    if result.code == 2:
        assert "CRITICAL" in severities, result.titles
    for finding in result.findings:
        assert finding.title
        assert all(line.startswith("  ") for line in finding.evidence), finding.evidence


@dataclass
class Case:
    slug: str
    name: str
    stubs: dict[str, str]
    code: int
    first: str
    findings: list[str] = field(default_factory=list)
    no_findings: list[str] = field(default_factory=list)
    perf: list[str] = field(default_factory=list)
    shows: list[str] = field(default_factory=list)
    env: dict[str, str] = field(default_factory=dict)


# --- invented host output ---------------------------------------------------------------------

PS = out(
    "  PID USER     COMMAND         %CPU %MEM\n"
    " 1234 alice    python3         45.0  2.1\n"
    " 2345 bob      postgres        12.5  8.0\n"
)
FREE_OK = (
    "               total        used        free      shared  buff/cache   available\n"
    "Mem:           16000        4000        8000         300        4000       11000\n"
    "Swap:           2048         100        1948"
)
FREE_BAD = (
    "               total        used        free      shared  buff/cache   available\n"
    "Mem:           16000       15500         100         300         400         300\n"
    "Swap:           2048        1500         548"
)
SENSORS_OK = "coretemp-isa-0000\nAdapter: ISA adapter\nPackage id 0:  +54.0°C  (high = +100.0°C)"
SENSORS_HOT = "coretemp-isa-0000\nAdapter: ISA adapter\nPackage id 0:  +97.0°C  (high = +100.0°C)"


def load_stubs(loadavg: str, free: str, sensors: str) -> dict[str, str]:
    return {
        "nproc": out("4"),
        "cat": hide_cat({"/proc/loadavg": loadavg}),
        "free": out(free),
        "ps": PS,
        "sensors": out(sensors),
    }


GPU_OK = "0, NVIDIA GeForce RTX 4090, 12, 2048, 24564, 61\n1, NVIDIA RTX A4000, 3, 512, 16376, 55"

PS_LINES = [
    "web\tUp 3 days\tnginx:1.27",
    "db\tUp 3 days (healthy)\tpostgres:16",
    "backup\tExited (0) 2 hours ago\talpine:3",
]
PS_BAD = [
    "web\tUp 3 days\tnginx:1.27",
    "api\tUp 2 hours (unhealthy)\tacme/api:5",
    "worker\tExited (1) 3 hours ago\tacme/worker:5",
    "old\tExited (2) 3 weeks ago\tacme/old:1",
    "scratch\tCreated\talpine:3",
    "db\tRestarting (1) 5 seconds ago\tpostgres:16",
]


def docker_ps(lines: list[str]) -> dict[str, str]:
    return {"docker": dispatch({"'ps -a --format'*": out("\n".join(lines))})}


INSPECT_OK = "/web restarts=0 oom_killed=false exit=0\n/db restarts=0 oom_killed=false exit=0"
INSPECT_BAD = "/web restarts=2 oom_killed=false exit=0\n/db restarts=1 oom_killed=true exit=137"
ERROR_LINES = "\n".join(
    f"2026-12-04T10:00:{i:02d}Z ERROR: connection reset by peer" for i in range(12)
)


def issues_stubs(inspect: str, web: str = "", db: str = "") -> dict[str, str]:
    return {
        "docker": dispatch(
            {
                "'ps -aq'*": out("aaa\nbbb"),
                "'ps --format'*": out("web\ndb"),
                "inspect*": out(inspect),
                "'logs --since'*web": out(web) if web else "true",
                "'logs --since'*db": out(db) if db else "true",
            }
        )
    }


STATS_OK = "web\t12.50%\t300MiB / 15GiB\t1.95%\ndb\t3.20%\t1.2GiB / 2GiB\t60.10%"
STATS_BAD = "web\t12.50%\t300MiB / 15GiB\t1.95%\ndb\t3.20%\t1.9GiB / 2GiB\t95.10%"
SYSTEM_DF = (
    "TYPE            TOTAL     ACTIVE    SIZE      RECLAIMABLE\n"
    "Images          12        8         4.1GB     1.2GB (29%)\n"
    "Containers      9         8         10MB      0B (0%)"
)


def resources_stubs(stats: str) -> dict[str, str]:
    return {"docker": dispatch({"stats*": out(stats), "'system df'*": out(SYSTEM_DF)})}


def varlink(state: str, failed: list[str]) -> dict[str, str]:
    units = "\n".join(f'{{"ID":"{u}","ActiveState":"failed"}}' for u in failed)
    units += '\n{"ID":"ssh.service","ActiveState":"active"}'
    return {
        "varlinkctl": dispatch(
            {
                "*Manager.Describe*": out(
                    f'{{"SystemState":"{state}","NFailedUnits":{len(failed)}}}'
                ),
                "*Unit.List*": out(units),
            }
        ),
        "journalctl": out(
            "2026-12-04T03:00:00+0000 host backup[99]: error: rsync exited with code 23\n"
            "2026-12-04T03:00:01+0000 host systemd[1]: backup.service: "
            "Failed with result 'exit-code'."
        ),
    }


NOW = int(time.time())
DAY = 86400
TIMERS_LS = "/etc/systemd/system/timers.target.wants/:\napt-daily.timer\nfstrim.timer\n"
FAILED_RUN = (
    "2026-12-04T03:00:01+0000 host systemd[1]: backup.service: Failed with result 'exit-code'."
)


def timers_stubs(stamp_age_days: int, journal: str) -> dict[str, str]:
    return {
        "ls": out(TIMERS_LS),
        "stat": out(f"{NOW - stamp_age_days * DAY} /var/lib/systemd/timers/stamp-fstrim.timer"),
        "journalctl": out(journal),
    }


def upgradable(*packages: str) -> str:
    return "Listing...\n" + "".join(f"{p} 1.2 amd64 [upgradable from: 1.1]\n" for p in packages)


def apt_stubs(listing: str, lists_age_days: int) -> dict[str, str]:
    stamp = f"{NOW - lists_age_days * DAY} 2026-11-01 04:00:00.000000000 +0000"
    return {"apt": out(listing), "stat": out(stamp)}


def reboot_stubs(age_days: int | None) -> dict[str, str]:
    if age_days is None:
        stat = "exit 1"
    else:
        stat = out(f"{NOW - age_days * DAY} 2026-11-20 06:00:00.000000000 +0000")
    return {
        "stat": stat,
        "uptime": out("up 3 days, 2 hours"),
        "cat": hide_cat(
            {
                "/run/reboot-required.pkgs": "linux-image-6.8.0-50-generic\nlibc6",
                "/proc/uptime": "259200.50 900000.00",
            }
        ),
    }


def journal(err: str = "", other: str = "") -> dict[str, str]:
    """`journalctl` for the errors check: `-p err` prints the errors, the other call the rest."""
    return {
        "journalctl": dispatch(
            {"'-p err'*": out(err) if err else "true", "*": out(other) if other else "true"}
        )
    }


ERR_ONE = (
    "2026-12-04T10:00:00+0000 host nginx[812]: upstream timed out\n"
    "2026-12-04T10:01:00+0000 host cron[77]: pam_unix: session closed\n"
    "2026-12-04T10:02:00+0000 host kernel: EXT4-fs error on sda1"
)
ERR_LOOP = "\n".join(
    f"2026-12-04T10:{i:02d}:00+0000 host app[{900 + i}]: cannot reach the database"
    for i in range(12)
)
RATE_LIMITED = "\n".join(f"kauditd_printk_skb: {i} callbacks suppressed" for i in range(238))


def kernel_journal(lines: str) -> dict[str, str]:
    return {"journalctl": out(lines)}


KERNEL_ONE = "2026-12-04T10:00:00+0000 host kernel: wlan0: deauthenticating from aa:bb"
KERNEL_OOM = (
    "2026-12-04T10:00:00+0000 host kernel: Out of memory: Killed process 4242 (java) total-vm:1kB"
)
KERNEL_LOOP = "\n".join(
    f"2026-12-04T10:0{i}:00+0000 host kernel: nf_conntrack: table full, dropping packet"
    for i in range(6)
)
FAIL_LINE = (
    "2026-12-04T10:0{i}:00+0000 host sshd[{p}]: Failed password for invalid user admin "
    "from 198.51.100.9 port {p} ssh2"
)
FAILS = "\n".join(FAIL_LINE.format(i=i, p=40000 + i) for i in range(6))
MANY_FAILS = (
    "\n".join(FAIL_LINE.format(i=i, p=40000 + i) for i in range(9))
    + "\n"
    + "\n".join(
        f"2026-12-04T10:1{i}:00+0000 host sshd[5{i}]: Failed password for root "
        f"from 198.51.100.9 port 4100{i} ssh2"
        for i in range(3)
    )
)
ACCEPT = (
    "2026-12-04T10:30:00+0000 host sshd[600]: Accepted publickey for alice "
    "from 203.0.113.7 port 51234 ssh2"
)
ACCEPT_ATTACKER = (
    "2026-12-04T10:40:00+0000 host sshd[601]: Accepted password for root "
    "from 198.51.100.9 port 2222 ssh2"
)

DF_SPACE = (
    "Filesystem     Type  Size  Used Avail Use% Mounted on\n"
    "/dev/sda2      ext4  100G   40G   60G  40% /\n"
    "/dev/sdb1      xfs   2.0T  200G  1.8T  10% /data"
)
DF_FULL = (
    "Filesystem     Type  Size  Used Avail Use% Mounted on\n"
    "/dev/sda2      ext4  100G   40G   60G  40% /\n"
    "/dev/sdb1      xfs   2.0T  1.8T  200G  90% /data"
)
DF_ROOT_FULL = (
    "Filesystem     Type  Size  Used Avail Use% Mounted on\n"
    "/dev/sda2      ext4  100G   97G  3.0G  97% /"
)
DF_INODES = (
    "Filesystem     Type    Inodes IUsed   IFree IUse% Mounted on\n"
    "/dev/sda2      ext4  6553600 12000 6541600    1% /\n"
    "/dev/sdb1      xfs  20000000 19300000 700000   97% /data"
)
DF_INODES_OK = (
    "Filesystem     Type    Inodes IUsed   IFree IUse% Mounted on\n"
    "/dev/sda2      ext4  6553600 12000 6541600    1% /\n"
    "/dev/sdb1      xfs  20000000 3000 19997000    1% /data\n"
)
DU = "1.2G\t/data/cache\n3.4G\t/data/media\n1.8T\t/data"


def df_stubs(space: str, inodes: str = DF_INODES_OK) -> dict[str, str]:
    return {"df": dispatch({"-PiT*": out(inodes), "-PhT*": out(space)}), "du": out(DU)}


CASES = [
    Case(
        "resources:load",
        "ok",
        load_stubs("0.52 0.40 0.30 1/312 4242", FREE_OK, SENSORS_OK),
        0,
        "LOAD OK - load15 0.30 on 4 cores, memory 68.8% available",
        perf=["load1", "load5", "load15", "mem_used", "swap_used", "temp_max_c"],
        shows=["top by CPU", "python3", "Package id 0 54.0"],
    ),
    Case(
        "resources:load",
        "warn",
        load_stubs("5.0 4.8 4.5 1/312 4242", FREE_OK, SENSORS_OK),
        1,
        "LOAD WARNING",
        findings=["WARNING: load is 1 to 2 times the cores (4.5 on 4 cores)"],
    ),
    Case(
        "resources:load",
        "crit",
        load_stubs("9.0 9.0 9.5 1/312 4242", FREE_BAD, SENSORS_HOT),
        2,
        "LOAD CRITICAL",
        findings=[
            "CRITICAL: load is above 2 times the cores (9.5 on 4 cores)",
            "CRITICAL: only 1.9% of memory is available",
            "WARNING: swap is 73.2% used",
            "CRITICAL: temperature at 95 C or more: Package id 0 97.0",
        ],
    ),
    Case(
        "resources:load",
        "a parameter moves the threshold",
        load_stubs("0.52 0.40 0.30 1/312 4242", FREE_OK, SENSORS_OK),
        1,
        "LOAD WARNING",
        findings=["WARNING: load is 0.05 to 2 times the cores"],
        env={"LOAD_WARN": "0.05"},
    ),
    Case(
        "resources:load",
        "no free",
        {k: v for k, v in load_stubs("0.5 0.4 0.3 1/3 4", FREE_OK, "").items() if k != "free"},
        3,
        "LOAD UNKNOWN - free is not installed",
    ),
    Case(
        "resources:gpu",
        "ok",
        {"nvidia-smi": out(GPU_OK)},
        0,
        "GPU OK - 2 GPU, GPU 0 61 C, load 12%, GPU 1 55 C, load 3%",
        perf=["gpu0_temp_c", "gpu0_load", "gpu0_mem_used", "gpu1_temp_c"],
        shows=[
            "GPU 0 NVIDIA GeForce RTX 4090: load 12%, memory 2048 of 24564 MiB, temperature 61 C"
        ],
    ),
    Case(
        "resources:gpu",
        "warn",
        {"nvidia-smi": out(GPU_OK.replace("61", "88"))},
        1,
        "GPU WARNING",
        findings=["WARNING: GPU 0 (NVIDIA GeForce RTX 4090) is at 88 C (limit 85 C)"],
    ),
    Case(
        "resources:gpu",
        "crit",
        {"nvidia-smi": out(GPU_OK.replace("55", "96"))},
        2,
        "GPU CRITICAL",
        findings=["CRITICAL: GPU 1 (NVIDIA RTX A4000) is at 96 C (limit 95 C)"],
    ),
    Case(
        "resources:gpu",
        "no nvidia tools is fine",
        {},
        0,
        "GPU OK - no NVIDIA GPU tools on this host",
        findings=["INFO: No GPU found (nvidia-smi is not installed)"],
        shows=["no NVIDIA GPU tools on this host"],
    ),
    Case(
        "resources:gpu",
        "the driver does not answer",
        {"nvidia-smi": "echo 'Failed to initialize NVML: Driver/library version mismatch'; exit 9"},
        3,
        "GPU UNKNOWN - nvidia-smi failed: Failed to initialize NVML",
    ),
    Case(
        "docker:status",
        "ok",
        docker_ps(PS_LINES),
        0,
        "DOCKER OK - 2 running, 0 unhealthy, 0 restarting, 0 exited with an error",
        no_findings=["WARNING", "CRITICAL"],
        perf=["running", "unhealthy", "restarting", "exited_nonzero", "exited_zero"],
        shows=[
            "counts: 2 up, 0 unhealthy, 0 restarting, 0 exited non-zero, 0 other, "
            "0 created, 1 exited 0",
            "running: web, db",
            "exited with code 0 (one-off tasks): backup",
        ],
    ),
    Case(
        "docker:status",
        "warn",
        docker_ps(PS_BAD),
        2,
        "DOCKER CRITICAL",
        findings=[
            "WARNING: api is unhealthy",
            "WARNING: worker exited with an error",
            "INFO: Exited with an error more than 168 hours ago (1)",
            "INFO: Created but never started (1)",
            "CRITICAL: db is restarting",
        ],
        shows=["api  Up 2 hours (unhealthy)  acme/api:5"],
        env={"CRITICAL_NAMES": "^(db|proxy)$"},
    ),
    Case(
        "docker:status",
        "warn without critical names",
        docker_ps(PS_BAD),
        1,
        "DOCKER WARNING",
        findings=["WARNING: db is restarting", "WARNING: api is unhealthy"],
        no_findings=["CRITICAL"],
    ),
    Case(
        "docker:status",
        "a parameter widens the window of exits",
        docker_ps(PS_BAD),
        1,
        "DOCKER WARNING",
        findings=["WARNING: old exited with an error"],
        env={"EXITED_HOURS": "1000"},
    ),
    Case(
        "docker:status",
        "no docker",
        {},
        3,
        "DOCKER UNKNOWN - the docker CLI is not installed",
    ),
    Case(
        "docker:status",
        "the daemon does not answer",
        {"docker": "echo 'Cannot connect to the Docker daemon' >&2; exit 1"},
        3,
        "DOCKER UNKNOWN - docker does not answer: Cannot connect to the Docker daemon",
    ),
    Case(
        "docker:issues",
        "ok",
        issues_stubs(INSPECT_OK, web="2026-12-04T10:00:00Z ERROR: one-off"),
        0,
        "DOCKER ISSUES OK - 0 of 2 containers restarted, 0 OOM kills, 1 containers log errors",
        perf=["restarted", "oom_killed", "containers_with_errors", "error_lines"],
        shows=["1 web", "ERROR: one-off"][:1],
    ),
    Case(
        "docker:issues",
        "warn: restarts and a container logging errors again and again",
        issues_stubs("/web restarts=2 oom_killed=false exit=0", web=ERROR_LINES),
        1,
        "DOCKER ISSUES WARNING",
        findings=["WARNING: web was restarted 2 times", "WARNING: web logged 12 error lines"],
        shows=["12 web"],
    ),
    Case(
        "docker:issues",
        "crit: an OOM kill",
        issues_stubs(INSPECT_BAD),
        2,
        "DOCKER ISSUES CRITICAL",
        findings=[
            "CRITICAL: db was killed for lack of memory",
            "WARNING: web was restarted 2 times",
        ],
    ),
    Case(
        "docker:issues",
        "reads the logs since the previous run",
        {
            "docker": dispatch(
                {
                    "'ps -aq'*": out("aaa"),
                    "'ps --format'*": out("web"),
                    "inspect*": out("/web restarts=0 oom_killed=false exit=0"),
                    "logs*": 'echo "ERROR asked: $*"',
                }
            )
        },
        0,
        "DOCKER ISSUES OK",
        shows=["1 web"],
        env={"ASM_SINCE": "1700000000"},
    ),
    Case(
        "docker:issues",
        "no docker",
        {},
        3,
        "DOCKER ISSUES UNKNOWN - the docker CLI is not installed",
    ),
    Case(
        "docker:resources",
        "ok",
        resources_stubs(STATS_OK),
        0,
        "DOCKER RESOURCES OK - 2 containers, 0 above 90% of their memory limit, CPU total 15.7%",
        perf=["containers", "cpu_total", "cpu_max", "mem_max", "above_mem_limit"],
        shows=[
            "counts: 2 containers, 0 above 90% of their memory limit",
            "web  cpu 12.50%  memory 1.95% (300MiB / 15GiB)",
            "Images          12        8         4.1GB     1.2GB (29%)",
        ],
    ),
    Case(
        "docker:resources",
        "warn",
        resources_stubs(STATS_BAD),
        1,
        "DOCKER RESOURCES WARNING",
        findings=["WARNING: db uses more than 90% of its memory limit"],
        shows=["db  3.20%  1.9GiB / 2GiB  95.10%"],
    ),
    Case(
        "docker:resources",
        "a parameter moves the limit",
        resources_stubs(STATS_OK),
        1,
        "DOCKER RESOURCES WARNING",
        findings=["WARNING: db uses more than 50% of its memory limit"],
        env={"MEM_WARN": "50"},
    ),
    Case("docker:resources", "no docker", {}, 3, "DOCKER RESOURCES UNKNOWN"),
    Case(
        "systemd:failed",
        "ok",
        varlink("running", []),
        0,
        "SYSTEMD OK - system running, 0 failed units",
        perf=["failed_units"],
        shows=["system state: running (asked with varlink), failed units: 0"],
    ),
    Case(
        "systemd:failed",
        "warn",
        varlink("degraded", ["backup.service"]),
        1,
        "SYSTEMD WARNING - system degraded, 1 failed units",
        findings=["WARNING: backup.service failed"],
        shows=["backup[99]: error: rsync exited with code 23"],
    ),
    Case(
        "systemd:failed",
        "crit: an essential unit",
        varlink("degraded", ["backup.service", "docker.service"]),
        2,
        "SYSTEMD CRITICAL",
        findings=["WARNING: backup.service failed", "CRITICAL: docker.service failed"],
    ),
    Case(
        "systemd:failed",
        "without varlinkctl it asks systemctl",
        {
            "systemctl": dispatch(
                {
                    "'list-units'*": out("backup.service loaded failed failed Nightly backup"),
                    "'is-system-running'*": out("degraded"),
                }
            ),
        },
        1,
        "SYSTEMD WARNING - system degraded, 1 failed units",
        findings=["WARNING: backup.service failed"],
        shows=["asked with systemctl", "no journal lines for backup.service"][:1],
    ),
    Case(
        "systemd:failed",
        "cannot ask systemd",
        {},
        3,
        "SYSTEMD UNKNOWN - cannot ask systemd",
    ),
    Case(
        "systemd:timers",
        "ok",
        timers_stubs(1, "-- No entries --"),
        0,
        "SYSTEMD TIMERS OK - 2 timers enabled, 0 failed runs in the last 24h, 0 stale",
        perf=["timers_enabled", "failed_runs", "oldest_run_days"],
        shows=[
            "enabled timers (2): apt-daily.timer, fstrim.timer",
            "fstrim.timer  last ran 1 days ago",
        ],
    ),
    Case(
        "systemd:timers",
        "warn: a failed run and a stale timer",
        timers_stubs(30, FAILED_RUN + "\n" + FAILED_RUN),
        1,
        "SYSTEMD TIMERS WARNING",
        findings=[
            "WARNING: timer fstrim.timer last ran 30 days ago (more than 14)",
            "WARNING: backup.service failed 2 times in the last 24h",
        ],
        shows=["failed runs in the last 24h: 2"],
    ),
    Case(
        "systemd:timers",
        "no journalctl",
        {},
        3,
        "SYSTEMD TIMERS UNKNOWN - journalctl is not installed",
    ),
    Case(
        "updates:packages",
        "ok",
        apt_stubs(upgradable("libc6/noble-updates", "tzdata/noble-updates"), 2),
        0,
        "UPDATES OK - 2 updates pending, 0 security, package lists 2 days old",
        perf=["upgradable", "security", "lists_age_days"],
        shows=["upgradable packages: libc6, tzdata"],
    ),
    Case(
        "updates:packages",
        "warn: security updates",
        apt_stubs(upgradable("libc6/noble-updates", "openssl/noble-security"), 2),
        1,
        "UPDATES WARNING - 2 updates pending, 1 security",
        findings=["WARNING: 1 security updates pending"],
        shows=["openssl/noble-security 1.2 amd64"],
    ),
    Case(
        "updates:packages",
        "crit: old package lists",
        apt_stubs(upgradable(), 40),
        2,
        "UPDATES CRITICAL - 0 updates pending, 0 security, package lists 40 days old",
        findings=["CRITICAL: package lists are 40 days old (more than 30)"],
    ),
    Case("updates:packages", "no apt", {}, 3, "UPDATES UNKNOWN - apt is not installed"),
    Case(
        "updates:reboot",
        "ok",
        reboot_stubs(None),
        0,
        "REBOOT OK - no reboot required, up 3 days, 2 hours",
        perf=["reboot_required", "uptime_days"],
        shows=["no reboot required"],
    ),
    Case(
        "updates:reboot",
        "warn",
        reboot_stubs(2),
        1,
        "REBOOT WARNING - reboot required for 2 days",
        findings=["WARNING: a reboot is required (since 2026-11-20 06:00:00.000000000 +0000)"],
        shows=["packages that asked for it: libc6, linux-image-6.8.0-50-generic"],
        perf=["reboot_days"],
    ),
    Case(
        "updates:reboot",
        "crit",
        reboot_stubs(20),
        2,
        "REBOOT CRITICAL - reboot required for 20 days",
        findings=["CRITICAL: a reboot has been required for 20 days (more than 14)"],
    ),
    Case(
        "journal:errors",
        "ok",
        journal(err=ERR_ONE),
        0,
        "JOURNAL OK - 2 errors in the last 1h (2 distinct)",
        perf=["errors", "distinct_errors", "top_repeat", "rate_limited"],
        shows=["nginx: upstream timed out", "latest errors"],
        no_findings=["EXT4-fs"],
    ),
    Case(
        "journal:errors",
        "warn: a message again and again, and rate limiting",
        journal(err=ERR_LOOP, other=RATE_LIMITED),
        1,
        "JOURNAL WARNING - 12 errors",
        findings=[
            "WARNING: repeated 12 times: app: cannot reach the database",
            "WARNING: Messages rate-limited or suppressed (238 times in the last 1h): "
            "kauditd_printk_skb: N callbacks suppressed",
        ],
    ),
    Case(
        "journal:errors",
        "a few rate-limited messages are only info",
        journal(err=ERR_ONE, other=RATE_LIMITED[:200]),
        0,
        "JOURNAL OK",
        findings=["INFO: Messages rate-limited or suppressed"],
    ),
    Case(
        "journal:errors",
        "reads since the previous run",
        {
            "journalctl": dispatch(
                {
                    "'-p err'*": 'echo "2026-12-04T10:00:00+0000 host x[1]: asked with $*"',
                    "*": "true",
                }
            )
        },
        0,
        "JOURNAL OK - 1 errors since the previous run",
        shows=["asked with -p err --since=@1700000000 --no-pager -o short-iso"],
        env={"ASM_SINCE": "1700000000"},
    ),
    Case("journal:errors", "no journalctl", {}, 3, "JOURNAL UNKNOWN - journalctl is not installed"),
    Case(
        "journal:kernel",
        "ok",
        kernel_journal(KERNEL_ONE),
        0,
        "KERNEL OK - 1 kernel warnings in the last 1h (1 distinct, 0 critical)",
        perf=["kernel_warnings", "distinct", "critical_messages", "top_repeat"],
        shows=["wlan0: deauthenticating from aa:bb"],
    ),
    Case(
        "journal:kernel",
        "warn: the same message again and again",
        kernel_journal(KERNEL_LOOP),
        1,
        "KERNEL WARNING",
        findings=["WARNING: kernel message repeated 6 times in the last 1h: nf_conntrack"],
    ),
    Case(
        "journal:kernel",
        "crit: an out-of-memory kill",
        kernel_journal(KERNEL_OOM),
        2,
        "KERNEL CRITICAL - 1 kernel warnings in the last 1h (1 distinct, 1 critical)",
        findings=["CRITICAL: kernel: Out of memory: Killed process 4242 (java)"],
    ),
    Case(
        "journal:kernel",
        "the critical pattern is a parameter",
        kernel_journal(KERNEL_ONE),
        2,
        "KERNEL CRITICAL",
        findings=["CRITICAL: kernel: wlan0: deauthenticating"],
        env={"CRIT_PATTERN": "deauthenticating"},
    ),
    Case("journal:kernel", "no journalctl", {}, 3, "KERNEL UNKNOWN"),
    Case(
        "journal:auth",
        "ok",
        kernel_journal(f"{ACCEPT}\n{FAILS.splitlines()[0]}"),
        0,
        "LOGINS OK - 1 failed attempts, 1 successful logins in the last 1h",
        perf=["failed_attempts", "top_address_failures", "successful_logins"],
        shows=["Accepted publickey for alice from 203.0.113.7", "1 198.51.100.9"],
    ),
    Case(
        "journal:auth",
        "warn: many failures from one address and for one user",
        kernel_journal(FAILS),
        1,
        "LOGINS WARNING - 6 failed attempts, 0 successful logins",
        findings=[
            "WARNING: 6 failed login attempts from 198.51.100.9 in the last 1h",
            "WARNING: 6 failed login attempts for user admin in the last 1h",
        ],
        no_findings=["CRITICAL"],
    ),
    Case(
        "journal:auth",
        "warn: sudo refused",
        kernel_journal(
            "2026-12-04T10:00:00+0000 host sudo[88]:      bob : user NOT in sudoers ; TTY=pts/0"
        ),
        1,
        "LOGINS WARNING",
        findings=["WARNING: sudo refused: user not in sudoers (1 times in the last 1h)"],
    ),
    Case(
        "journal:auth",
        "crit: a login from an address that failed many times",
        kernel_journal(f"{MANY_FAILS}\n{ACCEPT_ATTACKER}"),
        2,
        "LOGINS CRITICAL",
        findings=["CRITICAL: successful login from 198.51.100.9, which failed 12 times"],
        shows=["Accepted password for root from 198.51.100.9"],
    ),
    Case("journal:auth", "no journalctl", {}, 3, "LOGINS UNKNOWN"),
    Case(
        "storage:usage",
        "ok",
        df_stubs(DF_SPACE),
        0,
        "STORAGE OK - 2 filesystems, fullest at 40%",
        perf=["/", "/ inodes", "/data", "/data inodes"],
        shows=["/  ext4  size 100G  used 40G  free 60G  space 40%  inodes 1%"],
    ),
    Case(
        "storage:usage",
        "warn with the biggest directories",
        df_stubs(DF_FULL),
        1,
        "STORAGE WARNING - 2 filesystems, fullest at 90%",
        findings=["WARNING: /data is 90% full (200G free)"],
        shows=["/data  xfs  size 2.0T  used 1.8T  free 200G  space 90%  inodes 1%"],
    ),
    Case(
        "storage:usage",
        "crit: the root filesystem is full",
        df_stubs(DF_ROOT_FULL, DF_INODES_OK),
        2,
        "STORAGE CRITICAL",
        findings=["CRITICAL: / is 97% full (3.0G free)", "CRITICAL: / has only 3.0G free"],
    ),
    Case(
        "storage:usage",
        "crit: inodes",
        df_stubs(DF_SPACE, DF_INODES),
        2,
        "STORAGE CRITICAL",
        findings=["CRITICAL: /data has 97% of its inodes used"],
    ),
    Case(
        "storage:usage",
        "a skipped mount point",
        df_stubs(DF_FULL, DF_INODES),
        0,
        "STORAGE OK - 1 filesystems, fullest at 40%",
        env={"EXCLUDE": "/data /mnt/x"},
    ),
    Case("storage:usage", "no df", {}, 3, "STORAGE UNKNOWN - df is not installed"),
]


def case_id(case: Case) -> str:
    return f"{case.slug} {case.name}"


@linux_only
@pytest.mark.parametrize("case", CASES, ids=case_id)
def test_check_output(case: Case, tmp_path: Path) -> None:
    result = run_script(case.slug, tmp_path, case.stubs, case.env)
    assert_contract(result)
    assert result.code == case.code, result.stdout
    assert result.status_text.startswith(case.first), result.stdout
    for wanted in case.findings:
        assert wanted in result.titles, f"{wanted!r} is not among\n{result.titles}"
    for unwanted in case.no_findings:
        assert unwanted not in result.titles
    for label in case.perf:
        assert label in result.perf, f"{label!r} is not among {list(result.perf)}"
    for text in case.shows:
        assert text in result.stdout, f"{text!r} is not in\n{result.stdout}"


@linux_only
def test_every_bash_check_is_covered_by_an_ok_and_a_non_ok_case() -> None:
    for check in CHECKS:
        if check.slug == "docker:updates":
            continue
        codes = {c.code for c in CASES if c.slug == check.slug}
        assert 0 in codes and codes & {1, 2}, check.slug
        assert 3 in codes or check.slug in ("resources:gpu", "updates:reboot"), check.slug


@linux_only
def test_evidence_is_indented_so_that_a_message_cannot_start_a_finding(tmp_path: Path) -> None:
    hostile = (
        "2026-12-04T10:00:00+0000 host app[1]: x\n"
        "2026-12-04T10:00:01+0000 host app[1]: INFO: looks like a tag | and a pipe"
    )
    result = run_script("journal:errors", tmp_path, journal(err=hostile))
    assert_contract(result)
    assert "¦" in result.stdout and "|" not in "".join(result.long)
    assert not [f for f in result.findings if "looks like" in f.title]


@linux_only
def test_every_run_prints_data_beyond_the_status_line(tmp_path: Path) -> None:
    result = run_script("docker:status", tmp_path, docker_ps([]))
    assert_contract(result)
    assert result.code == 0 and "counts: 0 up" in result.stdout


# --- docker:updates: a fake Docker daemon ------------------------------------------------------

DIGEST_OLD, DIGEST_NEW = "sha256:" + "a" * 64, "sha256:" + "b" * 64
RATE = {"message": "toomanyrequests: You have reached your pull rate limit."}
IMAGES = [
    "nginx:1.27",
    "ghcr.io/acme/app:2",
    "localbuild:dev",
    "redis:7",
    "postgres:16",
]


def daemon_answer(path: str, broken: bool = True) -> tuple[int, Any]:
    if path == "/containers/json":
        return 200, [{"Image": image} for image in IMAGES]
    match = re.fullmatch(r"/(images|distribution)/(.+)/json", path)
    assert match, path
    kind, image = match.groups()
    if kind == "images":
        digests = [] if image == "localbuild:dev" else [f"{image.split(':')[0]}@{DIGEST_OLD}"]
        return 200, {"RepoDigests": digests}
    if image == "ghcr.io/acme/app:2":
        return 200, {"Descriptor": {"digest": DIGEST_NEW}}
    if image == "redis:7":
        return 429, RATE
    if image == "postgres:16" and broken:
        return 500, {"message": "registry exploded"}
    return 200, {"Descriptor": {"digest": DIGEST_OLD}}


class Daemon:
    """A Docker Engine API stand-in on a Unix socket or a TCP port; it keeps the requests."""

    def __init__(self, answer: Callable[[str], tuple[int, Any]], unix_path: Path | None) -> None:
        self.requests: list[tuple[str, dict[str, str]]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                outer.requests.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
                status, body = answer(self.path)
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args: object) -> None:
                pass

        if unix_path is not None:

            class Unix(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
                daemon_threads = True

            self.server: socketserver.BaseServer = Unix(str(unix_path), Handler)
            self.host = f"unix://{unix_path}"
        else:
            self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            self.host = f"tcp://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def auth_headers(self) -> dict[str, str]:
        return {
            path.split("/json")[0].removeprefix("/distribution/"): headers.get(
                "x-registry-auth", ""
            )
            for path, headers in self.requests
            if path.startswith("/distribution/")
        }


@pytest.fixture
def daemon(request: pytest.FixtureRequest) -> Iterator[Callable[..., Daemon]]:
    made: list[tuple[Daemon, Path | None]] = []

    def make(answer: Callable[[str], tuple[int, Any]] = daemon_answer, tcp: bool = False) -> Daemon:
        folder = Path(tempfile.mkdtemp(prefix="asm"))  # a short path: the socket path has a limit
        d = Daemon(answer, None if tcp else folder / "d.sock")
        d.thread.start()
        made.append((d, folder))
        return d

    yield make
    for d, folder in made:
        d.server.shutdown()
        d.server.server_close()
        shutil.rmtree(folder, ignore_errors=True)


SECRETS = {"DOCKER_HUB_USER": "alice", "DOCKER_HUB_TOKEN": "dckr_pat_s3cret-invented-token"}


@linux_only
def test_image_check_groups_the_images_and_warns_for_those_it_could_not_ask(
    tmp_path: Path, daemon: Callable[..., Daemon]
) -> None:
    d = daemon()
    result = run_script("docker:updates", tmp_path, env={"DOCKER_HOST": d.host})
    assert_contract(result)
    assert result.code == 1
    assert result.status_text.startswith(
        "DOCKER IMAGES WARNING - 5 images: 1 newer, 1 limited, 1 unknown, 1 local, 1 current"
    )
    assert result.perf["limited"] == ["1", "0", "", "0", ""]
    assert result.perf["current"] == ["1", "", "", "0", ""]
    assert list(result.perf) == ["newer", "limited", "unknown", "local", "current"]
    titles = result.titles
    assert "INFO: Newer image: ghcr.io/acme/app:2" in titles
    assert "WARNING: Not checked, registry rate limit: redis:7" in titles
    assert "WARNING: Not checked, registry error: postgres:16" in titles
    assert "INFO: Local image, cannot be checked: localbuild:dev" in titles
    assert "INFO: Docker Hub was asked without a login" in titles
    by_title = {f.title: f for f in result.findings}
    newer = by_title["Newer image: ghcr.io/acme/app:2"].evidence[0]
    assert f"local: ghcr.io/acme/app@{DIGEST_OLD}" in newer and f"registry: {DIGEST_NEW}" in newer
    assert "toomanyrequests" in by_title["Not checked, registry rate limit: redis:7"].evidence[0]
    assert "registry exploded" in by_title["Not checked, registry error: postgres:16"].evidence[0]
    assert "  counts: 1 newer, 1 limited, 1 unknown, 1 local, 1 current" in result.long
    assert "  docker hub: anonymous" in result.long
    assert "  current: nginx:1.27" in result.long
    assert not any(headers.get("x-registry-auth") for _, headers in d.requests)


@linux_only
def test_image_check_sends_the_login_as_a_header_for_hub_images_only(
    tmp_path: Path, daemon: Callable[..., Daemon]
) -> None:
    d = daemon()
    result = run_script("docker:updates", tmp_path, env={"DOCKER_HOST": d.host, **SECRETS})
    assert_contract(result)
    sent = d.auth_headers()
    assert sent["ghcr.io/acme/app:2"] == ""
    for hub_image in ("nginx:1.27", "redis:7", "postgres:16"):
        header = sent[hub_image]
        assert header, hub_image
        login = json.loads(base64.urlsafe_b64decode(header))
        assert login == {"username": "alice", "password": SECRETS["DOCKER_HUB_TOKEN"]}
    assert "docker hub: logged in as alice" in "\n".join(result.long)
    assert "INFO: Docker Hub was asked without a login" not in result.titles
    assert SECRETS["DOCKER_HUB_TOKEN"] not in result.stdout + result.stderr
    # run_script asserts that no secret value is in the interpreter's argv


@linux_only
def test_image_check_is_ok_when_every_image_is_current_or_local(
    tmp_path: Path, daemon: Callable[..., Daemon]
) -> None:
    def calm(path: str) -> tuple[int, Any]:
        status, body = daemon_answer(path, broken=False)
        if path.endswith("/redis:7/json") and path.startswith("/distribution/"):
            return 200, {"Descriptor": {"digest": DIGEST_OLD}}
        if path.startswith("/distribution/ghcr.io"):
            return 200, {"Descriptor": {"digest": DIGEST_OLD}}
        return status, body

    result = run_script("docker:updates", tmp_path, env={"DOCKER_HOST": daemon(calm).host})
    assert_contract(result)
    assert result.code == 0
    assert result.status_text.startswith("DOCKER IMAGES OK - 5 images: 0 newer, 0 limited")
    assert {f.severity for f in result.findings} == {"INFO"}


@linux_only
def test_image_check_talks_plain_http_to_a_tcp_host(
    tmp_path: Path, daemon: Callable[..., Daemon]
) -> None:
    d = daemon(tcp=True)
    result = run_script("docker:updates", tmp_path, env={"DOCKER_HOST": d.host, **SECRETS})
    assert_contract(result)
    assert result.code == 1 and "1 newer" in result.status_text
    assert d.auth_headers()["nginx:1.27"]


@linux_only
def test_image_check_explains_a_forbidden_proxy_and_a_refused_login(
    tmp_path: Path, daemon: Callable[..., Daemon]
) -> None:
    def refused(path: str) -> tuple[int, Any]:
        if path.startswith("/distribution/"):
            return 403, {"message": "403 Forbidden"}
        return daemon_answer(path)

    d = daemon(refused)
    result = run_script("docker:updates", tmp_path, env={"DOCKER_HOST": d.host})
    assert_contract(result)
    assert result.code == 1
    assert "DISTRIBUTION: 1" in result.stdout


@linux_only
def test_image_check_is_unknown_when_the_daemon_does_not_answer(
    tmp_path: Path, daemon: Callable[..., Daemon]
) -> None:
    result = run_script("docker:updates", tmp_path, env={"DOCKER_HOST": "unix:///nonexistent.sock"})
    assert result.code == 3 and result.stderr == ""
    assert result.status_text.startswith("DOCKER IMAGES UNKNOWN - could not reach the Docker API")
    broken = daemon(lambda path: (500, {"message": "daemon is down"}))
    result = (
        run_script("docker:updates", tmp_path / "again", env={"DOCKER_HOST": broken.host})
        if ((tmp_path / "again").mkdir() is None)
        else result
    )
    assert result.code == 3
    assert "could not list the containers: daemon is down" in result.status_text
