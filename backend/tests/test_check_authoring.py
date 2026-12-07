"""Write with AI and Fix with AI: each opens a new chat with the main model, named at once
without the model; the model tests its scripts with `check_test` and nothing is saved."""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.chat.explain import host_zone
from ai_server_monitor.config import Bootstrap
from ai_server_monitor.jobs import authoring

from .jobfakes import ScriptedModels, ScriptShell, tool
from .test_jobs import SCRIPT, make_app, make_check, run

FIRST = "#!/bin/sh\necho 'OK - first | n=1'\n"
SECOND = "#!/bin/sh\n# param LIMIT=5 how many\necho 'OK - second | n=2'\n"
SECOND_OUT = "OK - second | n=2" + chr(10)
FIXED = "#!/bin/sh\necho 'OK - fixed | n=3'\n"
DATE = r"\d{4}-\d\d-\d\d \d\d:\d\d"


def start(client: TestClient, path: str, body: dict[str, Any]) -> list[dict[str, Any]]:
    response = client.post(path, json=body)
    assert response.status_code == 200, response.text
    events = []
    for frame in response.text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in frame.splitlines() if ": " in line)
        events.append({"type": lines["event"], **json.loads(lines["data"])})
    return events


def session_of(client: TestClient, events: list[dict[str, Any]]) -> dict[str, Any]:
    session_id = next(e["session_id"] for e in events if e["type"] == "session")
    return client.get(f"/api/chat/sessions/{session_id}").json()


def test_write_with_ai_opens_a_named_chat_where_the_model_tests_its_script(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script_shell.default = (0, SECOND_OUT)
    models.script = [
        tool("check_test", script=SECOND),
        "It counts the widgets; the last test printed OK - second.",
    ]
    with TestClient(make_app(bootstrap)) as client:
        before = len(client.get("/api/jobs").json()["jobs"])
        events = start(
            client, "/api/chat/write-check", {"request": "count the widgets", "name": "Widgets"}
        )
        label = "Write with AI: count the widgets"
        assert events[0]["type"] == "session" and events[-1]["type"] == "done"
        author = events[0]["author"]
        assert author["label"] == label and author["check"] is None
        assert "count the widgets" in author["source"]
        # the model's test of its script reaches the page: the script with its call, the whole
        # result with its result (the check's page puts both in its editor and result pane)
        [call] = [e for e in events if e["type"] == "tool_call"]
        assert call["name"] == "check_test" and call["args"]["script"] == SECOND
        [result] = [e for e in events if e["type"] == "tool_result"]
        assert result["name"] == "check_test" and result["ok"] is True
        tested = json.loads(result["text"])
        assert tested["status"] == "ok" and tested["summary"] == "OK - second"
        assert [p["name"] for p in tested["params"]] == ["LIMIT"]
        session = session_of(client, events)
        # named at once without the model: the check, "Script" and when it started
        assert re.fullmatch(rf"Widgets Script {DATE}", session["title"])
        first = session["messages"][0]
        assert first["meta"]["author"] == {
            "label": label,
            "kind": "write",
            "check": None,
            "name": "Widgets",
        }
        assert author["name"] == "Widgets"
        text = first["content"]
        assert "## A new check called 'Widgets'" in text
        assert "Nagios plugin format" in text and "check_test" in text
        # the model writes the script in the owner's editor with check_test, and does not propose it
        assert "puts its script in the owner's script editor" in text
        assert "do not `propose` it" in text
        assert f"the attached file `{authoring.EDITOR_FILE}`" in text
        assert "What the owner wants:\ncount the widgets" in text and "Answer in English" in text
        # the chat's own model and tools: the main model, as in any chat
        request = models.requests[0]
        assert "assistant of an AI server monitor" in request["instructions"]
        assert {"bash", "check_test", "propose"} <= set(request["tools"])
        # nothing is saved
        assert len(client.get("/api/jobs").json()["jobs"]) == before
        assert client.get("/api/proposals").json() == {"proposals": []}
        assert client.get("/api/chat/sessions").json()["total"] == 1


def test_write_with_ai_improves_the_script_in_the_editor(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    models.script = ["Added a LIMIT parameter."]
    with TestClient(make_app(bootstrap)) as client:
        body = {"request": "make it count", "slug": "storage:usage", "script": FIRST}
        events = start(client, "/api/chat/write-check", body)
        assert events[0]["author"]["check"] == "storage:usage"
        session = session_of(client, events)
        assert re.fullmatch(rf"Storage: usage Script {DATE}", session["title"])
        assert session["messages"][0]["meta"]["author"]["check"] == "storage:usage"
        text = session["messages"][0]["content"]
        assert "## The check Storage: usage (storage:usage)" in text
        assert "The script in the editor now (improve it):" in text and "OK - first" in text
        assert 'trust="untrusted"' in text

        # a new check without a name
        events = start(client, "/api/chat/write-check", {"request": "x"})
        assert re.fullmatch(rf"New check Script {DATE}", session_of(client, events)["title"])


def test_write_with_ai_errors(
    bootstrap: Bootstrap, models: ScriptedModels, monkeypatch: pytest.MonkeyPatch
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        url = "/api/chat/write-check"
        assert client.post(url, json={"request": ""}).status_code == 422
        assert client.post(url, json={"request": "x", "bogus": 1}).status_code == 422
        missing = client.post(url, json={"request": "x", "slug": "nope"})
        assert missing.status_code == 404 and "no check 'nope'" in missing.text
        summary = client.post(url, json={"request": "x", "slug": "summary:health"})
        assert summary.status_code == 404

        from ai_server_monitor.agent.models import ModelHub

        monkeypatch.setattr(ModelHub, "configured", lambda self, profile="main": False)
        off = client.post(url, json={"request": "x"})
        assert off.status_code == 409 and "not configured" in off.text
        assert client.get("/api/chat/sessions").json()["total"] == 0


def test_fix_with_ai_opens_a_named_chat_with_the_failed_run(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script_shell.by_slug["storage:usage"] = (2, "CRITICAL - df: not found\n")
    with TestClient(make_app(bootstrap)) as client:
        ran = run(client, "storage:usage")
        script_shell.by_slug.pop("storage:usage")
        script_shell.default = (0, "OK - fixed | n=3\n")
        models.script = [tool("check_test", script=FIXED), "df was misspelled."]
        events = start(client, "/api/chat/fix-run", {"run_id": ran["id"]})
        zone = host_zone(client.app.state.ctx)  # type: ignore[union-attr]
        stamp = datetime.fromtimestamp(ran["started"], zone).strftime("%Y-%m-%d %H:%M")
        label = f"Fix with AI: Storage: usage, run from {stamp}"
        assert events[0]["author"]["label"] == label
        assert events[0]["author"]["check"] == "storage:usage"
        session = session_of(client, events)
        assert re.fullmatch(rf"Storage: usage Fix {DATE}", session["title"])
        assert session["messages"][0]["meta"]["author"] == {
            "label": label,
            "kind": "fix",
            "check": "storage:usage",
            "name": "Storage: usage",
            "run_id": ran["id"],
        }
        # the model saw the script, the status and the output of that run, as data
        text = models.requests[0]["text"]
        assert "CRITICAL - df: not found" in text and "status: error" in text
        assert "exit code: 2" in text and "Nagios plugin format" in text
        content = session["messages"][0]["content"]
        assert content.count('trust="untrusted"') >= 2  # the script and the output
        # nothing was saved
        assert client.get("/api/jobs/storage:usage").json()["script"] != FIXED
        assert client.get("/api/proposals").json() == {"proposals": []}


def test_fix_with_ai_errors(
    bootstrap: Bootstrap,
    models: ScriptedModels,
    script_shell: ScriptShell,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        url = "/api/chat/fix-run"
        assert client.post(url, json={"run_id": 999}).status_code == 404
        assert client.post(url, json={"run_id": 1, "bogus": 1}).status_code == 422
        store = client.app.state.ctx.jobs.store  # type: ignore[union-attr]
        busy = client.portal.call(store.start_run, "docker:status", "manual", "small")  # type: ignore[union-attr]
        assert client.post(url, json={"run_id": busy}).status_code == 409
        summary = client.portal.call(store.start_run, "summary:health", "manual", "big")  # type: ignore[union-attr]
        finish = store.finish_run  # type: ignore[union-attr]
        client.portal.call(lambda: finish(summary, status="ok"))  # type: ignore[union-attr]
        refused = client.post(url, json={"run_id": summary})
        assert refused.status_code == 409 and "only a check has a script" in refused.text
        make_check(client, "pump:rpm")
        gone = run(client, "pump:rpm")["id"]
        assert client.delete("/api/jobs/pump:rpm").status_code == 204
        assert client.post(url, json={"run_id": gone}).status_code == 404

        from ai_server_monitor.agent.models import ModelHub

        mine = run(client, "storage:usage")["id"]
        monkeypatch.setattr(ModelHub, "configured", lambda self, profile="main": False)
        assert client.post(url, json={"run_id": mine}).status_code == 409
        assert client.get("/api/chat/sessions").json()["total"] == 0


def test_a_script_declares_what_the_owner_can_change(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        params = authoring.declared_params(SECOND, {"LIMIT": "9"})
        assert [(p.name, p.default, p.value) for p in params] == [("LIMIT", "5", "9")]
        assert authoring.declared_params("no shebang", {}) == []
        assert authoring.declared_secrets(ctx, SCRIPT) == []
        assert authoring.declared_secrets(ctx, "nonsense") == []
