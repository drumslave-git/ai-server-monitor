"""Step 1 of a summary: chunk summaries per check (splitting, reuse, combining, storage), and how
the summary run uses them."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap
from ai_server_monitor.db import Database
from ai_server_monitor.jobs.chunks import (
    NO_RUNS,
    Answer,
    Piece,
    best_reuse,
    chunk_budget,
    period_runs,
    summarize_check,
)
from ai_server_monitor.jobs.prompts import chunk_prompt, perf_lines, render_check_run
from ai_server_monitor.llm.rates import START
from ai_server_monitor.llm.rates import current_scope as rate_scope
from ai_server_monitor.tracing import current_scope

from .jobfakes import WARN_OUTPUT, ScriptedModels, ScriptShell
from .test_jobs import make_app, make_summary, run

T0 = 1_800_000_000.0


class FakeAsk:
    """Answers each call with `T<n>` and remembers (combine, message)."""

    def __init__(self, pad: int = 0) -> None:
        self.calls: list[tuple[bool, str]] = []
        self.pad = pad

    async def __call__(self, combine: bool, prompt: str) -> Answer:
        self.calls.append((combine, prompt))
        return Answer(f"T{len(self.calls)}" + "x" * self.pad, "m", 100, 20)


def make_run(i: int, status: str = "ok", value: float | None = None, **fields: Any) -> dict:
    perf = [] if value is None else [{"label": "load", "value": value, "uom": ""}]
    return {
        "started": T0 + i * 60,
        "status": status,
        "summary": f"status text {i}",
        "perf": perf,
        "output": f"status text {i}\nlong line {i}\n",
        "error": None,
        **fields,
    }


async def go(
    db: Database,
    ask: FakeAsk,
    runs: list[dict],
    *,
    budget: int = 100_000,
    note: str = "",
    start: float = T0 - 1,
    end: float = T0 + 86400,
    turn: str | None = "turn1",
) -> Any:
    return await summarize_check(
        db,
        ask,
        slug="storage:usage",
        name="Storage",
        note=note,
        runs=runs,
        start=start,
        end=end,
        budget=lambda: budget,
        turn=turn,
    )


async def rows(db: Database) -> list[dict]:
    got = await db.fetchall("SELECT * FROM chunk_summaries ORDER BY id")
    return [dict(r) for r in got]


async def put(db: Database, first: float, last: float, runs: int, level: int, text: str) -> None:
    await db.execute(
        "INSERT INTO chunk_summaries (job_slug, first_started, last_started, runs, level, text, "
        "created) VALUES ('storage:usage', ?, ?, ?, ?, ?, ?)",
        (first, last, runs, level, text, T0),
    )


# ---------------------------------------------------------------- splitting and combining


def test_the_chunk_budget_is_half_the_context_window_in_characters_at_the_measured_rate() -> None:
    assert chunk_budget(8192, 4.0) == 8192 * 4 // 2
    assert chunk_budget(8192, 1.9) == int(8192 * 1.9 / 2)
    assert chunk_budget(8192, START) == 4096  # nothing counted yet: one character per token
    assert chunk_budget(1, 0.5) == 1  # never zero


async def test_the_budget_is_asked_for_again_before_each_chunk(db: Database) -> None:
    """A rate the server measured during the summary sizes the chunks after it."""
    ask = FakeAsk()
    runs = [make_run(i) for i in range(6)]
    size = len(render_check_run(runs[0])) + 1
    budgets = iter([int(size * 1.5), int(size * 3.5), int(size * 3.5)])
    asked: list[int] = []

    def budget() -> int:
        asked.append(next(budgets, 100_000))
        return asked[-1]

    await summarize_check(
        db,
        ask,
        slug="storage:usage",
        name="Storage",
        note="",
        runs=runs,
        start=T0 - 1,
        end=T0 + 86400,
        budget=budget,
        turn="turn1",
    )
    chunks = [prompt for combine, prompt in ask.calls if not combine]
    assert [sum(f"long line {i}" in c for i in range(6)) for c in chunks] == [1, 3, 2]
    assert len(asked) == 4  # one per chunk, one for the merge


async def test_no_runs_need_no_call(db: Database) -> None:
    ask = FakeAsk()
    result = await go(db, ask, [])
    assert result.text == NO_RUNS and ask.calls == [] and await rows(db) == []


async def test_runs_that_fit_one_chunk_get_one_call_and_a_stored_level_0_row(db: Database) -> None:
    ask = FakeAsk()
    runs = [make_run(i) for i in range(3)]
    result = await go(db, ask, runs)
    assert (result.text, result.reused, result.written) == ("T1", 0, 1)
    assert [c[0] for c in ask.calls] == [False]
    [row] = await rows(db)
    assert (row["job_slug"], row["level"], row["runs"]) == ("storage:usage", 0, 3)
    assert (row["first_started"], row["last_started"]) == (runs[0]["started"], runs[2]["started"])
    assert (row["text"], row["model"], row["trace_turn"]) == ("T1", "m", "turn1")
    assert (row["prompt_tokens"], row["completion_tokens"]) == (100, 20)
    text = ask.calls[0][1]  # every run is in the prompt, in time order
    assert text.index("status text 0") < text.index("status text 1") < text.index("status text 2")
    assert "long line 2" in text


async def test_runs_are_split_greedily_at_the_budget_and_the_pieces_are_combined(
    db: Database,
) -> None:
    ask = FakeAsk()
    runs = [make_run(i) for i in range(5)]
    size = len(render_check_run(runs[0])) + 1
    result = await go(db, ask, runs, budget=int(size * 2.5))  # two runs per chunk
    assert [c[0] for c in ask.calls] == [False, False, False, True]
    assert (result.text, result.written) == ("T4", 4)
    stored = await rows(db)
    assert [(r["level"], r["runs"]) for r in stored] == [(0, 2), (0, 2), (0, 1), (1, 5)]
    assert stored[0]["last_started"] < stored[1]["first_started"]
    assert (stored[3]["first_started"], stored[3]["last_started"]) == (
        runs[0]["started"],
        runs[4]["started"],
    )
    merge = ask.calls[3][1]  # the merge sees the three texts in order
    assert merge.index("T1") < merge.index("T2") < merge.index("T3") and "(1 runs)" in merge


async def test_a_run_longer_than_the_budget_is_a_chunk_by_itself_and_sent_whole(
    db: Database,
) -> None:
    ask = FakeAsk()
    big = make_run(1, output="x\n" + "line\n" * 500)
    result = await go(db, ask, [make_run(0), big, make_run(2)], budget=300)
    assert [c[0] for c in ask.calls[:3]] == [False, False, False]
    assert ask.calls[1][1].count("line") >= 500
    assert result.written >= 3


async def test_combining_always_ends_even_when_the_texts_do_not_fit_the_budget(
    db: Database,
) -> None:
    ask = FakeAsk()
    result = await go(db, ask, [make_run(i) for i in range(4)], budget=1)
    assert result.text.startswith("T") and result.written == 4 + 2 + 1  # 4 chunks, 2 pairs, 1 pair


async def test_groups_of_a_big_merge_are_merged_again_to_one_text(db: Database) -> None:
    runs = [make_run(i) for i in range(6)]
    size = len(render_check_run(runs[0])) + 1
    ask = FakeAsk(pad=size)  # six chunks of one run; their texts are as long as a run
    result = await go(db, ask, runs, budget=size + 1)
    levels = [r["level"] for r in await rows(db)]
    assert levels[:6] == [0] * 6 and max(levels) >= 2  # merged groups were merged again
    assert result.text.startswith(f"T{len(ask.calls)}x")


# ---------------------------------------------------------------- reuse


async def test_a_stored_chunk_inside_the_period_is_reused_and_only_the_rest_is_summarized(
    db: Database,
) -> None:
    runs = [make_run(i) for i in range(6)]
    await put(db, runs[1]["started"], runs[3]["started"], 3, 0, "STORED")
    ask = FakeAsk()
    result = await go(db, ask, runs)
    # runs 0 and 4-5 are new (two chunks), then the three texts are merged in time order
    assert (result.reused, result.written) == (1, 3)
    chunk_calls = [c[1] for c in ask.calls if not c[0]]
    assert len(chunk_calls) == 2
    assert "status text 0" in chunk_calls[0] and "status text 1" not in chunk_calls[0]
    assert "status text 4" in chunk_calls[1] and "status text 3" not in chunk_calls[1]
    merge = ask.calls[-1][1]
    assert merge.index("T1") < merge.index("STORED") < merge.index("T2") and "(3 runs)" in merge
    assert (await rows(db))[-1]["level"] == 1


async def test_one_stored_chunk_covering_all_runs_is_the_text_with_no_call(db: Database) -> None:
    runs = [make_run(i) for i in range(3)]
    await put(db, runs[0]["started"], runs[2]["started"], 3, 0, "STORED")
    ask = FakeAsk()
    result = await go(db, ask, runs)
    assert (result.text, result.reused, result.written) == ("STORED", 1, 0)
    assert ask.calls == []


async def test_a_stored_chunk_reaching_outside_the_period_is_not_reused(db: Database) -> None:
    runs = [make_run(i) for i in range(3)]
    await put(db, runs[0]["started"] - 500, runs[2]["started"], 4, 0, "STARTS EARLIER")
    await put(db, runs[0]["started"], runs[2]["started"] + 500, 4, 0, "ENDS LATER")
    ask = FakeAsk()
    result = await go(db, ask, runs, start=runs[0]["started"], end=runs[2]["started"])
    assert (result.reused, result.written) == (0, 1)
    assert "STARTS EARLIER" not in ask.calls[0][1]


async def test_the_chunks_of_another_check_are_not_reused(db: Database) -> None:
    await db.execute(
        "INSERT INTO chunk_summaries (job_slug, first_started, last_started, runs, level, text, "
        "created) VALUES ('docker:status', ?, ?, 3, 0, 'OTHER', ?)",
        (T0, T0 + 120, T0),
    )
    result = await go(db, FakeAsk(), [make_run(i) for i in range(3)])
    assert result.reused == 0


def test_the_reused_set_does_not_overlap_and_covers_the_most_runs() -> None:
    runs = [make_run(i) for i in range(10)]

    def piece(a: int, b: int, text: str) -> Piece:
        return Piece(runs[a]["started"], runs[b]["started"], b - a + 1, 0, text)

    big, left, right = piece(0, 5, "big"), piece(0, 2, "left"), piece(3, 4, "right")
    tail, overlap = piece(6, 9, "tail"), piece(4, 7, "overlap")
    pieces = sorted([big, left, right, tail, overlap], key=lambda p: (p.first, p.last))
    chosen = best_reuse(pieces, runs)
    assert [p.text for p in chosen] == ["big", "tail"]  # 6 + 4 runs, nothing overlaps
    assert best_reuse([Piece(T0 + 9999, T0 + 99999, 3, 0, "none of ours")], runs) == []


async def test_a_combined_chunk_is_written_one_level_above_its_inputs(db: Database) -> None:
    runs = [make_run(i) for i in range(4)]
    await put(db, runs[0]["started"], runs[1]["started"], 2, 2, "HIGH")
    ask = FakeAsk()
    result = await go(db, ask, runs)
    assert result.written == 2 and [r["level"] for r in await rows(db)] == [2, 0, 3]


async def test_a_second_summary_over_the_same_period_reuses_the_stored_chunks(db: Database) -> None:
    runs = [make_run(i) for i in range(3)]
    first = FakeAsk()
    await go(db, first, runs)
    second = FakeAsk()
    again = await go(db, second, runs)
    assert second.calls == [] and (again.reused, again.written) == (1, 0)
    assert again.text == "T1"


# ---------------------------------------------------------------- the prompt


def test_the_perf_data_of_a_chunk_is_summed_up_in_code_one_line_per_label() -> None:
    runs = [make_run(0, value=1.0), make_run(1, value=2.0), make_run(2, value=6.0)]
    runs[1]["perf"].append({"label": "swap", "value": None, "uom": "%"})
    runs[2]["perf"].append({"label": "disk", "value": 40, "uom": "%"})
    assert perf_lines(runs) == [
        "load: min 1, avg 3, max 6, last 6 (3 values)",
        "disk: min 40%, avg 40%, max 40%, last 40% (1 values)",
    ]


async def test_the_chunk_prompt_has_the_note_the_runs_and_the_metric_lines(db: Database) -> None:
    ask = FakeAsk()
    runs = [
        make_run(0, value=1.0),
        make_run(1, "warn", value=5.0, error="exit code 9", output="x\nWARNING: bad\n  q|y=1\n"),
    ]
    await go(db, ask, runs, note="Swap above 5 is normal here.")
    text = ask.calls[0][1]
    assert "Swap above 5 is normal here." in text
    assert "] warn: status text 1" in text and "error: exit code 9" in text
    assert "perf: load=5" in text and "WARNING: bad" in text
    assert "y=1" not in text  # performance data after a bar is not long text
    assert "load: min 1, avg 3, max 5, last 5 (2 values)" in text
    assert "How to read" not in chunk_prompt("Storage", "storage:usage", "", runs)


async def test_period_runs_are_the_finished_runs_in_the_period_in_time_order(db: Database) -> None:
    for t, status in ((T0 + 30, "ok"), (T0 + 10, "warn"), (T0 + 20, "running"), (T0 + 99, "ok")):
        await db.execute(
            "INSERT INTO job_runs (job_slug, trigger, started, status, perf) "
            "VALUES ('storage:usage', 'schedule', ?, ?, '[{\"label\": \"a\", \"value\": 1}]')",
            (t, status),
        )
    got = await period_runs(db, "storage:usage", T0, T0 + 50)
    assert [(r["started"] - T0, r["status"]) for r in got] == [(10, "warn"), (30, "ok")]
    assert got[0]["perf"][0]["label"] == "a"


# ---------------------------------------------------------------- the summary run


def check_text(models: ScriptedModels) -> str:
    return models.requests[-1]["text"]


def test_the_summary_run_counts_its_chunks_and_traces_them_under_its_turn(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    from .jobfakes import finish

    script_shell.by_slug["storage:usage"] = (1, WARN_OUTPUT)
    turns: list[str | None] = []

    def reply(call: dict[str, Any]) -> str:
        scope = current_scope()
        turns.append(scope.turn if scope else None)
        assert scope is not None and (scope.purpose, scope.link_kind) == ("job", "job")
        assert scope.link_id == "night"
        return "Disk was at 88% all period."

    models.chunk_reply = reply
    models.script = [finish("warn", "Disk.")]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", ["storage:usage", "docker:status"])
        run(client, "storage:usage")
        run(client, "storage:usage")
        summary = run(client, "night")
        assert summary["chunks"] == {"reused": 0, "written": 1}
        assert turns == [summary["trace_turn"]]
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        stored = client.portal.call(ctx.db.fetchall, "SELECT * FROM chunk_summaries")
        assert [(r["job_slug"], r["runs"], r["trace_turn"]) for r in stored] == [
            ("storage:usage", 2, summary["trace_turn"])
        ]
        assert stored[0]["model"] == "big" and stored[0]["text"] == "Disk was at 88% all period."
        # the final input: one section per check with its latest status, counts and step-1 text
        text = check_text(models)
        disk = text.split("(storage:usage)", 1)[1].split("## ", 1)[0]
        assert "\\nlatest run: warn\\n" in disk and "runs in the period: 2 (2 warn)" in disk
        assert "Disk was at 88% all period." in disk and "/dev/sda1" not in disk
        docker = text.split("(docker:status)", 1)[1].split("## ", 1)[0]
        assert "no runs in this period" in docker
        assert {t["slug"]: t["status"] for t in summary["topics"]} == {
            "storage:usage": "warn",
            "docker:status": "none",
        }
        # a second summary over the same runs reuses the stored chunk and writes none
        make_summary(client, "morning", ["storage:usage"])
        models.script = [finish("warn", "Disk.")]
        again = run(client, "morning")
        assert again["chunks"] == {"reused": 1, "written": 0}
        assert len(models.chunks) == 1


def test_the_checks_note_goes_into_the_chunk_call(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    from .jobfakes import finish

    models.script = [finish("ok", "Fine.")]
    with TestClient(make_app(bootstrap)) as client:
        client.patch("/api/jobs/storage:usage", json={"note": "The root disk is always busy."})
        make_summary(client, "night", ["storage:usage"])
        run(client, "storage:usage")
        run(client, "night")
    call = models.chunks[0]
    assert "The root disk is always busy." in call["text"] and call["tools"] == []
    assert call["kind"] == "chunk" and "OK - all fine" in call["text"]


def test_chunk_calls_are_counted_for_their_check_and_sized_by_its_rate(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    """The summary's chunk calls are measured for the member check (`llm/rates.py`), and that
    check's measured rate, not the model's rate over all its calls, sizes its chunks."""
    from .jobfakes import finish

    scopes: list[str] = []

    def reply(call: dict[str, Any]) -> str:
        scopes.append(rate_scope())
        return "Fine."

    models.chunk_reply = reply
    models.script = [finish("ok", "Fine."), finish("ok", "Fine.")]
    with TestClient(make_app(bootstrap)) as client:
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        for _ in range(3):
            run(client, "storage:usage")
        # a dense rate over all the model's calls does not size a check's chunks
        ctx.tracing.rates.observe("big", "", 1, 1000)
        make_summary(client, "night", ["storage:usage"])
        run(client, "night")
        assert scopes == ["storage:usage"]  # the three runs fit one chunk at START
        # the check's own rate does: 0.001 characters per token leaves one run per chunk
        ctx.tracing.rates.observe("big", "storage:usage", 1, 1000)
        client.portal.call(ctx.db.execute, "DELETE FROM chunk_summaries")
        make_summary(client, "morning", ["storage:usage"])
        run(client, "morning")
    # one chunk, then three and the merges of their notes, all counted for the check
    kinds = [c["kind"] for c in models.chunks]
    assert kinds[:4] == ["chunk"] * 4 and kinds[4:] and set(kinds[4:]) == {"combine"}
    assert scopes == ["storage:usage"] * len(kinds)


def test_a_cancelled_summary_keeps_the_chunks_it_finished_and_stores_the_stop(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    models.chunk_delay = 30.0
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", ["storage:usage"])
        run(client, "storage:usage")
        jobs = client.app.state.ctx.jobs  # type: ignore[union-attr]

        async def stop() -> dict[str, Any]:
            run_id = await jobs.start("night", "schedule")
            for _ in range(200):
                if models.chunks:
                    break
                await asyncio.sleep(0.05)
            assert models.chunks, "the chunk call never started"
            await jobs.cancel_scheduled("LLM paused", kind="summary")
            return await jobs.store.get_run(run_id)

        stopped = client.portal.call(stop)
        assert stopped["status"] == "error" and "LLM paused" in stopped["error"]
        db = client.app.state.ctx.db  # type: ignore[union-attr]
        assert client.portal.call(db.fetchall, "SELECT * FROM chunk_summaries") == []
