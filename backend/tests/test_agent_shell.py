"""The `bash` tool's sandbox runner. The isolated (root) path is measured in a deployment-like
container (docs/DESIGN.md, "Security boundaries"); here: its command line, and real bash runs."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest

from ai_server_monitor.agent import shell as shell_module
from ai_server_monitor.agent.shell import (
    CAP_NOTE,
    SANDBOX_UID,
    HostShell,
    ShellResult,
    capability_bounded,
    group_ids,
    resolve_docker_host,
)

linux_only = pytest.mark.skipif(os.name != "posix", reason="runs real bash")


def host_root(tmp_path: Path) -> Path:
    (tmp_path / "etc").mkdir()
    (tmp_path / "etc/group").write_text("root:x:0:\nadm:x:4:syslog\nsystemd-journal:x:999:\n")
    for name in ("env", "bash", "prlimit", "nice", "ionice", "setpriv"):
        binary = tmp_path / "usr/bin" / name
        binary.parent.mkdir(parents=True, exist_ok=True)
        binary.write_text("#!/bin/sh\n")
        binary.chmod(0o755)
    return tmp_path


def alive(pid: int) -> bool:
    """Running (a zombie nobody reaped counts as gone)."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return False
    return stat.rsplit(")", 1)[1].split()[0] != "Z"


def isolated(monkeypatch: pytest.MonkeyPatch, *, read_all: bool) -> None:
    monkeypatch.setattr(HostShell, "isolated", property(lambda self: True))
    monkeypatch.setattr(HostShell, "read_all", property(lambda self: read_all))


def test_isolated_command_line_keeps_only_dac_read_search(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = host_root(tmp_path)
    isolated(monkeypatch, read_all=True)
    argv = HostShell(root, docker_host="tcp://10.1.2.3:2375").argv("df -h | head", 30)
    assert argv[1] == str(root) and argv[2:4] == ["/usr/bin/env", "-i"]
    assert "DOCKER_HOST=tcp://10.1.2.3:2375" in argv and "PATH=" in " ".join(argv)
    assert argv[argv.index("prlimit") + 1] == "--cpu=35" and "--fsize=0" in argv
    setpriv = argv[argv.index("setpriv") :]
    assert f"--reuid={SANDBOX_UID}" in setpriv and f"--regid={SANDBOX_UID}" in setpriv
    assert "--clear-groups" in setpriv and "--no-new-privs" in setpriv
    for flag in ("--inh-caps", "--ambient-caps", "--bounding-set"):
        assert f"{flag}=-all,+dac_read_search" in setpriv
    assert argv[-3:] == ["bash", "-c", "df -h | head"]


def test_without_the_capability_it_is_a_plain_user_with_the_log_groups(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = host_root(tmp_path)
    isolated(monkeypatch, read_all=False)
    argv = HostShell(root).argv("ls", 300)
    assert "--groups=4,999" in argv and "--clear-groups" not in argv
    assert "--ambient-caps=-all" in argv and "--bounding-set=-all" in argv
    assert not [a for a in argv if "dac_read_search" in a]
    assert HostShell(root).missing_tools() == []
    (root / "usr/bin/setpriv").unlink()
    assert HostShell(root).missing_tools() == ["setpriv"]


def test_capability_and_group_lookups(tmp_path: Path) -> None:
    status = tmp_path / "status"
    status.write_text("Name:\tpython\nCapBnd:\t00000000a80425fb\n")
    assert not capability_bounded(2, status)  # Docker's default set: no DAC_READ_SEARCH
    status.write_text("CapBnd:\t00000000a80425ff\n")
    assert capability_bounded(2, status)
    assert not capability_bounded(2, tmp_path / "missing")
    assert group_ids(host_root(tmp_path), ("systemd-journal", "nope", "adm")) == [999, 4]


def test_docker_host_names_are_resolved_for_the_chroot() -> None:
    assert resolve_docker_host(None) is None
    assert resolve_docker_host("unix:///var/run/docker.sock") == "unix:///var/run/docker.sock"
    resolved = resolve_docker_host("tcp://localhost:2375")
    assert resolved in ("tcp://127.0.0.1:2375", "tcp://[::1]:2375")
    assert resolve_docker_host("tcp://no-such-host.invalid:2375") == (
        "tcp://no-such-host.invalid:2375"
    )


def test_result_text_says_how_it_ended() -> None:
    assert ShellResult(0, "hi\n", 0.25).text() == "hi\n[exit code 0, 0.2s]"
    assert "(no output)" in ShellResult(1, "", 0.1).text()
    stopped = ShellResult(None, "partial", 30.0, stopped="timeout").text()
    assert "stopped after 30s" in stopped and "timeout_s" in stopped
    noted = ShellResult(1, "du: Permission denied", 1.0, note=CAP_NOTE).text()
    assert noted.endswith(CAP_NOTE) and "cap_add: [DAC_READ_SEARCH]" in noted


# --------------------------------------------------------------------------- real bash (Linux)


@linux_only
async def test_probe_real_bash_pipes_exit_codes_and_merged_stderr(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    result = await shell.run(
        "printf 'b\\na\\n' | sort; echo oops >&2; (exit 3)", timeout_s=10, max_chars=1000
    )
    assert result.exit_code == 3 and result.stopped is None
    assert result.output.splitlines() == ["a", "b", "oops"]
    assert "exit code 3" in result.text() and result.note is None


@linux_only
async def test_probe_stdin_reaches_the_command_whole(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    result = await shell.run("sort", timeout_s=10, stdin=b"b\na\n")
    assert result.exit_code == 0 and result.output.splitlines() == ["a", "b"]
    counted = await shell.run("wc -c", timeout_s=10, stdin=b"x" * 1_000_000)
    assert counted.output.strip() == "1000000"
    # a command that does not read its stdin just ends: the write stops, nothing hangs
    ignored = await shell.run("echo done", timeout_s=10, stdin=b"y" * 5_000_000)
    assert ignored.exit_code == 0 and ignored.output == "done\n" and ignored.stopped is None
    # without max_chars nothing is cut (the runtime keeps a long output whole)
    long = await shell.run("head -c 300000 /dev/zero | tr '\\0' y", timeout_s=10)
    assert long.output == "y" * 300_000 and long.output_bytes == 300_000


@linux_only
async def test_probe_timeout_kills_the_whole_process_group(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    result = await shell.run("echo started; sleep 30 & sleep 30", timeout_s=0.5, max_chars=1000)
    assert result.stopped == "timeout" and result.exit_code is None
    assert result.output.strip() == "started" and result.duration_s < 10


@linux_only
async def test_probe_long_output_keeps_head_and_tail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    result = await shell.run("seq 1 20000", timeout_s=10, max_chars=1000)
    assert result.exit_code == 0 and result.output_bytes > 1000
    lines = result.output.splitlines()
    assert lines[0] == "1" and lines[-1] == "20000" and "lines cut" in result.output
    monkeypatch.setattr(shell_module, "MAX_STREAM_BYTES", 1000)
    flood = await shell.run("yes", timeout_s=10, max_chars=500)
    assert flood.stopped == "output limit"


@pytest.mark.skipif(os.name != "posix", reason="process groups and uvloop are POSIX only")
def test_processes_run_under_uvloop_as_in_the_image() -> None:
    """The image serves with uvicorn[standard], i.e. uvloop, whose subprocess_exec rejects
    some asyncio arguments (`process_group`): the shell must start and time out there too."""
    uvloop = pytest.importorskip("uvloop")
    env = {"PATH": "/usr/bin:/bin"}

    async def both() -> tuple[ShellResult, ShellResult]:
        done = await shell_module.run_process(["sh", "-c", "echo hi"], env, 10, 1000)
        slow = await shell_module.run_process(["sh", "-c", "sleep 30"], env, 0.5, 1000)
        return done, slow

    done, slow = uvloop.run(both())
    assert done.exit_code == 0 and done.output == "hi\n"
    assert slow.stopped == "timeout" and slow.duration_s < 10


def test_isolated_script_command_line_carries_no_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = host_root(tmp_path)
    isolated(monkeypatch, read_all=True)
    argv = HostShell(root).isolation(30)
    assert argv[1] == str(root) and argv[2] == "prlimit" and "env" not in argv
    assert "--fsize=0" in argv and argv[-1] == "--" and "--no-new-privs" in argv
    # with an environment it is the `bash -c` path's prefix, unchanged
    assert HostShell(root).isolation(30, {"A": "b"})[2:5] == ["/usr/bin/env", "-i", "A=b"]


@linux_only
async def test_run_script_passes_the_environment_not_the_arguments(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    script = "#!/bin/bash\necho \"value=$SECRET_VALUE\"\ntr '\\0' ' ' < /proc/$$/cmdline; echo\n"
    run = await shell.run_script(script, {"SECRET_VALUE": "tok-123456"}, 20)
    assert run.exit_code == 0 and run.failure is None and not run.timed_out
    lines = run.output.splitlines()
    assert lines[0] == "value=tok-123456"
    assert "tok-123456" not in "\n".join(lines[1:])
    assert lines[1].startswith("/bin/bash /proc/self/fd/")


@linux_only
async def test_run_script_big_text_and_stdin_readers(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    padding = "# " + "x" * 100 + "\n"
    script = "#!/bin/bash\n" + padding * 2000 + 'cat\necho "[$(cat | wc -c)]"\necho end\n'
    assert len(script) > 200_000
    run = await shell.run_script(script, {}, 20)
    assert run.exit_code == 0 and run.output == "[0]\nend\n"  # stdin is empty, the text is intact


@linux_only
async def test_run_script_failures(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    none = await shell.run_script("echo hi", {}, 5)
    assert none.exit_code is None and "shebang" in (none.failure or "")
    gone = await shell.run_script("#!/no/such/interpreter\nx", {}, 5)
    assert gone.exit_code is None and gone.failure and not gone.timed_out
    code = await shell.run_script("#!/bin/bash\necho out; echo err >&2; exit 2", {}, 5)
    assert code.exit_code == 2 and code.output == "out\nerr\n" and code.output_bytes == 8


@linux_only
async def test_run_script_timeout_kills_the_whole_group(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    marker = tmp_path / "pid"
    script = f"#!/bin/bash\n(sleep 60 & echo $! > {marker}; wait) &\necho started\nsleep 60\n"
    run = await shell.run_script(script, {}, 1)
    assert run.timed_out and run.exit_code is None and run.output == "started\n"
    assert run.duration_s < 15
    pid = int(marker.read_text())
    await asyncio.sleep(0.3)
    assert not alive(pid)


@linux_only
async def test_run_script_stops_at_the_output_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    monkeypatch.setattr(shell_module, "MAX_STREAM_BYTES", 1 << 20)
    run = await shell.run_script("#!/bin/bash\nyes\n", {}, 30)
    assert run.failure == "output over 1 MiB" and run.exit_code is None and not run.timed_out
    assert run.output_bytes > 1 << 20 and run.duration_s < 15


@linux_only
async def test_run_script_cancellation_kills_and_reraises(tmp_path: Path) -> None:
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    marker = tmp_path / "pid"
    task = asyncio.create_task(
        shell.run_script(f"#!/bin/bash\necho $$ > {marker}\nsleep 60\n", {}, 60)
    )
    for _ in range(100):
        await asyncio.sleep(0.05)
        if marker.exists() and marker.read_text().strip():
            break
    pid = int(marker.read_text())
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.sleep(0.3)
    assert not alive(pid)


@linux_only
def test_run_script_under_uvloop(tmp_path: Path) -> None:
    import uvloop

    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    run = uvloop.run(shell.run_script("#!/bin/bash\necho hi\n", {"A": "1"}, 10))
    assert run.exit_code == 0 and run.output == "hi\n"
    slow = uvloop.run(shell.run_script("#!/bin/bash\nsleep 30\n", {}, 0.5))
    assert slow.timed_out


@linux_only
async def test_isolated_run_script_chain_keeps_secrets_out_of_every_cmdline(
    tmp_path: Path,
) -> None:
    """As root: chroot -> prlimit -> nice -> ionice -> setpriv -> bash. Needs util-linux."""
    shell = HostShell(Path("/"))
    if not shell.isolated or shell.missing_tools():
        pytest.skip("needs root and util-linux (run in a privileged container)")
    script = (
        "#!/bin/bash\n"
        'echo "value=$SECRET_VALUE"\n'
        "ls -l /proc/self/fd | head -5 >/dev/null\n"
        "p=$$; while [ \"$p\" -gt 1 ]; do tr '\\0' ' ' < /proc/$p/cmdline; echo;"
        " p=$(awk '{print $4}' /proc/$p/stat) ; done\n"
    )
    run = await shell.run_script(script, {"SECRET_VALUE": "tok-654321"}, 30)
    assert run.failure is None and run.exit_code == 0, run.output
    assert run.output.splitlines()[0] == "value=tok-654321"
    assert "tok-654321" not in "\n".join(run.output.splitlines()[1:])
    assert "/proc/self/fd/" in run.output


@linux_only
async def test_a_run_that_keeps_everything_stops_at_the_output_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`max_chars=None` (the chat's `bash`: the output is kept whole) is stopped at
    MAX_STREAM_BYTES, not read for ever."""
    shell = HostShell(tmp_path)
    if shell.isolated:
        pytest.skip("as root the shell chroots into the host root")
    monkeypatch.setattr(shell_module, "MAX_STREAM_BYTES", 1 << 20)
    result = await shell.run("yes", timeout_s=10, max_chars=None)
    assert result.stopped == "output limit" and result.output_bytes > 1 << 20
    assert len(result.output) >= 1 << 20  # (kept whole up to there)
