"""The chat's job tools: checks_list, check_read, job_results, job_run (and check_test / propose,
tested in test_proposals.py). Creating or changing a job is the
owner's (the Jobs page), or goes through a proposal, not a chat tool."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.agent.kept import ChatResults
from ai_server_monitor.config import Bootstrap
from ai_server_monitor.jobs.tools import _job_line

from .jobfakes import WARN_OUTPUT, ScriptedModels, ScriptShell, tool
from .test_chat import ask
from .test_jobs import make_app


def results(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [e for e in events if e["type"] == "tool_result"]


def test_the_chat_lists_runs_and_reads_results(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str], script_shell: ScriptShell
) -> None:
    script_shell.queue = [(1, WARN_OUTPUT)]
    with TestClient(make_app(bootstrap)) as client:
        # list
        models.script = [tool("checks_list"), "Fourteen checks and two summaries."]
        events = ask(client, "what do you check regularly?")
        [listed] = results(events)
        assert listed["ok"] and '"slug":"summary:daily"' in listed["preview"]
        offered = set(models.requests[0]["tools"])
        assert {
            "bash",
            "delegate",
            "checks_list",
            "check_read",
            "job_results",
            "job_run",
        } <= offered
        assert "jobs_list" not in offered
        # the chat cannot create, change or delete a job
        assert not {"job_save", "job_delete", "summary_member"} & offered

        # run now: the check's result comes back in the same reply, without the model
        models.script = [tool("job_run", slug="storage:usage"), "Storage: the root disk is at 88%."]
        events = ask(client, "check the storage now")
        [ran] = results(events)
        assert ran["ok"] and '"status":"warn"' in ran["preview"]
        assert "root is 88% full" in ran["preview"]
        [run] = client.get("/api/jobs/storage:usage/runs").json()["items"]
        assert run["trigger"] == "llm" and run["status"] == "warn"
        assert events[-1]["type"] == "done"

        # results: the check's, and the summaries by default
        models.script = [tool("job_results", slug="storage:usage"), tool("job_results"), "ok"]
        storage, summaries = results(ask(client, "latest results?"))
        assert '"status":"warn"' in storage["preview"]
        assert '"summary:health":"not run yet"' in summaries["preview"]

        # one check in full: script, note, parameters, last runs and the latest output
        models.script = [tool("check_read", slug="storage:usage", limit=3), "It reads df."]
        events = ask(client, "show me the storage check")
        [read] = results(events)
        # over the share: kept whole as r1, the model gets its preview and reads it with stdin
        assert read["ok"] and read["ref"] == "r1" and "full result: r1]" in read["preview"]
        db = client.app.state.ctx.db  # type: ignore[attr-defined]
        kept = client.portal.call(ChatResults(db, events[0]["session_id"]).read, "r1")
        assert kept is not None and len(kept) == read["size"] and "#!/bin/bash" in kept
        models.script = [
            tool("check_read", slug="summary:health"),
            tool("check_read", slug="no"),
            "?",
        ]
        summary, missing = results(ask(client, "read the health summary as a check"))
        assert not summary["ok"] and not missing["ok"] and "no check" in missing["preview"]

        # an unknown job is explained back
        models.script = [tool("job_run", slug="nope"), "Sorry."]
        [bad] = results(ask(client, "run nope"))
        assert not bad["ok"] and "no job" in bad["preview"]

        audit = client.get("/api/chat/audit", params={"kind": "jobs"}).json()["items"]
        assert [(a["tool"], a["slug"]) for a in reversed(audit)] == [("job_run", "storage:usage")]


def test_checks_list_names_kinds_members_and_notify_plainly(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        store = client.app.state.ctx.jobs.store  # type: ignore[union-attr]
        check = _job_line(client.portal.call(store.get, "storage:usage"), None)  # type: ignore[union-attr]
        assert check["kind"] == "check" and "members" not in check
        health = _job_line(client.portal.call(store.get, "summary:health"), None)  # type: ignore[union-attr]
        assert health["kind"] == "summary" and "storage:usage" in health["members"]
        assert health["notify"] == "changed"
        assert "pending_proposals" not in check
        assert (
            _job_line(client.portal.call(store.get, "storage:usage"), None, 2)["pending_proposals"]
            == 2
        )  # type: ignore[union-attr]
