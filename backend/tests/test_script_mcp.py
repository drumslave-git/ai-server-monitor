"""The `mcp` command of check scripts: per-run tokens, the endpoint's refusals and the bash
function end to end (a real bash child calling a live server)."""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from ai_server_monitor.config import Settings
from ai_server_monitor.jobs.script_mcp import (
    BASH_FUNCTION,
    ENV_FUNCTION,
    PATH,
    McpAccess,
    RunTokens,
    endpoint,
    router,
    tokens,
)

from .live_server import live_server

linux_only = pytest.mark.skipif(os.name != "posix", reason="runs real bash")

SERVER = {
    "name": "arr",
    "url": "http://127.0.0.1:1/mcp",
    "tool_filter": ["list_queue", "remove_item", "forced_read", "boom"],
    "tool_overrides": [{"name": "forced_read", "kind": "read"}],
}


class FakeDomains:
    async def tools(self, servers: list[str]) -> list[dict[str, Any]]:
        assert servers == ["arr"]
        return [
            {"tool": "list_queue", "read_only": True},
            {"tool": "remove_item", "read_only": False},
            {"tool": "forced_read", "read_only": None},
            {"tool": "boom", "read_only": True},
        ]


class FakeMcp:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any], str]] = []

    async def call(self, server: str, tool: str, arguments: dict[str, Any], *, source: str) -> Any:
        self.calls.append((server, tool, arguments, source))
        if tool == "boom":
            raise RuntimeError("the server said no")
        return {"items": [{"title": "Ünï", "n": len(arguments)}]}


def make_app(servers: list[dict[str, Any]] | None = None) -> tuple[FastAPI, FakeMcp]:
    app = FastAPI()
    app.include_router(router)
    fake = FakeMcp()
    settings = Settings(mcp={"servers": [SERVER] if servers is None else servers})
    app.state.ctx = SimpleNamespace(settings=settings, domains=FakeDomains(), mcp=fake)
    return app, fake


def client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


def test_tokens_are_valid_only_while_their_run_runs() -> None:
    registry = RunTokens()
    with registry.grant(8080) as one, registry.grant(8080) as two:
        assert one.token != two.token and len(one.token) >= 32
        assert one.url == "http://127.0.0.1:8080/api/script-mcp" == endpoint(8080)
        assert registry.valid(one.token) and registry.valid(two.token)
        assert not registry.valid("") and not registry.valid("guess")
    assert not registry.valid(one.token) and not registry.valid(two.token)
    with pytest.raises(RuntimeError), registry.grant(1) as three:
        raise RuntimeError("the run failed")
    assert not registry.valid(three.token)


def test_a_failed_run_still_revokes() -> None:
    registry = RunTokens()
    seen = []
    try:
        with registry.grant(1) as access:
            seen.append(access.token)
            raise KeyboardInterrupt
    except KeyboardInterrupt:
        pass
    assert not registry.valid(seen[0])


def test_environment_exports_the_function_and_the_endpoint() -> None:
    access = McpAccess("http://127.0.0.1:9/api/script-mcp", "tok")
    env = access.environment()
    assert env == {
        "ASM_MCP_URL": access.url,
        "ASM_MCP_TOKEN": "tok",
        ENV_FUNCTION: BASH_FUNCTION,
    }
    assert ENV_FUNCTION == "BASH_FUNC_mcp%%" and BASH_FUNCTION.startswith("() {")
    # the token reaches curl on its stdin only
    assert "-H @-" in BASH_FUNCTION and "ASM_MCP_TOKEN" in BASH_FUNCTION
    assert "curl -H" not in BASH_FUNCTION and "Bearer $" not in BASH_FUNCTION


async def post(
    app: FastAPI, server: str, tool: str, token: str | None, body: bytes = b"{}"
) -> httpx.Response:
    headers = {} if token is None else {"Authorization": f"Bearer {token}"}
    async with client(app) as http:
        return await http.post(f"{PATH}/{server}/{tool}", content=body, headers=headers)


async def test_success_returns_the_result_as_json_and_audits_the_source() -> None:
    app, fake = make_app()
    with tokens.grant(1) as access:
        reply = await post(app, "arr", "list_queue", access.token, b'{"page": 2}')
        empty = await post(app, "arr", "list_queue", access.token, b"")
        forced = await post(app, "arr", "forced_read", access.token)
    assert reply.status_code == 200 and reply.headers["content-type"] == "application/json"
    assert reply.json() == {"items": [{"title": "Ünï", "n": 1}]}
    assert "Ünï" in reply.text  # not \u-escaped: the script prints what it gets
    assert empty.status_code == 200 and forced.status_code == 200
    assert fake.calls[0] == ("arr", "list_queue", {"page": 2}, "script")
    assert fake.calls[1][2] == {} and fake.calls[2][1] == "forced_read"


@pytest.mark.parametrize("token", [None, "", "guess", "Bearer"])
async def test_a_bad_or_missing_token_is_refused_before_anything_else(token: str | None) -> None:
    app, fake = make_app()
    reply = await post(app, "arr", "list_queue", token)
    assert reply.status_code == 403 and "token is not valid" in reply.text
    assert reply.headers["content-type"].startswith("text/plain") and not fake.calls


async def test_a_revoked_token_and_other_schemes_are_refused() -> None:
    app, fake = make_app()
    with tokens.grant(1) as access:
        async with client(app) as http:
            basic = await http.post(
                f"{PATH}/arr/list_queue", headers={"Authorization": f"Basic {access.token}"}
            )
            lower = await http.post(
                f"{PATH}/arr/list_queue", headers={"Authorization": f"bearer {access.token}"}
            )
    assert basic.status_code == 403 and lower.status_code == 200
    gone = await post(app, "arr", "list_queue", access.token)
    assert gone.status_code == 403 and len(fake.calls) == 1


@pytest.mark.parametrize(
    ("server", "tool", "message"),
    [
        ("nope", "list_queue", "no enabled MCP server named 'nope'"),
        ("arr", "unchosen", "is not one of the tools chosen"),
        ("arr", "remove_item", "changes things; scripts may only call read tools"),
    ],
)
async def test_tools_that_are_off_unchosen_or_writes_are_refused(
    server: str, tool: str, message: str
) -> None:
    app, fake = make_app()
    with tokens.grant(1) as access:
        reply = await post(app, server, tool, access.token)
    assert reply.status_code == 403 and message in reply.text and reply.text.startswith("mcp: ")
    assert not fake.calls


async def test_a_disabled_server_is_refused() -> None:
    app, fake = make_app([{**SERVER, "enabled": False}])
    with tokens.grant(1) as access:
        reply = await post(app, "arr", "list_queue", access.token)
    assert reply.status_code == 403 and "no enabled MCP server" in reply.text and not fake.calls


@pytest.mark.parametrize("body", [b"{not json", b"[1, 2]", b'"text"', b"7"])
async def test_arguments_must_be_a_json_object(body: bytes) -> None:
    app, fake = make_app()
    with tokens.grant(1) as access:
        reply = await post(app, "arr", "list_queue", access.token, body)
    assert reply.status_code == 400 and reply.text.startswith("mcp: the arguments")
    assert not fake.calls


async def test_a_failing_server_is_a_502_with_its_text() -> None:
    app, fake = make_app()
    with tokens.grant(1) as access:
        reply = await post(app, "arr", "boom", access.token)
    assert reply.status_code == 502 and reply.text == "mcp: the server said no\n"
    assert len(fake.calls) == 1


def bash_env(access: McpAccess, **extra: str) -> dict[str, str]:
    return {
        "PATH": os.environ["PATH"],
        "HOME": "/nonexistent",
        **access.environment(),
        **extra,
    }


def watch_cmdlines(secret: str, stop: threading.Event, seen: list[str]) -> threading.Thread:
    """Polls /proc for the command line of every process until `stop`."""

    def poll() -> None:
        while not stop.is_set():
            for entry in Path("/proc").iterdir():
                if entry.name.isdigit():
                    try:
                        raw = (entry / "cmdline").read_bytes()
                    except OSError:
                        continue
                    if secret.encode() in raw:
                        seen.append(raw.replace(b"\0", b" ").decode(errors="replace"))
            stop.wait(0.002)

    thread = threading.Thread(target=poll, daemon=True)
    thread.start()
    return thread


@linux_only
@pytest.mark.skipif(shutil.which("curl") is None, reason="needs curl")
def test_the_function_end_to_end_with_a_real_bash_and_a_live_server() -> None:
    app, fake = make_app()
    with live_server(app) as base, tokens.grant(int(base.rsplit(":", 1)[1])) as access:
        stop, seen = threading.Event(), []
        watcher = watch_cmdlines(access.token, stop, seen)
        script = "\n".join(
            [
                r"""run() { "$@"; local rc=$?; echo; echo "rc=$rc"; }""",
                r"""run mcp arr list_queue '{"page": 3}'""",
                "run mcp arr remove_item",
                "run mcp arr boom",
                "run mcp arr",
            ]
        )
        done = subprocess.run(
            ["bash", "-c", script],
            env=bash_env(access),
            capture_output=True,
            text=True,
            timeout=60,
        )
        stop.set()
        watcher.join(5)
    lines = [line for line in done.stdout.splitlines() if line]
    assert lines[0] == '{"items": [{"title": "Ünï", "n": 1}]}', done
    assert lines[1] == "rc=0"
    assert "changes things; scripts may only call read tools" in lines[2]
    assert lines[3] == "rc=22"  # an HTTP error: 22, as curl's own --fail
    assert "the server said no" in lines[4] and lines[5] == "rc=22"
    assert lines[6] == "rc=2" and "usage: mcp <server> <tool>" in done.stderr
    assert fake.calls[0] == ("arr", "list_queue", {"page": 3}, "script")
    assert access.token not in done.stdout + done.stderr
    assert seen == [], f"the token was in a command line: {seen}"


@linux_only
def test_without_curl_the_function_says_so_and_returns_3(tmp_path: Path) -> None:
    bash = shutil.which("bash")
    assert bash is not None
    access = McpAccess("http://127.0.0.1:1/api/script-mcp", "tok-123456")
    env = bash_env(access, PATH=str(tmp_path))  # an empty directory: no curl, no anything
    done = subprocess.run(
        [bash, "-c", 'mcp arr list_queue; echo "rc=$?"'],
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert done.stdout == "rc=3\n" and done.stderr == "mcp: the host has no curl\n"


def test_the_function_needs_no_option_of_a_recent_curl() -> None:
    # --fail-with-body is curl 7.76 (2021): Ubuntu 20.04 and Debian 11 hosts have older ones
    assert "--fail-with-body" not in BASH_FUNCTION and "-w '\\n%{http_code}'" in BASH_FUNCTION


@linux_only
@pytest.mark.skipif(shutil.which("curl") is None, reason="needs curl")
def test_when_the_monitor_cannot_be_reached_the_function_returns_curls_code() -> None:
    access = McpAccess("http://127.0.0.1:1/api/script-mcp", "tok-123456")
    done = subprocess.run(
        ["bash", "-c", 'mcp arr list_queue; echo "rc=$?"'],
        env=bash_env(access),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert done.stdout == "rc=7\n", done  # curl: could not connect; nothing on stdout
    assert "tok-123456" not in done.stdout + done.stderr


@linux_only
def test_the_function_and_the_variables_reach_a_child_bash() -> None:
    access = McpAccess("http://127.0.0.1:1/api/script-mcp", "tok-123456")
    done = subprocess.run(
        ["bash", "-c", "type mcp | head -1; env | grep -c '^ASM_MCP_TOKEN='"],
        env=bash_env(access),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert done.stdout.splitlines() == ["mcp is a function", "1"]
