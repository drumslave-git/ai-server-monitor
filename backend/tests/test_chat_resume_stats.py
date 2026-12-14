"""A turn that waited for a card answer keeps its thinking level, and counts each call once: the
waiting message has the calls before the card, the answer after it the rest (each the calls its own
trace lists), and the rest of the turn asks the model with the level the owner picked. Invented
names only."""

from __future__ import annotations

import time

from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap

from .test_chat import FakeLLM, call, make_app, say
from .test_chat_attachments import events_of
from .test_chat_cards import ANSWER, ASK, wait_for_answer


def test_a_turn_resumed_after_a_card_counts_each_call_once_and_keeps_its_thinking_level(
    bootstrap: Bootstrap,
) -> None:
    llm = FakeLLM(call("ask_owner", ASK), say("Checking sdb."))
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        response = client.post(
            "/api/chat", json={"message": "check my disks", "reasoning_effort": "low"}
        )
        assert response.status_code == 200, response.text
        events = events_of(response.text)
        card = next(e for e in events if e["type"] == "card")["card"]
        answered = client.post(f"/api/chat/cards/{card['id']}/answer", json={"answers": ANSWER})
        assert answered.status_code == 200, answered.text
        messages = wait_for_answer(client, events[-1]["session_id"], "Checking sdb.")
        assert len(llm.requests) == 2
        # the level the owner picked goes with the rest of the turn too
        assert [r.get("reasoning_effort") for r in llm.requests] == ["low", "low"]
        # each stored answer has the numbers of its own run: the waiting message the call before
        # the card, the answer the one after it; summed (as the chat's numbers do) the turn's two
        # calls count once
        answers = [m for m in messages if m["role"] == "assistant" and m["meta"].get("stats")]
        assert [m["meta"]["stats"]["calls"] for m in answers] == [1, 1]
        assert [m["meta"]["stats"]["reply_tokens"] for m in answers] == [5, 5]
        assert answers[0]["meta"]["trace_turn"] != answers[1]["meta"]["trace_turn"]


def test_a_turn_stopped_twice_counts_each_call_once_and_keeps_its_thinking_level(
    bootstrap: Bootstrap,
) -> None:
    llm = FakeLLM(call("ask_owner", ASK), call("ask_owner", ASK), say("Checking sdb."))
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        response = client.post(
            "/api/chat", json={"message": "check my disks", "reasoning_effort": "high"}
        )
        assert response.status_code == 200, response.text
        events = events_of(response.text)
        session_id = events[-1]["session_id"]
        first = next(e for e in events if e["type"] == "card")["card"]
        answered = client.post(f"/api/chat/cards/{first['id']}/answer", json={"answers": ANSWER})
        assert answered.status_code == 200, answered.text
        # the rest of the turn stops at a second card
        deadline = time.monotonic() + 10
        while True:
            messages = client.get(f"/api/chat/sessions/{session_id}").json()["messages"]
            waiting = [m for m in messages if m["role"] == "assistant" and m["meta"].get("cards")]
            if len(waiting) == 2:
                break
            assert time.monotonic() < deadline, messages[-1]
            time.sleep(0.05)
        second = waiting[-1]["meta"]["cards"][0]
        answered = client.post(f"/api/chat/cards/{second}/answer", json={"answers": ANSWER})
        assert answered.status_code == 200, answered.text
        messages = wait_for_answer(client, session_id, "Checking sdb.")
        assert [r.get("reasoning_effort") for r in llm.requests] == ["high", "high", "high"]
        answers = [m for m in messages if m["role"] == "assistant" and m["meta"].get("stats")]
        assert [m["meta"]["stats"]["calls"] for m in answers] == [1, 1, 1]
        assert sum(m["meta"]["stats"]["calls"] for m in answers) == len(llm.requests)
