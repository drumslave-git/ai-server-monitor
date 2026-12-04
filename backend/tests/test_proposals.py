"""Proposals: what the model suggests and the owner approves, per kind; the API; events and the
badge counts; the tools that file them (`check_test`, `propose`)."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap
from ai_server_monitor.jobs.authoring import run_test_script
from ai_server_monitor.jobs.proposals import ProposalError, payload_of
from ai_server_monitor.jobs.tools import proposal_tools

from .jobfakes import WARN_OUTPUT, ScriptedModels, ScriptShell, tool
from .test_chat import ask
from .test_jobs import SCRIPT, make_app

NEW_SCRIPT = "#!/bin/sh\necho 'OK - the pump runs | rpm=900'\n"
OTHER_SCRIPT = "#!/bin/sh\necho 'WARNING - the pump is slow | rpm=300'\n"


def ctx_of(client: TestClient) -> Any:
    return client.app.state.ctx  # type: ignore[union-attr]


def call(client: TestClient, fn: Any, *args: Any, **kwargs: Any) -> Any:
    return client.portal.call(lambda: fn(*args, **kwargs))  # type: ignore[union-attr]


def make_check(client: TestClient, slug: str = "pump:rpm", **fields: Any) -> dict[str, Any]:
    body = {"slug": slug, "kind": "check", "name": "Pump", "script": SCRIPT, **fields}
    created = client.post("/api/jobs", json=body)
    assert created.status_code == 201, created.text
    return created.json()


def propose(client: TestClient, kind: str, slug: str, payload: dict[str, Any], **extra: Any) -> Any:
    return call(
        client,
        ctx_of(client).proposals.create,
        kind,
        slug,
        payload,
        extra.pop("reason", "The pump is noisy."),
        extra.pop("source_kind", "chat"),
        extra.pop("source_id", "s1"),
        extra.pop("test", None),
    )


@pytest.fixture
def published(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    """Every event the bus gets, in order."""
    from ai_server_monitor.events import EventBus

    seen: list[tuple[str, dict[str, Any]]] = []
    original = EventBus.publish

    def publish(self: EventBus, type: str, data: dict[str, Any] | None = None) -> Any:
        seen.append((type, dict(data or {})))
        return original(self, type, data)

    monkeypatch.setattr(EventBus, "publish", publish)
    return seen


def test_each_kind_is_applied_through_the_owners_own_edit(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, interval_s=900)

        better = propose(client, "improve_script", "pump:rpm", {"script": NEW_SCRIPT, "note": "n"})
        done = client.post(f"/api/proposals/{better['id']}/approve")
        assert done.status_code == 200, done.text
        assert done.json()["status"] == "approved" and done.json()["decided_by"] == "web"
        check = client.get("/api/jobs/pump:rpm").json()
        assert check["script"] == NEW_SCRIPT and check["note"] == "n"

        slower = propose(client, "schedule", "pump:rpm", {"cron": "0 6 * * *"})
        client.post(f"/api/proposals/{slower['id']}/approve")
        check = client.get("/api/jobs/pump:rpm").json()
        assert check["cron"] == "0 6 * * *" and check["interval_s"] is None

        off = propose(client, "disable", "pump:rpm", {})
        client.post(f"/api/proposals/{off['id']}/approve")
        assert client.get("/api/jobs/pump:rpm").json()["enabled"] is False

        new = propose(
            client,
            "new_check",
            "fan:speed",
            {"slug": "fan:speed", "name": "Fan", "script": NEW_SCRIPT, "interval_s": 600},
        )
        assert new["job_slug"] == "fan:speed"
        client.post(f"/api/proposals/{new['id']}/approve")
        fan = client.get("/api/jobs/fan:speed").json()
        assert fan["created_by"] == "llm" and fan["enabled"] and fan["interval_s"] == 600
        assert fan["script"] == NEW_SCRIPT and fan["name"] == "Fan"


def test_reject_and_the_second_decision(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client)
        first = propose(client, "disable", "pump:rpm", {})
        rejected = client.post(f"/api/proposals/{first['id']}/reject")
        assert rejected.json()["status"] == "rejected" and rejected.json()["decided"]
        assert client.get("/api/jobs/pump:rpm").json()["enabled"] is True  # nothing changed
        assert client.post(f"/api/proposals/{first['id']}/approve").status_code == 409
        assert client.post(f"/api/proposals/{first['id']}/reject").status_code == 409
        assert client.post("/api/proposals/999/approve").status_code == 404
        assert client.post("/api/proposals/999/reject").status_code == 404
        assert client.get("/api/proposals/999").status_code == 404


def test_a_change_that_does_not_apply_is_failed_with_the_error(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        new = propose(
            client, "new_check", "fan:speed", {"slug": "fan:speed", "name": "Fan", "script": SCRIPT}
        )
        make_check(client, "fan:speed")  # the owner made one with that slug meanwhile
        got = client.post(f"/api/proposals/{new['id']}/approve")
        assert got.status_code == 200
        body = got.json()
        assert body["status"] == "failed" and "fan:speed" in body["error"]
        assert body["decided_by"] == "web"
        assert client.post(f"/api/proposals/{new['id']}/approve").status_code == 409


def test_a_pending_proposal_of_a_deleted_check_can_only_be_rejected(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client)
        pending = propose(client, "improve_script", "pump:rpm", {"script": NEW_SCRIPT})
        assert client.delete("/api/jobs/pump:rpm").status_code == 204
        shown = client.get(f"/api/proposals/{pending['id']}").json()
        assert shown["check_deleted"] is True and shown["current"] is None
        refused = client.post(f"/api/proposals/{pending['id']}/approve")
        assert refused.status_code == 409 and "deleted" in refused.json()["detail"]
        assert client.get(f"/api/proposals/{pending['id']}").json()["status"] == "pending"
        assert client.post(f"/api/proposals/{pending['id']}/reject").json()["status"] == "rejected"


def test_the_api_shows_the_check_as_it_is_and_the_test_run(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script_shell.queue = [(1, WARN_OUTPUT)]
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, interval_s=900, note="reads the pump")
        tested = call(client, run_test_script, ctx_of(client), OTHER_SCRIPT)
        made = propose(
            client,
            "improve_script",
            "pump:rpm",
            {"script": OTHER_SCRIPT},
            test=tested.model_dump(),
            source_kind="summary_run",
            source_id="41",
        )
        shown = client.get(f"/api/proposals/{made['id']}").json()
        assert shown["kind"] == "improve_script" and shown["job_name"] == "Pump"
        assert shown["source_kind"] == "summary_run" and shown["source_id"] == "41"
        assert shown["reason"] == "The pump is noisy." and shown["status"] == "pending"
        assert shown["current"] == {
            "script": SCRIPT,
            "note": "reads the pump",
            "interval_s": 900,
            "cron": None,
            "enabled": True,
        }
        assert shown["payload"] == {"script": OTHER_SCRIPT}  # the test run is shown apart
        assert shown["test"]["status"] == "warn" and shown["test"]["output"] == WARN_OUTPUT
        assert shown["decided"] is None and shown["decided_by"] is None

        propose(client, "disable", "pump:rpm", {})
        listed = client.get("/api/proposals").json()["proposals"]
        assert [p["kind"] for p in listed] == ["disable", "improve_script"]  # newest first
        client.post(f"/api/proposals/{made['id']}/reject")
        pending = client.get("/api/proposals", params={"status": "pending"}).json()["proposals"]
        assert [p["kind"] for p in pending] == ["disable"]
        rejected = client.get("/api/proposals", params={"status": "rejected"}).json()["proposals"]
        assert [p["id"] for p in rejected] == [made["id"]]
        assert client.get("/api/proposals", params={"status": "bogus"}).status_code == 422


def test_events_and_the_badge_counts(
    bootstrap: Bootstrap, published: list[tuple[str, dict[str, Any]]]
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client)
        make_check(client, "disk:io")
        assert client.get("/api/status").json()["pending_proposals"] == 0

        one = propose(client, "disable", "pump:rpm", {}, reason="Nobody reads it.")
        propose(client, "schedule", "pump:rpm", {"interval_s": 3600})
        propose(client, "new_check", "x:y", {"slug": "x:y", "name": "X", "script": SCRIPT})
        assert client.get("/api/status").json()["pending_proposals"] == 3
        jobs = {j["slug"]: j for j in client.get("/api/jobs").json()["jobs"]}
        assert jobs["pump:rpm"]["pending_proposals"] == 2  # a new check is not counted
        assert jobs["disk:io"]["pending_proposals"] == 0
        assert client.get("/api/jobs/pump:rpm").json()["pending_proposals"] == 2

        created = [d for t, d in published if t == "proposal.created"]
        assert created[0] == {
            "id": one["id"],
            "kind": "disable",
            "job_slug": "pump:rpm",
            "reason": "Nobody reads it.",
        }
        assert len(created) == 3

        client.post(f"/api/proposals/{one['id']}/approve")
        decided = [d for t, d in published if t == "proposal.decided"]
        assert decided == [
            {
                "id": one["id"],
                "kind": "disable",
                "job_slug": "pump:rpm",
                "status": "approved",
                "error": None,
                "decided_by": "web",
            }
        ]
        assert client.get("/api/status").json()["pending_proposals"] == 2
        assert client.get("/api/jobs/pump:rpm").json()["pending_proposals"] == 1


def test_a_proposal_is_checked_when_it_is_made(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client)

        def refused(kind: str, slug: str, payload: dict[str, Any]) -> str:
            with pytest.raises(ProposalError) as err:
                propose(client, kind, slug, payload)
            return str(err.value)

        assert "no check" in refused("disable", "nope", {})
        assert "no check" in refused("disable", "summary:health", {})  # a summary has no script
        assert "script" in refused("improve_script", "pump:rpm", {"script": "echo no shebang"})
        assert "script" in refused("improve_script", "pump:rpm", {})
        assert "cron" in refused("schedule", "pump:rpm", {"cron": "every day"})
        both = {"cron": "0 1 * * *", "interval_s": 60}
        assert "not both" in refused("schedule", "pump:rpm", both)
        assert "interval_s" in refused("schedule", "pump:rpm", {"interval_s": 5})
        assert "exists" in refused(
            "new_check", "x", {"slug": "pump:rpm", "name": "X", "script": SCRIPT}
        )
        bad_slug = {"slug": "No Good", "name": "X", "script": SCRIPT}
        assert "slug" in refused("new_check", "x", bad_slug)
        assert "one of" in refused("rename", "pump:rpm", {})
        assert client.get("/api/proposals").json() == {"proposals": []}
        with pytest.raises(ProposalError):
            payload_of("disable", {"extra": 1})


def test_propose_is_refused_without_a_test_of_exactly_that_script(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell, shell: list[str]
) -> None:
    script_shell.default = (0, "OK - the pump runs | rpm=900\n")
    with TestClient(make_app(bootstrap)) as client:
        make_check(client)
        base = {"kind": "improve_script", "slug": "pump:rpm", "reason": "better"}

        models.script = [
            tool("propose", **base, script=NEW_SCRIPT),  # never tested
            tool("check_test", script=NEW_SCRIPT),
            tool("propose", **base, script=OTHER_SCRIPT),  # a different script than tested
            tool("propose", **base, script=NEW_SCRIPT, note="reads rpm"),
            "I filed it; it waits for your approval.",
        ]
        events = ask(client, "make the pump check better")
        results = [e for e in events if e["type"] == "tool_result"]
        assert [r["ok"] for r in results] == [False, True, False, True]
        assert "test the script first" in results[0]["preview"]
        assert "differs from the one you tested" in results[2]["preview"]
        assert "NOT applied" in results[3]["preview"]
        offered = set(models.requests[0]["tools"])
        assert {"checks_list", "check_read", "check_test", "propose", "job_run"} <= offered
        assert "jobs_list" not in offered

        [filed] = client.get("/api/proposals").json()["proposals"]
        assert filed["source_kind"] == "chat" and filed["source_id"]
        assert filed["payload"] == {"script": NEW_SCRIPT, "note": "reads rpm"}
        assert filed["test"]["status"] == "ok"
        assert filed["test"]["output"].startswith("OK - the pump")
        assert client.get("/api/jobs/pump:rpm").json()["script"] == SCRIPT  # still not applied
        audit = client.get("/api/chat/audit", params={"kind": "jobs"}).json()["items"]
        assert [a["tool"] for a in reversed(audit)] == ["check_test", "propose"]


def test_the_toolset_for_another_agent_files_under_its_own_source(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client)
        tools = {t.name: t for t in proposal_tools(ctx_of(client), "summary_run", "77")}
        assert set(tools) == {"check_test", "propose"}
        run = client.portal.call  # type: ignore[union-attr]

        # a schedule or a switch-off needs no test
        out = run(
            lambda: tools["propose"].handler(
                {"kind": "schedule", "slug": "pump:rpm", "reason": "quieter", "cron": "0 3 * * *"}
            )
        )
        assert out["status"] == "pending"
        [filed] = client.get("/api/proposals").json()["proposals"]
        assert (filed["source_kind"], filed["source_id"]) == ("summary_run", "77")
        assert filed["test"] is None

        # a check_test that cannot run the script is explained, not recorded
        from ai_server_monitor.agent.runtime import ToolError

        with pytest.raises(ToolError, match="cannot be saved"):
            run(lambda: tools["check_test"].handler({"script": "echo no shebang"}))
        with pytest.raises(ToolError, match="script"):
            run(lambda: tools["check_test"].handler({}))
        with pytest.raises(ToolError, match="reason"):
            run(lambda: tools["propose"].handler({"kind": "disable", "slug": "pump:rpm"}))
        with pytest.raises(ToolError, match="kind"):
            run(lambda: tools["propose"].handler({"kind": "x", "slug": "pump:rpm", "reason": "r"}))
        with pytest.raises(ToolError, match="no check"):
            run(lambda: tools["propose"].handler({"kind": "disable", "slug": "no", "reason": "r"}))
        with pytest.raises(ToolError, match="script"):
            run(
                lambda: tools["propose"].handler(
                    {"kind": "improve_script", "slug": "pump:rpm", "reason": "r"}
                )
            )
