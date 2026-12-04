"""Write with AI and Fix with AI: the worker drafts, the main model reviews and fixes; both test
with `check_test`; nothing is saved."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent import runtime
from ai_server_monitor.config import Bootstrap
from ai_server_monitor.jobs import authoring

from .jobfakes import WARN_OUTPUT, ScriptedModels, ScriptShell, tool
from .test_jobs import SCRIPT, make_app, make_check, run

FIRST = "#!/bin/sh\necho 'OK - first | n=1'\n"
SECOND = "#!/bin/sh\n# param LIMIT=5 how many\necho 'OK - second | n=2'\n"
SECOND_OUT = "OK - second | n=2" + chr(10)
FIXED = "#!/bin/sh\necho 'OK - fixed | n=3'\n"


def answer(script: str, note: str = "reads n", why: str = "It prints n.") -> tuple[str, Any]:
    return ("final_result", {"script": script, "note": note, "explanation": why})


@pytest.fixture
def traced(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """The trace scope of every agent run authoring starts."""
    scopes: list[dict[str, Any]] = []
    original = authoring.run_agent

    def spy(cfg: runtime.AgentConfig, prompt: str) -> Any:
        scopes.append(dict(cfg.trace or {}))
        return original(cfg, prompt)

    monkeypatch.setattr(authoring, "run_agent", spy)
    return scopes


def test_write_with_ai_drafts_reviews_and_saves_nothing(
    bootstrap: Bootstrap,
    models: ScriptedModels,
    script_shell: ScriptShell,
    traced: list[dict[str, Any]],
) -> None:
    script_shell.default = (0, SECOND_OUT)
    models.script = [
        tool("check_test", script=FIRST),  # the worker's draft, tested
        answer(FIRST, why="first try"),
        tool("check_test", script=SECOND),  # the main model improves it, tested
        answer(SECOND, note="n is the count", why="Added a LIMIT parameter."),
    ]
    with TestClient(make_app(bootstrap)) as client:
        before = len(client.get("/api/jobs").json()["jobs"])
        got = client.post(
            "/api/checks/draft", json={"request": "count the widgets", "name": "Widgets"}
        )
        assert got.status_code == 200, got.text
        body = got.json()
        assert body["script"] == SECOND and body["note"] == "n is the count"
        assert body["explanation"] == "Added a LIMIT parameter."
        assert body["test"]["status"] == "ok" and body["test"]["summary"].startswith("OK - second")
        assert [(p["name"], p["value"]) for p in body["test"]["params"]] == [("LIMIT", "5")]
        assert len(client.get("/api/jobs").json()["jobs"]) == before  # nothing is saved
        assert client.get("/api/proposals").json() == {"proposals": []}

        # the worker wrote it, the main model reviewed it, both told the format and the request
        first, review = models.requests[0], models.requests[2]
        assert "Nagios plugin format" in first["instructions"]
        assert "count the widgets" in first["text"] and "Widgets" in first["text"]
        assert "check_test" in first["tools"]
        assert "The first draft" in review["text"] and "OK - first" in review["text"]
        assert "Nagios plugin format" in review["instructions"]
        # two agent runs, one turn, traced as check_draft
        assert [s["purpose"] for s in traced] == ["check_draft", "check_draft"]
        assert len({s["turn"] for s in traced}) == 1


def test_write_with_ai_improves_the_script_in_the_editor(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script_shell.default = (0, SECOND_OUT)
    models.script = [
        answer(SECOND),  # the worker did not test: the review notes it
        tool("check_test", script=SECOND),
        answer(SECOND),
    ]
    with TestClient(make_app(bootstrap)) as client:
        got = client.post("/api/checks/draft", json={"request": "make it count", "script": FIRST})
        assert got.status_code == 200, got.text
        assert (
            "OK - first" in models.requests[0]["text"]
            and "in the editor" in models.requests[0]["text"]
        )
        assert "It was not tested" in models.requests[1]["text"]
        assert got.json()["test"]["summary"].startswith("OK - second")


def test_the_answer_is_always_tested_even_when_the_model_did_not(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script_shell.default = (1, WARN_OUTPUT)
    models.script = [answer(FIRST), answer(SECOND)]  # neither calls check_test
    with TestClient(make_app(bootstrap)) as client:
        got = client.post("/api/checks/draft", json={"request": "x"})
        assert got.status_code == 200, got.text
        assert got.json()["test"]["status"] == "warn"
        assert script_shell.calls[-1]["script"] == SECOND  # the answer itself was run


def test_a_draft_that_cannot_be_saved_is_sent_back_to_the_model(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    models.script = [
        tool("check_test", script="echo no shebang"),  # the tool explains the problem
        answer("echo still no shebang"),  # the answer is refused and retried
        answer(FIRST),
        answer(SECOND),
    ]
    with TestClient(make_app(bootstrap)) as client:
        got = client.post("/api/checks/draft", json={"request": "x"})
        assert got.status_code == 200, got.text
        assert got.json()["script"] == SECOND
        assert "cannot be saved" in models.requests[1]["text"]


def test_write_with_ai_errors(bootstrap: Bootstrap, models: ScriptedModels) -> None:
    models.script = ["I cannot do that.", "I cannot do that either.", "x", "y", "z"]
    with TestClient(make_app(bootstrap)) as client:
        assert client.post("/api/checks/draft", json={"request": ""}).status_code == 422
        extra = client.post("/api/checks/draft", json={"request": "x", "bogus": 1})
        assert extra.status_code == 422
        got = client.post("/api/checks/draft", json={"request": "x"})
        assert got.status_code == 502 and "no usable result" in got.json()["detail"]


def test_write_with_ai_needs_the_models(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ai_server_monitor.agent.models import ModelHub

    monkeypatch.setattr(ModelHub, "configured", lambda self, profile="main": profile != "worker")
    with TestClient(make_app(bootstrap)) as client:
        got = client.post("/api/checks/draft", json={"request": "x"})
        assert got.status_code == 502 and "worker model is not configured" in got.text


def test_fix_with_ai_reads_the_run_and_returns_a_tested_fix(
    bootstrap: Bootstrap,
    models: ScriptedModels,
    script_shell: ScriptShell,
    traced: list[dict[str, Any]],
) -> None:
    script_shell.by_slug["storage:usage"] = (2, "CRITICAL - df: not found\n")
    with TestClient(make_app(bootstrap)) as client:
        ran = run(client, "storage:usage")
        run_id = ran["id"]
        script_shell.by_slug.pop("storage:usage")
        models.script = [
            tool("check_test", script=FIXED),
            answer(FIXED, note="", why="df was misspelled."),
        ]
        got = client.post(f"/api/jobs/storage:usage/runs/{run_id}/fix")
        assert got.status_code == 200, got.text
        body = got.json()
        assert body["script"] == FIXED and body["explanation"] == "df was misspelled."
        assert body["test"]["status"] == "ok"
        # the main model saw the script, the status and the output of that run
        [only] = models.requests[:1]
        assert "CRITICAL - df: not found" in only["text"] and "storage:usage" in only["text"]
        assert "Nagios plugin format" in only["instructions"]
        assert [(s["purpose"], s["link_id"]) for s in traced] == [("check_draft", "storage:usage")]
        # nothing was saved
        saved = client.get("/api/jobs/storage:usage").json()
        assert saved["script"] != FIXED
        assert client.get("/api/proposals").json() == {"proposals": []}


def test_fix_with_ai_errors(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        assert client.post("/api/jobs/nope/runs/1/fix").status_code == 404
        assert client.post("/api/jobs/storage:usage/runs/999/fix").status_code == 404
        assert client.post("/api/jobs/summary:health/runs/1/fix").status_code == 409
        make_check(client, "pump:rpm")
        other = run(client, "pump:rpm")["id"]
        # a run of another check does not fit
        assert client.post(f"/api/jobs/storage:usage/runs/{other}/fix").status_code == 404
        models.script = ["no result", "still none", "x", "y", "z"]
        mine = run(client, "storage:usage")["id"]
        assert client.post(f"/api/jobs/storage:usage/runs/{mine}/fix").status_code == 502


def test_a_script_declares_what_the_owner_can_change(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        params = authoring.declared_params(SECOND, {"LIMIT": "9"})
        assert [(p.name, p.default, p.value) for p in params] == [("LIMIT", "5", "9")]
        assert authoring.declared_params("no shebang", {}) == []
        assert authoring.declared_secrets(ctx, SCRIPT) == []
        assert authoring.declared_secrets(ctx, "nonsense") == []
