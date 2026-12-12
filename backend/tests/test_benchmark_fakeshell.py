"""The fake server's shell: pipelines, substitutions, loops and the invented world."""

from __future__ import annotations

import pytest

from ai_server_monitor.benchmarks.fakeshell import FakeShell, World


@pytest.fixture(scope="module")
def world() -> World:
    return World.load()


async def run(world: World, command: str) -> tuple[str, int]:
    result = await FakeShell(world).run(command, timeout_s=5, max_chars=8000)
    return result.output, result.exit_code


async def test_world_is_loaded_and_invented(world: World) -> None:
    assert world.host == "quartz-lab"
    assert {"docker", "df", "free", "journalctl"} <= set(world.programs)
    assert world.host_files()["etc/hostname"] == "quartz-lab\n"


async def test_program_answers_from_the_world_with_most_matching_args(world: World) -> None:
    out, code = await run(world, "docker ps")
    assert "marble-queue" in out and "harbor-sync" not in out
    out, _ = await run(world, "docker ps -a")
    assert "harbor-sync" in out
    out, _ = await run(world, "docker ps -a --format '{{.Names}}'")
    assert out.splitlines() == [
        "lantern-proxy",
        "orchard-db",
        "marble-queue",
        "pebble-cache",
        "kite-web",
        "harbor-sync",
    ]
    assert code == 0


async def test_unknown_program_and_unknown_arguments_fail_like_bash(world: World) -> None:
    out, code = await run(world, "frobnicate --now")
    assert (out, code) == ("bash: frobnicate: command not found\n", 127)
    out, code = await run(world, "docker volume ls")
    assert "has no answer for: volume ls" in out and code == 1


async def test_pipes_and_text_tools(world: World) -> None:
    names = "docker ps -a --format '{{.Names}}'"
    out, _ = await run(world, f"{names} | grep -v kite | sort | head -n 2")
    assert out == "harbor-sync\nlantern-proxy\n"
    out, _ = await run(world, "docker ps | wc -l")
    assert out == "6\n"
    out, _ = await run(world, "df -h | awk '{print $5, $6}' | tail -n 2")
    assert out == "0% /dev/shm\n62% /var/lib/docker\n" or out.endswith("/dev/shm\n")
    out, code = await run(world, "docker ps | grep -c nothing-here")
    assert (out, code) == ("0\n", 1)


async def test_sort_uniq_cut_and_grep_flags(world: World) -> None:
    out, _ = await run(world, "echo 'b\na\nb' | sort | uniq -c")
    assert [line.split() for line in out.splitlines()] == [["1", "a"], ["2", "b"]]
    out, _ = await run(world, "echo 'x:y:z' | cut -d: -f2,3")
    assert out == "y:z\n"
    out, _ = await run(world, "cat /var/log/orchard/postgres.log | grep -n HINT | head -1")
    assert out.startswith("3:")
    out, _ = await run(world, "echo 'Alpha beta' | grep -io 'ALPHA'")
    assert out == "Alpha\n"
    out, _ = await run(world, "echo 'abc' | grep -F 'a.c'")
    assert out == ""
    out, _ = await run(world, "echo 3 10 2 | tr ' ' '\\n' | sort -n")
    assert "command not found" in out


async def test_command_substitution_and_variables(world: World) -> None:
    out, _ = await run(world, "echo host is $(hostname)")
    assert out == "host is quartz-lab\n"
    out, _ = await run(world, "echo \"names: $(docker ps --format '{{.Names}}' | head -n 2)\"")
    assert out == "names: lantern-proxy\norchard-db\n"
    out, _ = await run(world, "X=5; echo value=$X `hostname` ${USER}")
    assert out == "value=5 quartz-lab root\n"
    out, _ = await run(world, "echo '$HOME'")
    assert out == "$HOME\n"


async def test_for_loop_over_a_substitution(world: World) -> None:
    out, _ = await run(
        world,
        "for c in $(docker ps --format '{{.Names}}'); do echo \"== $c\"; "
        "docker logs $c 2>&1 | tail -n 1; done",
    )
    lines = out.splitlines()
    assert lines[0] == "== lantern-proxy"
    assert "== marble-queue" in lines
    assert any("permission denied" in line for line in lines)


async def test_and_or_and_semicolons(world: World) -> None:
    out, _ = await run(world, "false && echo no; true || echo no; false || echo yes")
    assert out == "yes\n"
    out, code = await run(world, "echo a; false")
    assert (out, code) == ("a\n", 1)


async def test_redirects_to_dev_null_are_ignored_and_writes_are_refused(world: World) -> None:
    out, code = await run(world, "docker ps 2>/dev/null | head -n 1")
    assert out.startswith("CONTAINER ID") and code == 0
    out, code = await run(world, "echo hi > /tmp/x")
    assert "Read-only file system" in out and code == 1
    out, _ = await run(world, "docker restart marble-queue")
    assert "permission denied" in out


async def test_files_and_ls(world: World) -> None:
    out, _ = await run(world, "cat /srv/queue/README")
    assert "uid 2100" in out
    out, code = await run(world, "cat /etc/nothing")
    assert "No such file" in out and code == 1
    out, _ = await run(world, "ls /var/log")
    assert out == "orchard\n"
    out, code = await run(world, "ls /nowhere")
    assert code == 2


async def test_unsupported_syntax_and_broken_lines_say_so(world: World) -> None:
    out, code = await run(world, "while true; do echo x; done")
    assert "not supported here" in out and code == 2
    out, code = await run(world, "echo 'unterminated")
    assert code == 2 and out.startswith("bash: ")
    out, code = await run(world, "echo $(echo")
    assert code == 2
    out, code = await run(world, "for x in a b")
    assert "syntax error" in out
    out, code = await run(world, "awk '{ sum += $1 } END { print sum }' /etc/hostname")
    assert "only `{print" in out


async def test_long_output_keeps_head_and_tail(world: World) -> None:
    shell = FakeShell(world)
    result = await shell.run("cat /var/log/orchard/postgres.log", timeout_s=5, max_chars=200)
    assert "lines cut" in result.output and result.output_bytes > 200
    assert shell.commands == ["cat /var/log/orchard/postgres.log"]


async def test_date_hostname_and_friends(world: World) -> None:
    out, _ = await run(world, "date; hostname; whoami; pwd; uname -r; id")
    assert "2026" in out and "quartz-lab" in out and "6.1.0" in out and "uid=0" in out
    out, _ = await run(world, "head -2 /etc/os-release | wc -l; wc -c /etc/hostname")
    assert out.splitlines()[0] == "2"


async def test_a_check_script_is_not_run_and_fails_like_the_sandbox(world: World) -> None:
    shell = FakeShell(world)
    ran = await shell.run_script("#!/bin/sh\necho 'OK - fine'\n", {"A": "1"}, 5)
    assert (ran.exit_code, ran.output, ran.timed_out) == (None, "", False)
    assert ran.failure == "the benchmark's invented server runs no scripts"
    assert shell.commands == []
