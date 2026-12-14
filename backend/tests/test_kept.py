"""Tool results too big for the model's context are kept whole, not cut (`agent/kept.py`): the
preview the model gets instead, where they are kept (a run's memory, a chat's table, migration
0041), a branch's copies, and the model reading one through `bash` with `stdin: "rN"` (python3
filtering it) or handing it to the worker with `delegate`."""

from __future__ import annotations

import asyncio
import json
import os
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.actions.host_command import HostCommandArgs
from ai_server_monitor.actions.host_command import execute as execute_host_command
from ai_server_monitor.agent.kept import (
    ABOUT_CHARS,
    ChatResults,
    Kept,
    RunResults,
    ToolText,
    about_call,
    fit,
    kept_section,
    one_line,
    preview,
    sample_item,
    shape_line,
    worker_brief,
)
from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.agent.runtime import AgentConfig, AgentTool, run_agent
from ai_server_monitor.agent.safety import REDACTED, Scrubber
from ai_server_monitor.agent.shell import ShellResult
from ai_server_monitor.agent.tools import bash_tool
from ai_server_monitor.chat.store import ChatStore
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.db import Database
from ai_server_monitor.llm.window import result_chars
from ai_server_monitor.mcp_client.actions import McpCallArgs
from ai_server_monitor.mcp_client.actions import execute as execute_mcp_call

from .conftest import CTX, LLM_URL
from .test_chat import FakeLLM, ask, call, make_app, say

SHORT = "[full result: r1]"
"""The shortest header: the id alone."""

# --------------------------------------------------------------------------- keep or preview


async def test_a_result_within_the_share_goes_whole_and_nothing_is_kept() -> None:
    store = RunResults()
    text = await fit("x" * 100, limit=100, store=store, tool="bash", about="ls")
    assert text.text == text.full == "x" * 100 and text.kept is None and text.size == 100
    data = await fit({"a": [1, 2]}, limit=100, store=store, tool="t", about="{}")
    assert data.text == data.full == '{"a":[1,2]}'  # data goes as compact JSON
    assert await store.listing() == []


async def test_a_result_over_the_share_is_kept_whole_and_the_preview_fills_the_share() -> None:
    store = RunResults()
    text = "".join(f"line {n}\n" for n in range(1000))
    fitted = await fit(text, limit=300, store=store, tool="bash", about="seq 0 999")
    assert fitted.kept is not None and fitted.kept.ref == "r1" and fitted.size == len(text)
    assert fitted.full == text and await store.read("r1") == text  # nothing cut
    assert len(fitted.text) == 300
    assert fitted.text.startswith(
        f"[result too big for the context: {len(text):,} chars, 1,000 lines — full result: r1]"
        "\nfirst part:\nline 0\nline 1\n"
    )
    again = await fit(text, limit=300, store=store, tool="bash", about="seq 0 999")
    assert again.kept is not None and again.kept.ref == "r2"  # every result its own id


async def test_bash_output_is_kept_and_its_exit_line_stays_in_the_preview() -> None:
    store = RunResults()
    body, footer = "a" * 1000, "[exit code 0, 0.1s]"
    fitted = await fit(ToolText(body, footer), limit=200, store=store, tool="bash", about="x")
    assert await store.read("r1") == body  # only the output is kept
    assert fitted.text.endswith("a\n" + footer) and len(fitted.text) == 200
    assert fitted.full == f"{body}\n{footer}"  # what the call log stores


async def test_data_is_kept_as_indented_json_and_previewed_with_its_shape_and_a_sample() -> None:
    store = RunResults()
    data = {"total": 300, "items": [{"name": f"svc{n}", "state": "up"} for n in range(300)]}
    fitted = await fit(data, limit=400, store=store, tool="mcp", about="{}")
    kept = await store.read("r1")
    assert kept is not None and json.loads(kept) == data
    assert kept.startswith('{\n  "total": 300,')  # one value a line: sed -n and grep work
    lines = fitted.text.split("\n")
    assert lines[1] == "shape: an object of 2 keys: total (number), items (list of 300 items)"
    assert lines[2] == "sample item (.items[0]):"
    assert json.loads(lines[3]) == {"name": "svc0", "state": "up"}
    assert lines[4] == "first part:" and len(fitted.text) == 400
    assert fitted.full == json.dumps(data, separators=(",", ":"))


async def test_printed_json_is_kept_as_printed_and_previewed_with_its_shape() -> None:
    store = RunResults()
    printed = json.dumps([{"id": n} for n in range(100)])
    fitted = await fit(printed, limit=300, store=store, tool="bash", about="curl")
    assert await store.read("r1") == printed
    assert "\nshape: a list of 100 items\nsample item (.[0]):\n" in fitted.text
    plain = await fit("{not json" + "x" * 500, limit=200, store=store, tool="bash", about="c")
    assert "shape:" not in plain.text and "\nfirst part:\n{not json" in plain.text


async def test_the_kept_text_the_preview_and_the_id_list_are_scrubbed() -> None:
    secret = "sk-live-0123456789abcdef"
    settings = Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "model": "m", "context_size": CTX, "api_key": secret}}
    )
    store = RunResults()
    fitted = await fit(
        f"TOKEN={secret}\n" + "y" * 1000,
        limit=200,
        store=store,
        tool="bash",
        about=f"echo {secret}",
        scrub=Scrubber(settings),
    )
    assert fitted.kept is not None and secret not in fitted.text and REDACTED in fitted.text
    assert secret not in (await store.read("r1") or "") and secret not in fitted.full
    assert fitted.kept.about == f"echo {REDACTED}"


TOO_BIG_SHAPE = {f"metric_{n:04}_bytes_per_second": n for n in range(500)}

VALUES: list[Any] = [
    "z" * 50_000,
    "\n".join(f"row {n}" for n in range(5000)),
    [{"name": f"svc{n}", "log": "x" * 300} for n in range(200)],
    {"items": ["w" * 20_000]},  # one huge item
    TOO_BIG_SHAPE,
    {"my-rows": [{"a": n} for n in range(50)], "meta": {"k": "v"}},
]


@pytest.mark.parametrize("value", VALUES, ids=range(len(VALUES)))
def test_the_preview_never_exceeds_the_share(value: Any) -> None:
    text = value if isinstance(value, str) else json.dumps(value, indent=2)
    data = None if isinstance(value, str) else value
    for limit in range(len(SHORT), 3000, 7):
        out = preview(text, "r1", limit, value=data)
        assert len(out) <= limit, limit
        assert "r1]" in out  # the id always goes
    footer = "[exit code 0, 0.1s]"
    for limit in range(len(SHORT) + 1 + len(footer), 1000, 11):
        out = preview(text, "r1", limit, value=data, footer=footer)
        assert len(out) <= limit and out.endswith(footer), limit


def test_a_shape_too_big_for_the_share_lists_the_keys_that_fit_and_counts_the_rest() -> None:
    line = shape_line(TOO_BIG_SHAPE, 200)
    assert line.startswith("shape: an object of 500 keys: metric_0000_bytes_per_second (number), ")
    shown = line.count(" (number)")
    assert 0 < shown < 500 and len(line) <= 200
    assert line.endswith(f"(number), … and {500 - shown:,} more keys")
    # not even "… and 500 more keys" fits: no shape line, the preview goes on with the first part
    assert shape_line(TOO_BIG_SHAPE, 40) == ""
    out = preview(json.dumps(TOO_BIG_SHAPE, indent=2), "r1", 120, value=TOO_BIG_SHAPE)
    assert "shape:" not in out and "\nfirst part:\n{" in out and len(out) == 120


def test_the_shape_names_each_key_s_kind() -> None:
    value = {"ok": True, "n": 1.5, "name": "x", "tags": [1], "meta": {"a": 1}, "none": None}
    assert shape_line(value, 500) == (
        "shape: an object of 6 keys: ok (true/false), n (number), name (string), "
        "tags (list of 1 item), meta (object of 1 key), none (null)"
    )
    assert shape_line(list(range(5)), 500) == "shape: a list of 5 items"
    assert shape_line(list(range(5)), 10) == ""


def test_the_sample_item_names_its_jq_path() -> None:
    assert sample_item([1, 2]) == (".[0]", 1)
    assert sample_item({"meta": {}, "items": [], "rows": [{"a": 1}]}) == (".rows[0]", {"a": 1})
    assert sample_item({"my-rows": [3]}) == ('.["my-rows"][0]', 3)
    assert sample_item({"a": 1}) is None and sample_item([]) is None


def test_the_sample_item_takes_at_most_half_the_share_and_is_left_out_when_bigger() -> None:
    value = [{"log": "x" * 400, "n": n} for n in range(3)]
    out = preview(json.dumps(value, indent=2), "r1", 1000, value=value)
    sample = out.split("sample item (.[0]):\n", 1)[1].split("\nfirst part:", 1)[0]
    assert json.loads(sample) == value[0] and len(sample) <= 500 and len(out) == 1000
    big = [{"log": "x" * 5000, "n": n} for n in range(3)]
    out = preview(json.dumps(big, indent=2), "r1", 1000, value=big)
    assert "sample item" not in out and "\nfirst part:\n" in out and len(out) == 1000


def test_over_a_tiny_share_the_header_is_the_id_alone_and_the_footer_still_goes() -> None:
    out = preview("y" * 5000, "r12", 40)
    assert out == "[full result: r12]\nfirst part:\n" + "y" * 9 and len(out) == 40
    # Under the shortest header and the footer, both still go (over the share): without the
    # id the result could not be read, without the footer the exit code would be lost.
    footer = "[exit code 1, 2.0s]"
    assert preview("y" * 5000, "r12", 30, footer=footer) == "[full result: r12]\n" + footer


def test_the_chat_s_list_of_kept_results_has_one_line_each() -> None:
    long = "cat " + "/var/log/x " * 50
    items = [
        Kept("r1", "bash", one_line("journalctl -u nginx\n   --since today"), 52_000, 0.0),
        Kept("r2", "mcp:files:read", one_line(long), 1_200, 0.0),
    ]
    lines = kept_section(items).splitlines()
    assert lines[0].startswith("Tool results of this chat kept whole") and 'stdin: "rN"' in lines[0]
    assert lines[1] == "- r1: bash `journalctl -u nginx --since today`, 52,000 chars"
    assert lines[2].endswith("…`, 1,200 chars") and len(one_line(long)) == ABOUT_CHARS
    assert kept_section([]) == ""
    assert about_call({"command": "ls -la"}) == "ls -la"
    assert about_call({"path": "/etc", "command": " "}) == '{"path":"/etc","command":" "}'


async def test_the_worker_s_task_previews_each_result_handed_to_it() -> None:
    store = RunResults()
    await store.keep("bash", "a", "first\n" * 500)
    await store.keep("bash", "b", json.dumps([{"n": n} for n in range(500)]))
    brief = await worker_brief(store, ["r1", "r2"], 300)
    parts = brief.split("\n\n")
    assert parts[0].startswith("Kept results for this task") and 'stdin: "rN"' in parts[0]
    assert parts[1].startswith("[result too big for the context: 3,000 chars, 500 lines")
    assert "full result: r2]\nshape: a list of 500 items" in parts[2]
    assert all(len(p) <= 300 for p in parts[1:])


# --------------------------------------------------------------------------- where they are kept


async def test_a_run_keeps_its_results_in_memory_numbered_from_r1() -> None:
    store = RunResults()
    assert (await store.keep("bash", "a", "one")).ref == "r1"
    assert (await store.keep("bash", "b", "two")).ref == "r2"
    assert await store.read("r2") == "two" and await store.read(" r1 ") == "one"
    for unknown in ("r3", "x1", "r0", "r01", ""):
        assert await store.read(unknown) is None, unknown
    found = await store.find("r2")
    assert found is not None and found.about == "b" and await store.find("r9") is None
    assert await RunResults().read("r1") is None  # another run sees none of them


async def test_migration_0041_adds_the_table_and_its_rows_go_with_the_chat(db: Database) -> None:
    assert await db.schema_version() == 43
    columns = [r["name"] for r in await db.fetchall("PRAGMA table_info(chat_tool_results)")]
    assert columns == ["session_id", "ref", "ts", "tool", "about", "size", "body"]
    chats = ChatStore(db)
    gone, stays = await chats.create_session("gone"), await chats.create_session("stays")
    await ChatResults(db, gone).keep("bash", "ls", "x")
    await ChatResults(db, stays).keep("bash", "ls", "y")
    assert await chats.delete_session(gone)
    rows = await db.fetchall("SELECT session_id FROM chat_tool_results")
    assert [r["session_id"] for r in rows] == [stays]


async def test_a_chat_keeps_its_results_and_its_ids_keep_counting(db: Database) -> None:
    chats = ChatStore(db)
    one, two = await chats.create_session("one"), await chats.create_session("two")
    store = ChatResults(db, one)
    first = await store.keep("bash", "ls\n -la", "a" * 3000)
    assert (first.ref, first.size, first.about) == ("r1", 3000, "ls -la")
    assert (await ChatResults(db, two).keep("bash", "ls", "b")).ref == "r1"  # each chat counts
    # the calls of one turn run in parallel: each still gets its own id
    kept = await asyncio.gather(*(store.keep("bash", f"c{n}", f"text {n}") for n in range(5)))
    assert sorted(k.ref for k in kept) == ["r2", "r3", "r4", "r5", "r6"]
    assert await store.read("r1") == "a" * 3000 and await store.read("r7") is None
    # a regenerate deletes the turn's messages, never its kept results: no id is given twice
    message = await chats.add_message(one, "user", "q")
    await chats.delete_messages(one, [message])
    assert (await store.keep("bash", "again", "z")).ref == "r7"
    assert [k.ref for k in await store.listing()] == [f"r{n}" for n in range(1, 8)]
    row = await db.fetchone(
        "SELECT length(body) AS n FROM chat_tool_results WHERE session_id = ? AND ref = 1", (one,)
    )
    assert row is not None and row["n"] < 3000  # stored packed


async def test_a_branch_copies_the_results_kept_up_to_where_it_branches(db: Database) -> None:
    chats = ChatStore(db)
    chat = await chats.create_session("c")
    store = ChatResults(db, chat)
    await chats.add_message(chat, "user", "q1")
    await store.keep("bash", "first", "one")
    await store.keep("mcp", "second", "two")
    upto = await chats.add_message(chat, "assistant", "a1 (read r1 and r2)")
    await store.keep("bash", "later", "three")
    await chats.add_message(chat, "user", "q2")
    # (fixed times: r1 and r2 before the branch point, r3 after it)
    await db.execute(
        "UPDATE chat_tool_results SET ts = CASE ref WHEN 3 THEN 150 ELSE 40 + ref END "
        "WHERE session_id = ?",
        (chat,),
    )
    await db.execute("UPDATE chat_messages SET ts = 100 WHERE id = ?", (upto,))
    branch_id, _ = await chats.copy_session(chat, upto, lambda meta, _new: meta)
    branch = ChatResults(db, branch_id)
    # r1 and r2 under the same ids, with the same bodies; r3 came after the branch point
    assert [(k.ref, k.tool, k.about) for k in await branch.listing()] == [
        ("r1", "bash", "first"),
        ("r2", "mcp", "second"),
    ]
    assert await branch.read("r1") == "one" and await branch.read("r2") == "two"
    assert await branch.read("r3") is None
    # its next id goes on from the highest copied one: no id names two things in the branch
    assert (await branch.keep("bash", "new", "four")).ref == "r3"
    assert await branch.read("r3") == "four"
    assert await store.read("r3") == "three"  # the source keeps its own
    assert (await store.keep("bash", "after", "five")).ref == "r4"


async def test_a_branch_leaves_out_a_run_result_whose_card_came_after_it(db: Database) -> None:
    """The Run button keeps its result before its card waits for the turn being answered: the
    result is older than that turn's answer, its card comes after it. A branch at that answer
    leaves both out; a result no message names (a worker's) still goes with its turn."""
    chats = ChatStore(db)
    chat = await chats.create_session("c")
    store = ChatResults(db, chat)
    await chats.add_message(chat, "user", "q1")
    await store.keep("bash", "the turn's call", "one")
    await store.keep("bash", "# [read-only] pressed meanwhile", "two")
    await store.keep("bash", "the worker's call", "three")
    await chats.add_message(chat, "tool", "preview of r1", tool_call_id="c1", meta={"ref": "r1"})
    upto = await chats.add_message(chat, "assistant", "a1")
    await chats.add_message(chat, "user", "I ran this", meta={"run": {"ref": "r2", "size": 3}})
    last = await chats.add_message(chat, "assistant", "It printed two.")
    # (fixed times: all three kept before the answer)
    await db.execute("UPDATE chat_tool_results SET ts = 40 + ref WHERE session_id = ?", (chat,))
    await db.execute(
        "UPDATE chat_messages SET ts = 100 + id - ? WHERE session_id = ?", (upto, chat)
    )
    branch_id, _ = await chats.copy_session(chat, upto, lambda meta, _new: meta)
    branch = ChatResults(db, branch_id)
    assert [(k.ref, k.about) for k in await branch.listing()] == [
        ("r1", "the turn's call"),
        ("r3", "the worker's call"),
    ]
    assert await branch.read("r2") is None
    assert (await branch.keep("bash", "new", "four")).ref == "r4"
    # a branch at the Run's answer takes it
    later_id, _ = await chats.copy_session(chat, last, lambda meta, _new: meta)
    assert [k.ref for k in await ChatResults(db, later_id).listing()] == ["r1", "r2", "r3"]


# --------------------------------------------------------------------------- actions keep it all


async def test_an_approved_mcp_call_records_its_whole_result() -> None:
    class Servers:
        async def call(self, server: str, tool: str, arguments: Any, *, source: str) -> str:
            return "x" * 50_000  # (was cut to 2000 characters)

    args = McpCallArgs(server="home", tool="dump", arguments={})
    assert (await execute_mcp_call(Servers(), args))["result"] == "x" * 50_000  # type: ignore[arg-type]


async def test_an_approved_host_command_records_its_whole_output() -> None:
    output = "".join(f"line {n}\n" for n in range(5000))  # (was cut to 4000 characters)

    class Shell:
        status = SimpleNamespace(available=True, reason=None)

        async def run(self, command: str, *, timeout_s: float) -> ShellResult:
            return ShellResult(0, output, 0.5, output_bytes=len(output))

    service = SimpleNamespace(
        settings=SimpleNamespace(chat=SimpleNamespace(command_timeout=timedelta(seconds=30))),
        change_shell=Shell(),
    )
    result = await execute_host_command(service, HostCommandArgs(command="journalctl"))
    assert result["output"] == output and result["exit_code"] == 0


# --------------------------------------------------------------------------- a run reads one


class StubShell:
    """Stands in for the host shell: records what each command got on stdin, and filters it
    the way `python3 -c '...json.load(sys.stdin)...'` would."""

    def __init__(self) -> None:
        self.stdin: list[bytes | None] = []

    async def run(
        self, command: str, *, timeout_s: float, stdin: bytes | None = None, **_: Any
    ) -> ShellResult:
        self.stdin.append(stdin)
        down = [i["name"] for i in json.loads(stdin or b"[]") if not i["up"]]
        return ShellResult(0, f"{down}\n", 0.01, output_bytes=20)


SERVICES = [{"name": f"svc{n}", "up": n != 2345} for n in range(3000)]


async def services(_: dict[str, Any]) -> list[dict[str, Any]]:
    return SERVICES


async def test_a_run_keeps_a_big_result_and_the_model_reads_it_through_bash_stdin() -> None:
    shell = StubShell()
    tools = [
        AgentTool(
            name="services", description="All.", parameters={"type": "object"}, handler=services
        ),
        bash_tool(shell, default_timeout_s=10, max_timeout_s=10),  # type: ignore[arg-type]
    ]
    seen: list[str] = []

    def read_it(body: dict[str, Any]) -> dict[str, Any]:
        seen.append(body["messages"][-1]["content"])
        return call("bash", {"command": "python3 -c '...'", "stdin": "r1"}, "c2")

    def answer(body: dict[str, Any]) -> dict[str, Any]:
        seen.append(body["messages"][-1]["content"])
        return say("svc2345 is down.")

    llm = FakeLLM(call("services", {}), read_it, answer)
    settings = Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "model": "fake", "context_size": CTX, "max_retries": 0}}
    )
    hub = ModelHub(settings, transport=httpx.MockTransport(llm.handler))
    try:
        cfg = AgentConfig(
            model=hub.model("main"), instructions="t", tools=tools, context_window=CTX
        )
        events = [e async for e in run_agent(cfg, "which service is down?")]
    finally:
        await hub.aclose()
    share = result_chars(CTX, 1.0)
    kept_view, filtered = seen
    assert "full result: r1]" in kept_view and "shape: a list of 3,000 items" in kept_view
    assert "svc2345" not in kept_view  # the preview does not reach it
    # the shell got the whole result, as kept (indented JSON)
    assert json.loads(shell.stdin[0] or b"") == SERVICES
    assert "['svc2345']" in filtered
    results = [e for e in events if e["type"] == "tool_result"]
    assert results[0]["ref"] == "r1" and results[0]["size"] > share
    assert results[1]["ref"] is None
    assert events[-1]["output"] == "svc2345 is down."


# --------------------------------------------------------------------------- the chat (real bash)

linux_only = pytest.mark.skipif(
    os.name != "posix" or os.geteuid() == 0,
    reason="runs real bash and python3 (as root the shell chroots into the host root)",
)

MAKE = (
    "python3 -c '"
    + 'import json; print(json.dumps([{"name": "svc%d" % n, "up": n != 2345} '
    + "for n in range(3000)]))'"
)
FILTER = (
    "python3 -c '"
    + 'import json, sys; print([s["name"] for s in json.load(sys.stdin) if not s["up"]])'
    + "'"
)


def counted(client: TestClient, *models: str) -> None:
    """The server counted one token a character of these models' prompts. (The fake model
    reports 10 prompt tokens a call; measured, that rate would make every share huge and no
    result would be kept.)"""
    rates = client.app.state.ctx.tracing.rates  # type: ignore[attr-defined]
    for model in models:
        rates.observe(model, "", 1000, 1000)


def last_tool_message(body: dict[str, Any]) -> str:
    message = body["messages"][-1]
    assert message["role"] == "tool"
    return str(message["content"])


@linux_only
def test_proof_the_chat_model_filters_a_kept_result_with_python3_on_stdin(
    bootstrap: Bootstrap,
) -> None:
    def read_it(body: dict[str, Any]) -> dict[str, Any]:
        seen = last_tool_message(body)
        assert "full result: r1]" in seen and "shape: a list of 3,000 items" in seen
        assert "svc2345" not in seen
        return call("bash", {"command": FILTER, "stdin": "r1"}, "c2")

    def answer(body: dict[str, Any]) -> dict[str, Any]:
        assert "['svc2345']" in last_tool_message(body)
        return say("svc2345 is down.")

    def next_turn(body: dict[str, Any]) -> dict[str, Any]:
        # (each instruction part is a system message of its own: the listing is in a later one)
        system = "\n".join(str(m["content"]) for m in body["messages"] if m["role"] == "system")
        assert "- r1: bash `python3 -c 'import json; print(json.dumps(" in system
        return say("It is kept as r1.")

    llm = FakeLLM(call("bash", {"command": MAKE}, "c1"), read_it, answer, next_turn)
    with TestClient(make_app(bootstrap, llm)) as client:
        counted(client, "fake")
        events = ask(client, "which service is down?")
        results = [e for e in events if e["type"] == "tool_result"]
        assert results[0]["ref"] == "r1" and results[0]["size"] > 90_000
        assert results[1].get("ref") is None
        assert events[-1]["text"] == "svc2345 is down."
        session = events[-1]["session_id"]
        stored = client.get(f"/api/chat/sessions/{session}").json()["messages"]
        tool = next(m for m in stored if m["role"] == "tool")
        assert tool["meta"]["ref"] == "r1" and tool["meta"]["size"] == results[0]["size"]
        assert ask(client, "and where is it?", session)[-1]["text"] == "It is kept as r1."


@linux_only
@pytest.mark.parametrize("worker", [True, False], ids=["worker", "worker off"])
def test_proof_delegate_hands_a_kept_result_to_the_worker_which_filters_it(
    bootstrap: Bootstrap, worker: bool
) -> None:
    def worker_reads(body: dict[str, Any]) -> dict[str, Any]:
        task = body["messages"][-1]["content"]
        assert task.startswith("Find the service that is down.\n\nKept results for this task")
        assert "full result: r1]\nshape: a list of 3,000 items" in task
        return call("bash", {"command": FILTER, "stdin": "r1"}, "w1")

    def worker_answers(body: dict[str, Any]) -> dict[str, Any]:
        assert "['svc2345']" in last_tool_message(body)
        return say("svc2345 is down.")

    def main_answers(body: dict[str, Any]) -> dict[str, Any]:
        assert "svc2345 is down." in last_tool_message(body)
        return say("The worker found svc2345 down.")

    llm = FakeLLM(
        call("bash", {"command": MAKE}, "c1"),
        call("delegate", {"task": "Find the service that is down.", "results": ["r1"]}, "d1"),
        worker_reads,
        worker_answers,
        main_answers,
    )
    settings = {"enabled": True, "model": "small", "context_size": CTX} if worker else {}
    with TestClient(make_app(bootstrap, llm, worker=settings)) as client:
        counted(client, "fake", "small")
        events = ask(client, "which service is down?")
    assert events[-1]["text"] == "The worker found svc2345 down."
    models = [r["model"] for r in llm.requests]
    assert models == ["fake", "fake", *(["small"] * 2 if worker else ["fake"] * 2), "fake"]


def test_proof_an_unknown_or_malformed_id_is_a_plain_error(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(
        call("bash", {"command": "cat", "stdin": "r9"}, "c1"),
        call("bash", {"command": "cat", "stdin": "x1"}, "c2"),
        call("delegate", {"task": "look", "results": ["r4"]}, "d1"),
        call("delegate", {"task": "look", "results": "r4"}, "d2"),
        say("None of them exist."),
    )
    with TestClient(make_app(bootstrap, llm)) as client:
        events = ask(client, "read r9")
    results = [e for e in events if e["type"] == "tool_result"]
    assert [r["ok"] for r in results] == [False] * 4
    assert "no kept result r9 in this chat" in results[0]["preview"]
    assert "'x1' is not a kept result's id; they look like r1, r2, ..." in results[1]["preview"]
    assert "no kept result r4 in this chat" in results[2]["preview"]
    assert "results must be a list of kept results' ids" in results[3]["preview"]
    assert shell == []  # nothing ran
    assert len(llm.requests) == 5  # no worker was started
