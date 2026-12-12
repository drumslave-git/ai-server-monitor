"""What can be done with one answer of a chat: its numbers (`meta.stats`), the thinking level of
a message, regenerate and branch. Everything is invented; no real server is
reached."""

from __future__ import annotations

import json
import time
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent.kept import ChatResults
from ai_server_monitor.agent.shell import HostShell, ShellResult
from ai_server_monitor.chat import attachments
from ai_server_monitor.config import Bootstrap

from .conftest import CTX
from .jobfakes import ScriptedModels
from .test_chat import FakeLLM, answer, ask, call, llm_rows, make_app, say
from .test_chat_attachments import events_of, session_of, upload
from .test_chat_attachments import make_app as make_upload_app
from .test_jobs import make_app as make_job_app


def messages(client: TestClient, session_id: str) -> list[dict[str, Any]]:
    return client.get(f"/api/chat/sessions/{session_id}").json()["messages"]


def answers(client: TestClient, session_id: str) -> list[int]:
    """The ids of the final answers (assistant messages without tool calls)."""
    return [
        m["id"]
        for m in messages(client, session_id)
        if m["role"] == "assistant" and not m["tool_calls"]
    ]


def turn_url(session_id: str, message_id: int, action: str = "") -> str:
    url = f"/api/chat/sessions/{session_id}/messages/{message_id}"
    return f"{url}/{action}" if action else url


def sid_of(events: list[dict[str, Any]]) -> str:
    return next(e["session_id"] for e in events if e["type"] == "session")


def sent(request: dict[str, Any]) -> str:
    """What the model was sent, as text (to look for what must, or must not, be in it)."""
    return json.dumps(request["messages"], ensure_ascii=False)


# --------------------------------------------------------------------------- the numbers


def test_an_answer_keeps_its_numbers_and_the_thinking_level_is_sent(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(call("bash", {"command": "df -h /"}), say("The root disk is 40% full."))
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        response = client.post(
            "/api/chat", json={"message": "how full is the disk?", "reasoning_effort": "high"}
        )
        assert response.status_code == 200, response.text
        sid = sid_of(events_of(response.text))
        assert len(llm.requests) == 2
        assert all(r["reasoning_effort"] == "high" for r in llm.requests)

        last = messages(client, sid)[-1]
        stats = last["meta"]["stats"]
        assert (stats["calls"], stats["tools"], stats["reply_tokens"]) == (2, 1, 10)
        assert (stats["prompt_tokens"], stats["cached_tokens"]) == (10, None)
        assert stats["model"] == "fake" and stats["context_size"] == CTX
        assert stats["ttft_ms"] is not None and stats["status"] == "ok"
        assert stats["finish_reason"] == "stop" and stats["estimated"] is False
        split = stats["split"]
        assert split is not None and sum(split.values()) == 10 and split["tools"] > 0
        # the other keys of the meta pass through; a message with no numbers has no `stats` key
        assert last["meta"]["steps"] == 2 and last["meta"]["model"] == "fake"
        question = messages(client, sid)[0]
        assert question["role"] == "user" and "stats" not in (question["meta"] or {})

        # the numbers are described in the OpenAPI schema, so the frontend type is generated
        schemas = client.get("/openapi.json").json()["components"]["schemas"]
        meta = schemas["ChatMessageMeta"]
        assert meta["additionalProperties"] is True
        assert {"$ref": "#/components/schemas/AnswerStats"} in meta["properties"]["stats"]["anyOf"]
        assert set(schemas["AnswerStats"]["properties"]) == set(stats)

        # without a level the model's own setting stands (nothing is sent)
        llm.script.append(say("Still 40%."))
        ask(client, "and now?", sid)
        assert "reasoning_effort" not in llm.requests[-1]
        wrong = client.post("/api/chat", json={"message": "x", "reasoning_effort": "max"})
        assert wrong.status_code == 422


# --------------------------------------------------------------------------- regenerate


def test_only_the_last_answer_is_made_again_and_its_old_traffic_leaves(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(
        say("First answer."),
        call("bash", {"command": "df -h /"}),
        say("Second answer."),
        say("Second answer, again."),
    )
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        sid = sid_of(ask(client, "first?"))
        ask(client, "second?", sid)
        first, second = answers(client, sid)

        refused = client.post(turn_url(sid, first, "regenerate"), json={})
        assert refused.status_code == 409 and "last answer" in refused.json()["detail"]
        question = next(m["id"] for m in messages(client, sid) if m["role"] == "user")
        assert client.post(turn_url(sid, question, "regenerate"), json={}).status_code == 409
        assert client.post(turn_url("nope", second, "regenerate"), json={}).status_code == 404

        again = client.post(turn_url(sid, second, "regenerate"), json={"reasoning_effort": "low"})
        assert again.status_code == 200, again.text
        events = events_of(again.text)
        assert answer(events) == "Second answer, again."
        assert any(e["type"] == "done" for e in events)
        asked = llm.requests[-1]
        assert asked["reasoning_effort"] == "low"
        replay = [m["role"] for m in asked["messages"] if m["role"] != "system"]
        assert replay == ["user", "assistant", "user"]
        assert "First answer." in sent(asked) and "second?" in sent(asked)
        assert "Second answer." not in sent(asked) and "/dev/sda1" not in sent(asked)
        shown = messages(client, sid)
        assert [m["role"] for m in shown] == ["user", "assistant", "user", "assistant"]
        assert shown[-1]["content"] == "Second answer, again."
        # the call log keeps every call, the replaced ones too
        calls = client.portal.call(llm_rows(app, "llm_calls"))  # type: ignore[union-attr]
        assert len([c for c in calls if c["purpose"] == "chat"]) == 4


# --------------------------------------------------------------------------- waiting answers


def test_an_answer_that_waits_for_its_questions_cannot_be_changed_or_branched(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(call("bash", {"command": "df -h /"}, "c7"), say("Disk is fine."))
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        sid = sid_of(ask(client, "disk?"))
        (done,) = answers(client, sid)
        meta = messages(client, sid)[-1]["meta"]
        ctx = app.state.ctx

        async def open_card() -> int:
            card = await ctx.db.execute(
                "INSERT INTO chat_cards (session_id, call_id, created, questions) "
                "VALUES (?, 'c7', ?, '[]')",
                (sid, time.time()),
            )
            await ctx.chat.store.update_message(done, "Disk is fine.", {**meta, "cards": [card]})
            return int(card)

        card = client.portal.call(open_card)  # type: ignore[union-attr]
        for response in (
            client.post(turn_url(sid, done, "branch")),
            client.post(turn_url(sid, done, "regenerate"), json={}),
        ):
            assert response.status_code == 409 and "waits" in response.json()["detail"]

        async def answer_card() -> None:
            await ctx.db.execute(
                "UPDATE chat_cards SET status = 'answered', answers = '[]', answered = ?, "
                "answered_via = 'web' WHERE id = ?",
                (time.time(), card),
            )

        client.portal.call(answer_card)  # type: ignore[union-attr]
        branched = client.post(turn_url(sid, done, "branch"))
        assert branched.status_code == 200, branched.text
        new = branched.json()["session_id"]

        async def cards_of(session_id: str) -> list[dict[str, Any]]:
            rows = await ctx.db.fetchall(
                "SELECT * FROM chat_cards WHERE session_id = ?", (session_id,)
            )
            return [dict(r) for r in rows]

        (copy,) = client.portal.call(cards_of, new)  # type: ignore[union-attr]
        assert copy["id"] != card and copy["call_id"] == "c7" and copy["status"] == "answered"
        assert messages(client, new)[-1]["meta"]["cards"] == [copy["id"]]
        # the original keeps its own card
        kept = client.portal.call(cards_of, sid)  # type: ignore[union-attr]
        assert [c["id"] for c in kept] == [card]


# --------------------------------------------------------------------------- branch


def test_a_branch_copies_the_conversation_up_to_the_answer_with_its_files(
    bootstrap: Bootstrap,
) -> None:
    llm = FakeLLM(say("It says hello."), say("Nothing more."), say("In the branch."))
    with TestClient(make_upload_app(bootstrap, llm)) as client:
        sid = session_of(upload(client, [("notes.txt", b"hello\n")], "what is in it?"))
        ask(client, "anything else?", sid)
        first, _ = answers(client, sid)

        branched = client.post(turn_url(sid, first, "branch"))
        assert branched.status_code == 200, branched.text
        new = branched.json()["session_id"]
        assert new != sid
        copied = messages(client, new)
        assert [m["content"] for m in copied] == ["what is in it?", "It says hello."]
        (attached,) = copied[0]["meta"]["attachments"]
        listed = {s["id"]: s for s in client.get("/api/chat/sessions").json()["items"]}
        assert listed[new]["title"] == listed[sid]["title"]

        # the files are the branch's own: deleting the original chat keeps them
        file_url = f"/api/chat/sessions/{new}/attachments/{attached['id']}"
        assert client.get(file_url).content == b"hello\n"

        # and it goes on from there
        ask(client, "and in the branch?", new)
        replay = [m["role"] for m in llm.requests[-1]["messages"] if m["role"] != "system"]
        assert replay == ["user", "assistant", "user"]
        assert len(messages(client, sid)) == 4  # the original is untouched

        assert client.delete(f"/api/chat/sessions/{sid}").status_code == 204
        assert client.get(file_url).content == b"hello\n"


LONG = "".join(f"line {n}\n" for n in range(2000))


def kept_refs(client: TestClient, session_id: str) -> dict[str, str]:
    """command -> the id its result was kept under, from the stored tool messages."""
    stored = messages(client, session_id)
    asked = {
        call["id"]: json.loads(call["arguments"])["command"]
        for m in stored
        for call in m["tool_calls"] or []
    }
    return {asked[m["tool_call_id"]]: m["meta"]["ref"] for m in stored if m["role"] == "tool"}


def test_a_branch_takes_the_results_its_turns_kept_and_none_of_the_next_one_s(
    bootstrap: Bootstrap, models: ScriptedModels, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A branch is made only at a finished answer, so the results kept by then are its own
    turns': two parallel calls of the first turn each keep theirs, the next question's call
    keeps one after that answer and it stays in the original."""

    async def run(self: HostShell, command: str, *, timeout_s: float, **_: Any) -> Any:
        output = f"{command}\n{LONG}"
        return ShellResult(exit_code=0, output=output, duration_s=0.01, output_bytes=len(output))

    monkeypatch.setattr(HostShell, "run", run)
    models.script = [
        [("bash", {"command": "df -h /"}), ("bash", {"command": "du -sh /var"})],
        "Both are kept.",
        ("bash", {"command": "free -m"}),
        "Kept too.",
        ("bash", {"command": "uptime"}),
        "In the branch.",
    ]
    with TestClient(make_job_app(bootstrap)) as client:
        sid = sid_of(ask(client, "disk?"))
        ask(client, "memory?", sid)
        refs = kept_refs(client, sid)
        assert sorted(refs.values()) == ["r1", "r2", "r3"] and refs["free -m"] == "r3"
        first, _ = answers(client, sid)

        branched = client.post(turn_url(sid, first, "branch"))
        assert branched.status_code == 200, branched.text
        new = branched.json()["session_id"]
        db = client.app.state.ctx.db  # type: ignore[attr-defined]
        listing = client.portal.call(ChatResults(db, new).listing)  # type: ignore[union-attr]
        assert sorted((k.ref, k.about) for k in listing) == sorted(
            (refs[c], c) for c in ("df -h /", "du -sh /var")
        )
        # the branch goes on from r3; the original keeps its own r3
        ask(client, "and the load?", new)
        assert kept_refs(client, new)["uptime"] == "r3"
        read_new, read_old = ChatResults(db, new).read, ChatResults(db, sid).read
        assert client.portal.call(read_new, "r3").startswith("uptime\n")  # type: ignore[union-attr]
        assert client.portal.call(read_old, "r3").startswith("free -m\n")  # type: ignore[union-attr]


def test_a_long_file_read_from_a_path_is_pointed_at_the_new_session() -> None:
    meta = {
        "explain": None,
        "attachments": [
            {"id": 3, "name": "log.txt", "path": "/host-view/data/files/old/3/log.txt"},
            {"id": 4, "name": "small.txt", "path": None},
        ],
    }
    moved = attachments.moved(meta, "old", "new")
    paths = [a["path"] for a in moved["attachments"]]
    assert paths == ["/host-view/data/files/new/3/log.txt", None]
    assert meta["attachments"][0]["path"].endswith("/old/3/log.txt")  # the original is kept
    assert json.dumps(moved)  # still plain data
