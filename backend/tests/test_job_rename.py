"""A job's slug changed after it was made: the job and everything that names it by its slug move
to the new one; a taken or bad slug, or a run still going, refuses the change."""

from __future__ import annotations

import json
import time
from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap
from ai_server_monitor.outputs.telegram import SUMMARY_KEY

from .jobfakes import ScriptShell
from .test_jobs import make_app, make_check, make_summary, run
from .test_script_checks_migration import rows


def write(client: TestClient, sql: str, *params: Any) -> None:
    db = client.app.state.ctx.db  # type: ignore[attr-defined]
    client.portal.call(db.execute, sql, params)  # type: ignore[union-attr]


def named(client: TestClient, sql: str, *params: Any) -> list[Any]:
    """The first column of every row."""
    return [r[0] for r in rows(client, sql, *params)]


def test_a_checks_new_slug_moves_its_runs_proposals_trace_and_conversations(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    now = time.time()
    with TestClient(make_app(bootstrap)) as client:
        ctx = client.app.state.ctx  # type: ignore[attr-defined]
        make_check(client, "ecoflow", interval_s=3600)
        make_summary(client, "night", ["ecoflow", "docker:status"])
        first = run(client, "ecoflow")
        write(
            client,
            "INSERT INTO chunk_summaries (job_slug, first_started, last_started, runs, level, "
            "text, created) VALUES ('ecoflow', ?, ?, 1, 0, 'all fine', ?)",
            now,
            now,
            now,
        )
        for kind in ("improve_script", "new_check"):
            write(
                client,
                "INSERT INTO proposals (kind, job_slug, payload, source_kind, created) "
                "VALUES (?, 'ecoflow', '{}', 'chat', ?)",
                kind,
                now,
            )
        write(
            client,
            "INSERT INTO token_rates (model, scope, chars, tokens, updated) "
            "VALUES ('small', 'ecoflow', 300, 100, ?)",
            now,
        )
        write(
            client,
            "INSERT INTO memory_notes (title, body, created_ts, updated_ts, source_kind, "
            "source_id, source_label) VALUES ('battery', 'b', ?, ?, 'run', ?, 'ecoflow')",
            now,
            now,
            str(first["id"]),
        )
        write(
            client,
            "INSERT INTO llm_calls (ts, purpose, link_kind, link_id, status) "
            "VALUES (?, 'job', 'job', 'ecoflow', 'ok')",
            now,
        )
        write(
            client,
            "INSERT INTO llm_calls (ts, purpose, link_kind, link_id, status) "
            "VALUES (?, 'chat', 'chat', 'ecoflow', 'ok')",
            now,
        )
        write(
            client,
            "INSERT INTO llm_tool_calls (ts, link_kind, link_id, tool, ok) "
            "VALUES (?, 'job', 'ecoflow', 'shell', 1)",
            now,
        )
        write(
            client,
            "INSERT INTO chat_sessions (id, created, updated, channel) VALUES ('s1', ?, ?, 'web')",
            now,
            now,
        )
        for meta in (
            {"author": {"label": "Write", "check": "ecoflow", "name": "Ecoflow"}},
            {"explain": {"label": "Explain", "run_id": first["id"], "job": "ecoflow"}},
            {"author": {"label": "Write", "check": "other", "name": "Other"}},
        ):
            write(
                client,
                "INSERT INTO chat_messages (session_id, ts, role, content, meta) "
                "VALUES ('s1', ?, 'user', 'x', ?)",
                now,
                json.dumps(meta),
            )

        renamed = client.patch(
            "/api/jobs/ecoflow", json={"slug": "power:ecoflow", "name": "EcoFlow"}
        )

        assert renamed.status_code == 200, renamed.text
        job = renamed.json()
        assert (job["slug"], job["name"], job["interval_s"]) == ("power:ecoflow", "EcoFlow", 3600)
        assert job["last_run"]["id"] == first["id"] and job["summaries"] == ["night"]
        assert client.get("/api/jobs/ecoflow").status_code == 404
        runs = client.get("/api/jobs/power:ecoflow/runs").json()["items"]
        assert [r["id"] for r in runs] == [first["id"]]
        assert client.get("/api/jobs/night").json()["members"] == ["power:ecoflow", "docker:status"]
        assert ctx.schedule.next_run("power:ecoflow") is not None
        assert ctx.schedule.next_run("ecoflow") is None
        assert named(client, "SELECT job_slug FROM chunk_summaries") == ["power:ecoflow"]
        assert named(client, "SELECT job_slug FROM proposals ORDER BY id") == [
            "power:ecoflow",
            "ecoflow",  # a new check's proposal names a check that does not exist yet
        ]
        assert named(client, "SELECT scope FROM token_rates WHERE model = 'small'") == [
            "power:ecoflow"
        ]
        assert ctx.tracing.rates.rate("small", "power:ecoflow") == 3.0
        assert named(client, "SELECT source_label FROM memory_notes") == ["power:ecoflow"]
        assert named(client, "SELECT link_id FROM llm_calls ORDER BY id") == [
            "power:ecoflow",
            "ecoflow",  # a chat's link id is not a job
        ]
        assert named(client, "SELECT link_id FROM llm_tool_calls") == ["power:ecoflow"]
        metas = [json.loads(m) for m in named(client, "SELECT meta FROM chat_messages ORDER BY id")]
        assert metas[0]["author"] == {"label": "Write", "check": "power:ecoflow", "name": "Ecoflow"}
        assert metas[1]["explain"]["job"] == "power:ecoflow"
        assert metas[2]["author"]["check"] == "other"

        again = run(client, "power:ecoflow")
        assert again["job_slug"] == "power:ecoflow"
        assert script_shell.calls[-1]["env"]["ASM_CHECK"] == "power:ecoflow"


def test_a_summarys_new_slug_keeps_its_checks_and_its_telegram_signature(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        db = client.app.state.ctx.db  # type: ignore[attr-defined]
        make_summary(client, "night", ["docker:status"], interval_s=86400)
        client.portal.call(db.kv_set, f"{SUMMARY_KEY}:night", "sig")  # type: ignore[union-attr]

        renamed = client.patch("/api/jobs/night", json={"slug": "summary:night"})

        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["members"] == ["docker:status"]
        summaries = client.get("/api/jobs/docker:status").json()["summaries"]
        assert summaries == ["summary:daily", "summary:health", "summary:night"]
        seen = client.portal.call(db.kv_get, f"{SUMMARY_KEY}:summary:night")  # type: ignore[union-attr]
        gone = client.portal.call(db.kv_get, f"{SUMMARY_KEY}:night")  # type: ignore[union-attr]
        assert (seen, gone) == ("sig", None)


def test_a_slug_change_is_refused_when_taken_bad_or_while_a_run_goes_on(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        store = client.app.state.ctx.jobs.store  # type: ignore[attr-defined]
        make_check(client, "ecoflow")
        make_summary(client, "night", ["ecoflow"])

        taken = client.patch("/api/jobs/ecoflow", json={"slug": "docker:status", "name": "X"})
        assert taken.status_code == 409 and "exists already" in taken.json()["detail"]
        assert client.get("/api/jobs/ecoflow").json()["name"] == "Ecoflow"  # nothing changed
        for bad in ("Bad Slug", "x", "a:", "a" * 41):
            assert client.patch("/api/jobs/ecoflow", json={"slug": bad}).status_code == 422, bad
        same = client.patch("/api/jobs/ecoflow", json={"slug": "ecoflow", "name": "Same"})
        assert (same.status_code, same.json()["slug"]) == (200, "ecoflow")

        own = client.portal.call(store.start_run, "ecoflow", "manual")
        busy = client.patch("/api/jobs/ecoflow", json={"slug": "power:ecoflow"})
        assert busy.status_code == 409 and "the job is running" in busy.json()["detail"]
        client.portal.call(lambda: store.finish_run(own, status="ok", finished=time.time()))

        summary = client.portal.call(store.start_run, "night", "manual")
        busy = client.patch("/api/jobs/ecoflow", json={"slug": "power:ecoflow"})
        assert busy.status_code == 409 and "'night' it is in is running" in busy.json()["detail"]
        client.portal.call(lambda: store.finish_run(summary, status="ok", finished=time.time()))

        moved = client.patch("/api/jobs/ecoflow", json={"slug": "power:ecoflow"})
        assert moved.status_code == 200 and moved.json()["slug"] == "power:ecoflow"
