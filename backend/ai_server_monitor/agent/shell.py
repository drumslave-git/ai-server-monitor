"""The `bash` tool's runner: a real `bash -c` on the host's own file system and tools, unable
to change the host.

Isolation is done with stock util-linux tools, not our own code (measured, see
docs/DESIGN.md, "Security boundaries"): `chroot` into the read-only host root, then the host's
`prlimit` (CPU, memory, no file writes, no core dumps), `nice`/`ionice` (low priority) and
`setpriv`: an uid no host process uses (so nothing can be signalled), cleared groups,
no_new_privs, and as the only capability CAP_DAC_READ_SEARCH, which reads every file and
writes none. That capability exists only when the container was started with
`cap_add: [DAC_READ_SEARCH]`; without it the shell runs as a plain unprivileged user (with the
log-reading groups adm and systemd-journal) and says so when a path was unreadable.

Bubblewrap and nsjail were tried: they need namespaces, which Docker's default seccomp
profile refuses. Without root (development, tests) bash runs directly, unisolated.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import shutil
import signal
import socket
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from .output import HeadTail, human

SANDBOX_UID = 2147483000
"""Owns no host process and no host file. (The host's `nobody` can signal every process that
runs as nobody: measured.)"""
CAP_DAC_READ_SEARCH = 2
LOG_GROUPS = ("adm", "systemd-journal")
SEARCH_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
HOST_TOOLS = ("env", "bash", "prlimit", "nice", "ionice", "setpriv")
MAX_STREAM_BYTES = 32 * 1024 * 1024
"""Stop a command that has printed this much: nobody will read it."""
STREAM_CHUNK = 65536
"""Bytes read from a command's output at a time."""
ADDRESS_SPACE = 4 << 30
CAP_NOTE = (
    "Note: root-only paths are unreadable for this shell because the monitor's container "
    "lacks the DAC_READ_SEARCH capability. The owner can enable read-only access to them by "
    "adding `cap_add: [DAC_READ_SEARCH]` to the ai-server-monitor service in compose.yaml."
)


_WRITE_DENIED = re.compile(
    r"cannot (touch|create|remove|delete|move|write|make|overwrite|change|set|link|kill)"
    r"|for writing|operation not permitted|\bkill\b|\.sock\b|signal",
    re.IGNORECASE,
)


def read_denied(output: str) -> bool:
    """Whether a "Permission denied" in `output` is a failed read (the capability would help),
    not a refused write, signal or socket connect (it would not)."""
    return any(
        "permission denied" in line.lower() and not _WRITE_DENIED.search(line)
        for line in output.splitlines()
    )


def capability_bounded(cap: int, status: Path = Path("/proc/self/status")) -> bool:
    """Whether this process may still hold `cap` (it is in the bounding set)."""
    try:
        for line in status.read_text().splitlines():
            if line.startswith("CapBnd:"):
                return bool(int(line.split()[1], 16) >> cap & 1)
    except (OSError, ValueError, IndexError):
        pass
    return False


def group_ids(root: Path, names: tuple[str, ...]) -> list[int]:
    """Ids of the named groups in the host's /etc/group (missing ones are left out)."""
    found: dict[str, int] = {}
    with contextlib.suppress(OSError):
        for line in (root / "etc/group").read_text(errors="replace").splitlines():
            fields = line.split(":")
            if len(fields) >= 3 and fields[2].isdigit():
                found[fields[0]] = int(fields[2])
    return [found[n] for n in names if n in found]


def resolve_docker_host(url: str | None) -> str | None:
    """`tcp://name:port` with the name resolved here: inside the chroot the host's resolv.conf
    applies, which does not know the compose service names."""
    if not url:
        return None
    parts = urlsplit(url)
    if parts.scheme not in ("tcp", "http", "https") or not parts.hostname:
        return url
    try:
        info = socket.getaddrinfo(parts.hostname, parts.port or 2375, type=socket.SOCK_STREAM)
    except OSError:
        return url
    address = str(info[0][4][0])
    host = f"[{address}]" if ":" in address else address
    return f"{parts.scheme}://{host}:{parts.port or 2375}"


@dataclass
class ShellResult:
    exit_code: int | None
    """None when the command was stopped."""
    output: str
    """stdout and stderr as printed (head + tail kept, with a line saying how much was cut, when
    the run was capped)."""
    duration_s: float
    stopped: str | None = None
    """'timeout' or 'output limit' when the command was stopped early."""
    output_bytes: int = 0
    note: str | None = None

    @property
    def ok(self) -> bool:
        return self.stopped is None and self.exit_code == 0

    def text(self) -> str:
        """What the model reads."""
        body, footer = self.parts()
        return "\n".join(p for p in (body.rstrip("\n"), footer) if p)

    def parts(self) -> tuple[str, str]:
        """What the model reads in two parts: the output as printed (its last newline too, so a
        kept copy read back through stdin ends like the original), and the lines about it (the
        exit code or why it was stopped, a note)."""
        body = self.output if self.output.strip() else "(no output)"
        if self.stopped == "timeout":
            status = (
                f"stopped after {self.duration_s:.0f}s (time limit); above is what it printed "
                "until then. A longer timeout_s or a narrower command may finish."
            )
        elif self.stopped:
            status = f"stopped after {human(self.output_bytes)} of output; narrow the command"
        else:
            status = f"exit code {self.exit_code}, {self.duration_s:.1f}s"
        return body, "\n".join(p for p in (f"[{status}]", self.note) if p)


@dataclass(frozen=True)
class ScriptRun:
    """One run of a script. A run the sandbox itself could not carry out has `failure`."""

    exit_code: int | None
    """None when the process was stopped (timeout, output limit) or never started."""
    output: str
    """stdout and stderr merged, all of it."""
    output_bytes: int
    timed_out: bool
    duration_s: float
    failure: str | None = None
    """The sandbox's own error: the shell needs Linux, missing host tools, no shebang, the
    interpreter cannot be started, the output went over the limit."""


def shebang_argv(script: str, script_path: str) -> list[str]:
    """`#!/usr/bin/env python3` -> [/usr/bin/env, python3, script_path]. As Linux reads a
    shebang: the interpreter, then at most one argument (the rest of the line, trimmed)."""
    first = script.split("\n", 1)[0].rstrip("\r")
    if not first.startswith("#!"):
        raise ValueError("the script must start with a shebang line such as #!/bin/bash")
    parts = first[2:].strip().split(None, 1)
    if not parts:
        raise ValueError("the shebang line names no interpreter (e.g. #!/bin/bash)")
    return [parts[0], *parts[1:], script_path]


class HostShell:
    def __init__(self, root: Path, *, docker_host: str | None = None, uid: int = SANDBOX_UID):
        self.root = root
        self.docker_host = docker_host
        self.uid = uid

    @property
    def available(self) -> bool:
        return os.name == "posix" and shutil.which("bash") is not None

    @property
    def isolated(self) -> bool:
        """True when commands really run chrooted as the sandbox user (we are root)."""
        return os.name == "posix" and os.geteuid() == 0

    @property
    def read_all(self) -> bool:
        """The sandbox keeps CAP_DAC_READ_SEARCH: root-only files are readable."""
        return self.isolated and capability_bounded(CAP_DAC_READ_SEARCH)

    def missing_tools(self) -> list[str]:
        """Host programs the isolation needs that the host root does not have."""
        dirs = SEARCH_PATH.split(":")
        return [
            name
            for name in HOST_TOOLS
            if not any(os.access(self.root / d.lstrip("/") / name, os.X_OK) for d in dirs)
        ]

    def environment(self) -> dict[str, str]:
        env = {
            "PATH": SEARCH_PATH,
            "LANG": "C.UTF-8",
            "HOME": "/",
            "TERM": "dumb",
            "PAGER": "cat",
            "SYSTEMD_PAGER": "",
            "SYSTEMD_COLORS": "0",
        }
        docker = resolve_docker_host(self.docker_host) if self.isolated else self.docker_host
        if docker:
            env["DOCKER_HOST"] = docker
        return env

    def isolation(self, timeout_s: float, env: dict[str, str] | None = None) -> list[str]:
        """The command line up to the program that is run: chroot into the host root, the
        limits, the low priority and the unprivileged user. With `env` the environment is set
        by `env -i` arguments (the `bash -c` path); without it the program keeps the
        environment of the process that starts it, which chroot, prlimit, nice, ionice and
        setpriv all pass on (the script path: nothing secret is ever in an argument)."""
        caps = "-all,+dac_read_search" if self.read_all else "-all"
        gids = [] if self.read_all else group_ids(self.root, LOG_GROUPS)
        groups = [f"--groups={','.join(map(str, gids))}"] if gids else ["--clear-groups"]
        return [
            shutil.which("chroot") or "/usr/sbin/chroot",
            str(self.root),
            *(["/usr/bin/env", "-i", *(f"{k}={v}" for k, v in env.items())] if env else []),
            "prlimit",
            f"--cpu={max(int(timeout_s) + 5, 10)}",
            f"--as={ADDRESS_SPACE}",
            "--fsize=0",
            "--core=0",
            "--nofile=1024",
            "--nproc=512",
            "--",
            "nice",
            "-n",
            "19",
            "ionice",
            "-c",
            "2",
            "-n",
            "7",
            "setpriv",
            f"--reuid={self.uid}",
            f"--regid={self.uid}",
            *groups,
            f"--inh-caps={caps}",
            f"--ambient-caps={caps}",
            f"--bounding-set={caps}",
            "--no-new-privs",
            "--",
        ]

    def argv(self, command: str, timeout_s: float) -> list[str]:
        if not self.isolated:
            return ["bash", "-c", command]
        return [*self.isolation(timeout_s, self.environment()), "bash", "-c", command]

    async def run(
        self,
        command: str,
        *,
        timeout_s: float,
        max_chars: int | None = None,
        stdin: bytes | None = None,
    ) -> ShellResult:
        """Run `command` with bash; stdout and stderr merged, at most `timeout_s` seconds, `stdin`
        fed to it (else /dev/null). `max_chars`: keep only a head and a tail of that many
        characters (the GPU meters); None keeps it all. Cancelling the call kills the command."""
        if not self.available:
            return ShellResult(None, "the shell needs Linux with bash", 0.0, stopped="error")
        if self.isolated and (missing := self.missing_tools()):
            return ShellResult(
                None,
                f"the host lacks {', '.join(missing)} (util-linux/coreutils), which the "
                "read-only sandbox needs",
                0.0,
                stopped="error",
            )
        env = {"PATH": SEARCH_PATH} if self.isolated else self.environment()
        result = await run_process(
            self.argv(command, timeout_s), env, timeout_s, max_chars, stdin=stdin
        )
        if self.isolated and not self.read_all and read_denied(result.output):
            result.note = CAP_NOTE
        return result

    async def run_script(self, script: str, env: dict[str, str], timeout_s: float) -> ScriptRun:
        """Run `script` (text with a shebang line) in the same sandbox as `run`. The text goes
        to the interpreter through a pipe (`/proc/self/fd/N`, N the pipe's number in the child),
        stdin stays /dev/null, so a command that reads stdin cannot eat the script. `env` is
        added to the shell's usual environment and goes only through the process environment,
        never into an argument (`ps` shows arguments to every user). Everything printed is kept
        (stdout and stderr merged), up to MAX_STREAM_BYTES. Cancelling the call kills the
        process group."""
        started = time.monotonic()

        def failed(text: str) -> ScriptRun:
            return ScriptRun(None, "", 0, False, round(time.monotonic() - started, 2), text)

        if os.name != "posix":
            return failed("the shell needs Linux")
        if self.isolated and (missing := self.missing_tools()):
            return failed(
                f"the host lacks {', '.join(missing)} (util-linux/coreutils), which the "
                "read-only sandbox needs"
            )
        read_end, write_end = os.pipe()
        try:
            interpreter = shebang_argv(script, f"/proc/self/fd/{read_end}")
            argv = [*self.isolation(timeout_s), *interpreter] if self.isolated else interpreter
            proc = await asyncio.create_subprocess_exec(
                *argv,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                env={**self.environment(), **env},
                pass_fds=(read_end,),
                start_new_session=True,  # see run_process
            )
        except (ValueError, OSError) as exc:
            os.close(write_end)
            return failed(str(exc))
        except BaseException:
            os.close(write_end)
            raise
        finally:
            os.close(read_end)
        assert proc.stdout is not None
        output = bytearray()
        total = 0
        timed_out, failure = False, None
        try:
            # The text is written in the background and the pipe closed after it (a script
            # that never reads it, or dies, just ends the write).
            writer, _ = await asyncio.get_running_loop().connect_write_pipe(
                asyncio.Protocol, os.fdopen(write_end, "wb", buffering=0)
            )
            writer.write(script.encode())
            writer.close()
            async with asyncio.timeout(timeout_s):
                while chunk := await proc.stdout.read(STREAM_CHUNK):
                    output += chunk
                    total += len(chunk)
                    if total > MAX_STREAM_BYTES:
                        failure = f"output over {MAX_STREAM_BYTES >> 20} MiB"
                        break
                if failure is None:
                    await proc.wait()
        except TimeoutError:
            timed_out = True
        finally:
            await kill_group(proc)
        return ScriptRun(
            exit_code=None if timed_out or failure else proc.returncode,
            output=output.decode(errors="replace"),
            output_bytes=total,
            timed_out=timed_out,
            duration_s=round(time.monotonic() - started, 2),
            failure=failure,
        )


async def _feed(proc: asyncio.subprocess.Process, data: bytes) -> None:
    """Write `data` to the stdin of `proc` and close it."""
    assert proc.stdin is not None
    with contextlib.suppress(BrokenPipeError, ConnectionResetError):
        proc.stdin.write(data)
        await proc.stdin.drain()
    proc.stdin.close()


async def kill_group(proc: asyncio.subprocess.Process) -> None:
    """Kill the process group of `proc` if it still runs and reap it."""
    if proc.returncode is None:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
        with contextlib.suppress(Exception):
            await asyncio.wait_for(proc.wait(), 5)


async def run_process(
    argv: list[str],
    env: dict[str, str],
    timeout_s: float,
    max_chars: int | None = None,
    *,
    stdin: bytes | None = None,
) -> ShellResult:
    """Run `argv` in its own process group, stdout and stderr merged, at most `timeout_s`
    seconds; the whole group is killed on timeout or cancellation. `max_chars`: keep a head and
    a tail of that size; None: keep everything (up to MAX_STREAM_BYTES, where it is stopped).
    `stdin` is written to the process's stdin (a command that does not read it all just ends
    the write); without it stdin is /dev/null."""
    started = time.monotonic()
    if max_chars is None:
        sink = HeadTail(MAX_STREAM_BYTES + STREAM_CHUNK, 0)
    else:
        sink = HeadTail(max_chars * 35 // 100, max_chars * 65 // 100)
    proc = await asyncio.create_subprocess_exec(
        *argv,
        stdin=asyncio.subprocess.DEVNULL if stdin is None else asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        env=env,
        # Its own session, so its own process group (killpg below). Not `process_group=0`:
        # uvloop, which uvicorn uses in the image, rejects that argument.
        start_new_session=True,
    )
    assert proc.stdout is not None
    feeder = None if stdin is None else asyncio.create_task(_feed(proc, stdin))
    stopped: str | None = None
    try:
        async with asyncio.timeout(timeout_s):
            while chunk := await proc.stdout.read(STREAM_CHUNK):
                sink.feed(chunk)
                if sink.total > MAX_STREAM_BYTES:
                    stopped = "output limit"
                    break
            if stopped is None:
                await proc.wait()
    except TimeoutError:
        stopped = "timeout"
    finally:
        if feeder is not None:
            feeder.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await feeder
        await kill_group(proc)
    return ShellResult(
        exit_code=None if stopped else proc.returncode,
        output=sink.render(),
        duration_s=round(time.monotonic() - started, 2),
        stopped=stopped,
        output_bytes=sink.total,
    )
