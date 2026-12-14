"""Cases of the stats release that sat between the other tests: regenerate of a question with an
attachment and of an Explain chat, the hourly totals of a cancelled call and of a retried one.
Invented names only."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap
from ai_server_monitor.tracing.hourly import increments

from .jobfakes import ScriptedModels, tool
from .test_chat import FakeLLM, answer
from .test_chat_attachments import events_of, session_of, upload
from .test_chat_attachments import make_app as upload_app
from .test_chat_retry import ANSWER, BreakingLLM, app_with, waits  # noqa: F401  (waits: the fixture)
from .test_chat_turns import answers, messages, turn_url
from .test_explain import explain, seed_run
from .test_jobs import FINDING
from .test_jobs import make_app as job_app
from .tracing_helpers import call


def test_regenerating_a_question_with_an_attachment_sends_the_file_again(
    bootstrap: Bootstrap,
) -> None:
    llm = FakeLLM({"content": "It has two lines."}, {"content": "Two lines, again."})
    with TestClient(upload_app(bootstrap, llm)) as client:
        sid = session_of(upload(client, [("notes.txt", b"first\nsecond")], "what is in it?"))
        (first,) = answers(client, sid)
        again = client.post(turn_url(sid, first, "regenerate"), json={})
        assert again.status_code == 200, again.text
        assert answer(events_of(again.text)) == "Two lines, again."
        asked = llm.requests[-1]["messages"][-1]["content"]
        assert asked.startswith("what is in it?\n\nAttached file notes.txt")
        assert "first\nsecond" in asked
        assert [m["content"] for m in messages(client, sid) if m["role"] == "assistant"] == [
            "Two lines, again."
        ]


def test_regenerating_an_explain_answer_looks_at_the_host_first_as_the_first_time(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    models.script = [
        tool("bash", command="df -h /"),
        "Now: / is at 40%.",
        "A guess without a look.",  # regenerated: no look, sent back
        tool("bash", command="df -h /"),
        "Looked again: / is at 40%.",
    ]
    with TestClient(job_app(bootstrap)) as client:
        run_id = seed_run(client, "storage:usage", status="warn", findings=[FINDING])
        events = explain(client, run_id, 0)
        sid = events[0]["session_id"]
        (first,) = answers(client, sid)
        again = client.post(turn_url(sid, first, "regenerate"), json={})
        assert again.status_code == 200, again.text
        assert events_of(again.text)[-1]["text"] == "Looked again: / is at 40%."
        assert "run at least one read-only command" in models.requests[3]["text"]
        assert shell == ["df -h /", "df -h /"]


def test_a_cancelled_call_counts_as_a_call_without_tokens_speed_or_error() -> None:
    inc = increments(call(status="cancelled", ttft_ms=100, total_ms=900))
    assert inc["calls"] == 1 and inc["errors"] == 0 and inc["total_ms"] == 900
    assert inc["gen_calls"] == 0 and inc["gen_ms"] == 0


@pytest.mark.usefixtures("waits")
def test_a_retried_call_adds_each_attempt_to_the_totals(bootstrap: Bootstrap) -> None:
    llm = BreakingLLM({"content": ANSWER}, breaks={1})
    app = app_with(bootstrap, llm, retries=2)
    with TestClient(app) as client:
        client.post("/api/chat", json={"message": "how full is the disk?"})
        client.portal.call(app.state.tracing.flush)  # type: ignore[union-attr]
        rows = client.portal.call(app.state.tracing.hourly.rows, None)  # type: ignore[union-attr]
    (chat,) = [r for r in rows if r["purpose"] == "chat"]
    assert (chat["calls"], chat["errors"]) == (2, 1)  # the broken attempt and the complete one
