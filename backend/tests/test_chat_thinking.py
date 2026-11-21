"""What the model thinks and says before a tool call: streamed to the chat, stored with the
messages, shown again after a reload, and never sent back to the model in a later turn."""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.chat.store import ChatStore
from ai_server_monitor.config import Bootstrap

from .test_chat import FakeLLM, ask, call, make_app, say

THOUGHT_1 = "The user asks about the disk, so I should look at df first."
NARRATION = "Let me check the root disk."
THOUGHT_2 = "It is 40 percent full, nothing to worry about."
ANSWER = "The root disk is 40% full."


def step_with_a_tool() -> dict[str, Any]:
    """A model step that thinks, says something and calls a tool."""
    return {**call("bash", {"command": "df -h /"}), "reasoning": THOUGHT_1, "content": NARRATION}


def thinking_script() -> list[dict[str, Any]]:
    return [step_with_a_tool(), {**say(ANSWER), "reasoning": THOUGHT_2}]


def test_the_thinking_of_each_step_is_streamed_in_order_and_the_narration_stays_text(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(*thinking_script())
    with TestClient(make_app(bootstrap, llm)) as client:
        events = ask(client, "how full is the disk?")
        kinds = [e["type"] for e in events]
        thoughts = [e for e in events if e["type"] == "thinking"]
        assert "".join(e["text"] for e in thoughts if e["step"] == thoughts[0]["step"]) == THOUGHT_1
        assert "".join(e["text"] for e in thoughts) == THOUGHT_1 + THOUGHT_2
        assert len({e["step"] for e in thoughts}) == 2  # one run of events per model step
        # thinking comes before the text it led to, in each step
        assert kinds.index("thinking") < kinds.index("token") < kinds.index("tool_call")
        assert kinds.index("tool_result") < len(kinds) - 1 - kinds[::-1].index("thinking")
        assert "".join(e["text"] for e in events if e["type"] == "token").startswith(NARRATION)


def test_thinking_and_narration_are_stored_with_the_messages_and_survive_a_reload(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(*thinking_script())
    with TestClient(make_app(bootstrap, llm)) as client:
        done = ask(client, "how full is the disk?")[-1]
        messages = client.get(f"/api/chat/sessions/{done['session_id']}").json()["messages"]
        tool_call = next(m for m in messages if m["tool_calls"])
        # the step's thinking and its narration stand with its tool call; the content stays empty
        assert tool_call["thinking"] == THOUGHT_1
        assert tool_call["narration"] == NARRATION
        assert tool_call["content"] is None
        result = next(m for m in messages if m["role"] == "tool")
        assert result["thinking"] is None and result["narration"] is None
        last = messages[-1]
        assert last["content"] == ANSWER and last["thinking"] == THOUGHT_2
        assert last["narration"] is None
        # not in meta, so the LIKE scans over meta never see it
        assert THOUGHT_1 not in json.dumps([m["meta"] for m in messages])
        assert NARRATION not in json.dumps([m["meta"] for m in messages])


def test_neither_thinking_nor_narration_goes_back_to_the_model_in_a_later_turn(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = FakeLLM(*thinking_script(), say("Still 40%."))
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        session_id = ask(client, "how full is the disk?")[-1]["session_id"]
        ask(client, "and now?", session_id)
        # the second turn's request: the earlier answer is history, the thinking and the
        # narration are not (a run echoes its own earlier steps' reasoning, never an earlier turn's)
        later = json.dumps(llm.requests[-1]["messages"])
        assert ANSWER in later
        for text in (THOUGHT_1, THOUGHT_2, NARRATION):
            assert text not in later
        # and the history as the store builds it, straight from the database
        history = client.portal.call(ChatStore(app.state.ctx.db).history, session_id, 50)
        assert history == [
            {"role": "user", "content": "how full is the disk?"},
            {"role": "assistant", "content": ANSWER},
            {"role": "user", "content": "and now?"},
            {"role": "assistant", "content": "Still 40%."},
        ]
