"""Migration 0036 and the one-time gallery seeding on a database shaped like 0.16: topic jobs
go with their runs, summaries keep their schedule, notify, domains and runs, an unedited builtin
summary gets the example's prompt and an edited one keeps its text, members are re-linked by
slug, and the seeding runs once."""

from __future__ import annotations

import sqlite3
import time
from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap
from ai_server_monitor.db import load_migrations
from ai_server_monitor.jobs.examples import BY_SLUG, CHECKS, SUMMARIES

from .test_jobs import make_app

OLD_VERSION = 35
NOW = time.time()


def job(
    conn: sqlite3.Connection,
    slug: str,
    kind: str,
    *,
    builtin: int = 0,
    edited: int = 0,
    retired: int = 0,
    prompt: str = "old prompt",
    interval_s: int | None = None,
    cron: str | None = None,
    notify: str = "never",
    created_by: str = "user",
) -> int:
    cur = conn.execute(
        "INSERT INTO jobs (slug, name, kind, prompt, interval_s, cron, model, enabled, builtin, "
        "edited, created_by, created, updated, notify, retired) "
        "VALUES (?, ?, ?, ?, ?, ?, 'main', 1, ?, ?, ?, ?, ?, ?, ?)",
        (
            slug,
            slug.title(),
            kind,
            prompt,
            interval_s,
            cron,
            builtin,
            edited,
            "builtin" if builtin else created_by,
            NOW,
            NOW,
            notify,
            retired,
        ),
    )
    return int(cur.lastrowid or 0)


def run_row(conn: sqlite3.Connection, slug: str, status: str = "ok") -> None:
    conn.execute(
        "INSERT INTO job_runs (job_slug, trigger, started, finished, status, summary) "
        "VALUES (?, 'schedule', ?, ?, ?, ?)",
        (slug, NOW - 60, NOW, status, f"{slug} ran"),
    )


def old_database(bootstrap: Bootstrap) -> None:
    """A database as 0.16 left it, with invented rows."""
    path = bootstrap.data_dir / "monitor.db"
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    for _version, _name, sql in load_migrations()[:OLD_VERSION]:
        conn.executescript(sql)
    conn.execute(f"PRAGMA user_version = {OLD_VERSION}")

    usage = job(conn, "storage:usage", "topic", builtin=1, interval_s=900)
    edited_topic = job(conn, "journal:errors", "topic", builtin=1, edited=1, interval_s=900)
    mine = job(conn, "mine", "topic", prompt="Look at my backups.", interval_s=600)
    job(conn, "old-topic", "topic", builtin=1, retired=1)
    health = job(
        conn,
        "summary:health",
        "summary",
        builtin=1,
        edited=1,
        prompt="My own health prompt.",
        cron="0 6 * * *",
        notify="always",
    )
    daily = job(conn, "summary:daily", "summary", builtin=1, notify="warn_crit")
    own = job(conn, "weekly", "summary", prompt="My weekly text.", interval_s=7 * 86400)
    job(conn, "old-summary", "summary", builtin=1, retired=1)
    for summary, members in ((health, (usage, edited_topic, mine)), (own, (mine,))):
        for position, member in enumerate(members):
            conn.execute(
                "INSERT INTO summary_members (summary_id, job_id, position) VALUES (?, ?, ?)",
                (summary, member, position),
            )
    conn.execute(
        "INSERT INTO mcp_domains (name, description, updated_ts) VALUES ('climate', 'rooms', 1)"
    )
    conn.execute("INSERT INTO job_domains (job_id, domain_id) VALUES (?, 1)", (health,))
    del daily
    for slug in (
        "storage:usage",
        "journal:errors",
        "mine",
        "old-topic",
        "summary:health",
        "weekly",
        "old-summary",
    ):
        run_row(conn, slug)
    conn.commit()
    conn.close()


def rows(client: TestClient, sql: str, *params: Any) -> list[sqlite3.Row]:
    db = client.app.state.ctx.db  # type: ignore[attr-defined]
    return client.portal.call(db.fetchall, sql, params)  # type: ignore[union-attr, no-any-return]


def test_a_0_16_database_is_migrated_and_seeded_once(bootstrap: Bootstrap) -> None:
    old_database(bootstrap)
    with TestClient(make_app(bootstrap)) as client:
        jobs = {j["slug"]: j for j in client.get("/api/jobs").json()["jobs"]}

        # the topic jobs and the retired ones are gone with their runs ...
        assert "old-topic" not in jobs and "old-summary" not in jobs and "mine" not in jobs
        left = {r["job_slug"] for r in rows(client, "SELECT DISTINCT job_slug FROM job_runs")}
        assert left == {"summary:health", "weekly"}
        # ... and the gallery checks are the owner's own copies now (the same slugs, new rows)
        usage = jobs["storage:usage"]
        assert usage["kind"] == "check" and usage["example"] == "storage:usage"
        hashes = {
            r["slug"]: r["example_hash"]
            for r in rows(client, "SELECT slug, example_hash FROM jobs")
        }
        assert hashes["storage:usage"] == BY_SLUG["storage:usage"].content_hash
        assert usage["script"].startswith("#!") and usage["example_update"] is False
        assert {c.slug for c in CHECKS} <= set(jobs)

        # an edited builtin summary keeps its text, schedule, notify and domains; its remembered
        # members that are checks now are linked again, the others are gone
        health = jobs["summary:health"]
        assert health["prompt"] == "My own health prompt."
        assert health["cron"] == "0 6 * * *" and health["interval_s"] is None
        assert health["notify"] == "always" and health["domains"] == ["climate"]
        assert health["members"] == ["storage:usage", "journal:errors"]
        assert health["example"] is None  # the owner's own text is not the example's

        # an unedited builtin summary gets the example's prompt; without members it gets the
        # example's
        daily = jobs["summary:daily"]
        assert daily["prompt"] == BY_SLUG["summary:daily"].text
        assert hashes["summary:daily"] == BY_SLUG["summary:daily"].content_hash
        assert daily["notify"] == "warn_crit"
        assert daily["members"] == list(BY_SLUG["summary:daily"].members)

        # the owner's own summary stays as it was, minus the topic that no longer exists
        weekly = jobs["weekly"]
        assert weekly["prompt"] == "My weekly text." and weekly["interval_s"] == 7 * 86400
        assert weekly["members"] == [] and weekly["example"] is None

        assert {s.slug for s in SUMMARIES} <= set(jobs)
        tables = {r["name"] for r in rows(client, "SELECT name FROM sqlite_master")}
        assert {"chunk_summaries", "proposals"} <= tables
        assert not {"jobs_seed_summaries", "jobs_seed_members"} & tables
        columns = {
            r["name"] for r in rows(client, "SELECT name FROM pragma_table_info('job_runs')")
        }
        assert "queue_run_id" not in columns
        assert {"exit_code", "output", "output_bytes", "perf", "duration_s"} <= columns
        assert {"period_start", "period_end", "chunks"} <= columns
        job_columns = {
            r["name"] for r in rows(client, "SELECT name FROM pragma_table_info('jobs')")
        }
        assert not {"model", "builtin", "edited", "retired"} & job_columns
        # the old summary run is still readable
        [old] = client.get("/api/jobs/summary:health/runs").json()["items"]
        assert old["summary"] == "summary:health ran" and old["output"] is None

        # what the owner deletes now stays deleted
        assert client.delete("/api/jobs/journal:auth").status_code == 204

    with TestClient(make_app(bootstrap)) as client:
        slugs = {j["slug"] for j in client.get("/api/jobs").json()["jobs"]}
        assert "journal:auth" not in slugs


def test_a_fresh_install_gets_the_gallery_and_the_two_summaries_with_their_members(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        jobs = {j["slug"]: j for j in client.get("/api/jobs").json()["jobs"]}
    for example in (*CHECKS, *SUMMARIES):
        got = jobs[example.slug]
        assert got["example"] == example.slug and got["created_by"] == "user"
        assert got["notify"] == example.notify
    assert jobs["summary:health"]["members"] == list(BY_SLUG["summary:health"].members)
    assert jobs["summary:daily"]["members"] == list(BY_SLUG["summary:daily"].members)
