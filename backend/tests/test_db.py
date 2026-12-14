from __future__ import annotations

import time
from datetime import timedelta
from pathlib import Path

from ai_server_monitor.db import Database, load_migrations


async def test_migrations_apply_and_are_idempotent(tmp_path: Path) -> None:
    db = Database(tmp_path / "x.db")
    await db.connect()
    version = await db.schema_version()
    assert version == len(load_migrations()) >= 1
    tables = {r["name"] for r in await db.fetchall("SELECT name FROM sqlite_master")}
    assert {"chat_sessions", "chat_messages", "actions", "kv"} <= tables
    assert not {"collector_samples", "reports", "prom_queries"} & tables
    journal = await db.fetchone("PRAGMA journal_mode")
    assert journal[0] == "wal"
    await db.close()

    # Reconnect: nothing re-applied, no error.
    db2 = Database(tmp_path / "x.db")
    await db2.connect()
    assert await db2.schema_version() == version
    await db2.close()


async def test_prune_respects_retention_and_keeps_actions(db: Database) -> None:
    now = time.time()
    old, recent = now - 40 * 86400, now - 86400
    for ts in (old, recent):
        await db.execute(
            "INSERT INTO actions (ts, updated, action, policy, status, source) "
            "VALUES (?, ?, 'x', 'auto', 'executed', 'scheduler')",
            (ts, ts),
        )
    await db.execute(
        "INSERT INTO chat_sessions (id, created, updated, channel) VALUES ('s1', ?, ?, 'web')",
        (old, old),
    )
    await db.execute(
        "INSERT INTO chat_messages (session_id, ts, role, content) VALUES ('s1', ?, 'user', 'hi')",
        (old,),
    )

    for ts in (old, recent):
        await db.execute(
            "INSERT INTO telegram_batch_messages (batch_id, chat_id, message_id, created_ts) "
            "VALUES (?, 1, 2, ?)",
            (int(ts), ts),
        )

    for ts in (old, recent):  # a chunk summary goes by the newest run it covers
        await db.execute(
            "INSERT INTO chunk_summaries (job_slug, first_started, last_started, runs, level, "
            "text, created) VALUES ('storage:usage', ?, ?, 3, 0, 'notes', ?)",
            (ts - 600, ts, now),
        )

    deleted = await db.prune(timedelta(days=30), now=now)

    assert deleted == {
        "chat_messages": 1,
        "chat_tool_results": 0,
        "chat_sessions": 1,
        "telegram_batch_messages": 1,
        "chunk_summaries": 1,
        "job_runs": 0,
        "check_runs": 0,
        "rule_firings": 0,
    }
    assert (await db.fetchone("SELECT COUNT(*) FROM chat_messages"))[0] == 0  # cascade
    assert (await db.fetchone("SELECT COUNT(*) FROM chunk_summaries"))[0] == 1
    assert (await db.fetchone("SELECT COUNT(*) FROM actions"))[0] == 2  # audit log kept


async def test_check_runs_are_pruned_by_their_own_retention(db: Database) -> None:
    now = time.time()
    day = 86400
    for slug, kind in (("c", "check"), ("s", "summary")):
        await db.execute(
            "INSERT INTO jobs (slug, name, kind, created_by, created, updated) "
            "VALUES (?, ?, ?, 'user', 0, 0)",
            (slug, slug, kind),
        )
        for age in (20, 2):
            await db.execute(
                "INSERT INTO job_runs (job_slug, trigger, started, finished, status) "
                "VALUES (?, 'schedule', ?, ?, 'ok')",
                (slug, now - age * day, now - age * day),
            )
    deleted = await db.prune(timedelta(days=30), now=now, check_retention=timedelta(days=7))
    assert deleted["check_runs"] == 1 and deleted["job_runs"] == 0
    left = await db.fetchall("SELECT job_slug FROM job_runs ORDER BY job_slug, started")
    assert [r["job_slug"] for r in left] == ["c", "s", "s"]
    deleted = await db.prune(timedelta(days=10), now=now)  # without its own retention
    assert deleted["check_runs"] == 0 and deleted["job_runs"] == 1


async def test_prune_old_chat_messages_inside_a_live_session(db: Database) -> None:
    now = time.time()
    day = 86400
    await db.execute(
        "INSERT INTO chat_sessions (id, created, updated, channel) "
        "VALUES ('live', ?, ?, 'telegram')",
        (now - 90 * day, now - 60),
    )
    for ts, text in ((now - 90 * day, "ancient"), (now - 40 * day, "old"), (now - 60, "fresh")):
        await db.execute(
            "INSERT INTO chat_messages (session_id, ts, role, content) "
            "VALUES ('live', ?, 'user', ?)",
            (ts, text),
        )
    # a session whose messages are all old, and an empty old one; a brand-new empty one stays
    await db.execute(
        "INSERT INTO chat_sessions (id, created, updated, channel) VALUES ('dead', ?, ?, 'web')",
        (now - 50 * day, now - 50 * day),
    )
    await db.execute(
        "INSERT INTO chat_messages (session_id, ts, role, content) VALUES ('dead', ?, 'user', 'x')",
        (now - 50 * day,),
    )
    await db.execute(
        "INSERT INTO chat_sessions (id, created, updated, channel) VALUES ('empty', ?, ?, 'web')",
        (now - 45 * day, now - 45 * day),
    )
    await db.execute(
        "INSERT INTO chat_sessions (id, created, updated, channel) VALUES ('newborn', ?, ?, 'web')",
        (now - 5, now - 5),
    )

    deleted = await db.prune(timedelta(days=30), now=now)

    assert deleted["chat_messages"] == 3  # ancient, old, and dead's one
    texts = [r[0] for r in await db.fetchall("SELECT content FROM chat_messages")]
    assert texts == ["fresh"]
    ids = {r[0] for r in await db.fetchall("SELECT id FROM chat_sessions")}
    assert ids == {"live", "newborn"}


async def test_kv_roundtrip(db: Database) -> None:
    assert await db.kv_get("k", default={"d": 1}) == {"d": 1}
    await db.kv_set("k", {"a": [1, 2]})
    await db.kv_set("k", {"a": [3]})
    assert await db.kv_get("k") == {"a": [3]}


async def test_transaction_rollback(db: Database) -> None:
    try:
        async with db.transaction() as conn:
            await conn.execute("INSERT INTO kv (key, value, updated) VALUES ('k', '1', 1)")
            raise RuntimeError("boom")
    except RuntimeError:
        pass
    assert (await db.fetchone("SELECT COUNT(*) FROM kv WHERE key = 'k'"))[0] == 0
    assert await db.ping()


async def test_database_at_schema_4_migrates_to_latest(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "v4.db"
    conn = sqlite3.connect(path)
    for _, _, sql in load_migrations()[:4]:
        conn.executescript(sql)
    conn.execute("PRAGMA user_version = 4")
    conn.execute("INSERT INTO kv (key, value, updated) VALUES ('keep', '1', 1)")
    conn.commit()
    conn.close()

    db = Database(path)
    await db.connect()
    try:
        assert await db.schema_version() == 43
        info = await db.fetchall("PRAGMA table_info(telegram_batch_messages)")
        cols = {r["name"] for r in info}
        assert cols == {"batch_id", "chat_id", "message_id", "created_ts"}
        assert await db.kv_get("keep") == 1
    finally:
        await db.close()


async def test_database_at_schema_5_loses_the_planner_query_table(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "v5.db"
    conn = sqlite3.connect(path)
    for _, _, sql in load_migrations()[:5]:
        conn.executescript(sql)
    conn.execute("PRAGMA user_version = 5")
    conn.commit()
    conn.close()

    db = Database(path)
    await db.connect()
    try:
        assert await db.schema_version() == 43
        assert not await db.fetchall("PRAGMA table_info(prom_queries)")
    finally:
        await db.close()


async def test_schema_18_settings_lose_the_mcp_token_budget(tmp_path: Path) -> None:
    import json
    import sqlite3

    path = tmp_path / "v18.db"
    conn = sqlite3.connect(path)
    for _, _, sql in load_migrations()[:18]:
        conn.executescript(sql)
    conn.execute("PRAGMA user_version = 18")
    stored = {"mcp": {"servers": [], "max_inline_tool_tokens": 1200, "dry_run": True}}
    for key in ("settings", "settings.backup.1"):
        conn.execute(
            "INSERT INTO kv (key, value, updated) VALUES (?, ?, 1)", (key, json.dumps(stored))
        )
    conn.commit()
    conn.close()

    db = Database(path)
    await db.connect()
    try:
        for key in ("settings", "settings.backup.1"):
            assert await db.kv_get(key) == {"mcp": {"servers": [], "dry_run": True}}
    finally:
        await db.close()


async def test_schema_39_keeps_results_per_server_and_loses_the_first_run(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "v39.db"
    conn = sqlite3.connect(path)
    conn.execute("PRAGMA foreign_keys = ON")
    for _, _, sql in load_migrations()[:39]:
        conn.executescript(sql)
    conn.execute("PRAGMA user_version = 39")
    # run 1 as it was stored before levels and repeats (it goes), run 2 with them (it stays)
    conn.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score) "
        "VALUES (1, 'done', 1.0, 'j', 80)"
    )
    conn.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score, levels, attempts) "
        "VALUES (2, 'done', 2.0, 'j', 80, '[\"auto\"]', 1)"
    )
    for model_id, run_id in ((1, 1), (2, 1), (3, 2)):
        conn.execute(
            "INSERT INTO benchmark_models (id, run_id, position, base_url, model, status, phase) "
            "VALUES (?, ?, ?, 'http://a.test/v1', 'm', 'done', '')",
            (model_id, run_id, model_id),
        )
        conn.execute(
            "INSERT INTO benchmark_levels (id, model_id, position, level) VALUES (?, ?, 1, 'auto')",
            (model_id, model_id),
        )
        conn.execute(
            "INSERT INTO benchmark_scenarios (model_id, scenario_id, category, title, score, "
            "checks) VALUES (?, 's', 'tools', 'T', 50.0, '[]')",
            (model_id,),
        )
    conn.commit()
    conn.close()

    db = Database(path)
    await db.connect()
    try:
        runs = await db.fetchall("SELECT id FROM benchmark_runs ORDER BY id")
        assert [r["id"] for r in runs] == [2]
        models = await db.fetchall("SELECT id, server FROM benchmark_models ORDER BY id")
        assert [(r["id"], r["server"]) for r in models] == [(3, None)]  # named at app start
        levels = await db.fetchall("SELECT model_id FROM benchmark_levels")
        assert [r["model_id"] for r in levels] == [3]
        scenarios = await db.fetchall("SELECT model_id FROM benchmark_scenarios")
        assert [r["model_id"] for r in scenarios] == [3]
        # no index on (server, model): no query filters or sorts by it, the page groups the
        # results (v0.22.0 review B7)
        index = await db.fetchall("PRAGMA index_list(benchmark_models)")
        assert sorted(r["name"] for r in index) == ["idx_benchmark_models_run"]
    finally:
        await db.close()


async def test_prune_takes_the_kept_tool_results_with_the_old_messages(db: Database) -> None:
    now = time.time()
    day = 86400
    await db.execute(
        "INSERT INTO chat_sessions (id, created, updated, channel) "
        "VALUES ('live', ?, ?, 'telegram')",
        (now - 90 * day, now - 60),
    )
    await db.execute(
        "INSERT INTO chat_messages (session_id, ts, role, content) VALUES ('live', ?, 'user', 'x')",
        (now - 60,),
    )
    for ref, ts in ((1, now - 90 * day), (2, now - 60)):
        await db.execute(
            "INSERT INTO chat_tool_results (session_id, ref, ts, tool, about, size, body) "
            "VALUES ('live', ?, ?, 'bash', 'ls', 1, x'00')",
            (ref, ts),
        )

    deleted = await db.prune(timedelta(days=30), now=now)

    assert deleted["chat_tool_results"] == 1
    refs = [r[0] for r in await db.fetchall("SELECT ref FROM chat_tool_results")]
    assert refs == [2]
