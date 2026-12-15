"""Step 1 of a summary: one text per check about its runs in the period.

The runs of a check in the period are rendered compactly. Chunk summaries stored earlier that lie
fully inside the period are reused (a non-overlapping set that covers the most runs); the runs
they do not cover are split, in time order, into chunks whose text fits the chunk budget, and
each chunk is summarized by one plain model call and stored. The budget is asked for again before
each call: the server's token count of one chunk can change the check's characters per token
(`llm/rates.py`), and with it the size of the next. When a check ends up with more than
one chunk summary they are combined the same way (groups that fit the budget, one call per
group, stored with the level above their inputs) until one text remains.
"""

from __future__ import annotations

import json
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, tzinfo
from typing import Any

from pydantic_ai.exceptions import ModelContextWindowExceededError

from ..db import Database
from .prompts import chunk_prompt, combine_prompt, render_check_run

NO_RUNS = "No runs in this period."


def chunk_budget(context_window: int, chars_per_token: float) -> int:
    """The characters of input one chunk call gets: half of the model's context window (the
    other half is for the instructions and the answer), at the characters per token measured
    for the check (`llm/rates.py`)."""
    return max(1, int(context_window * chars_per_token / 2))


@dataclass
class Answer:
    """What one chunk call returned."""

    text: str
    model: str | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None


Ask = Callable[[bool, str], Awaitable[Answer]]
"""One plain call of the main model (no tools): (combine, user message) -> its answer. `combine`
selects the instructions of a merge instead of those of a chunk of runs."""


@dataclass
class Piece:
    """A chunk summary: the text about the runs that started in [first, last]."""

    first: float
    last: float
    runs: int
    level: int
    text: str


@dataclass
class CheckText:
    """The result of step 1 for one check."""

    text: str
    reused: int = 0
    """Stored chunk summaries that were used."""
    written: int = 0
    """Chunk summaries written now (also the combined ones)."""


async def period_runs(db: Database, slug: str, start: float, end: float) -> list[dict[str, Any]]:
    """The finished runs of a check that started in [start, end], oldest first, with their
    output (`perf` and `findings` decoded)."""
    rows = await db.fetchall(
        "SELECT started, status, summary, perf, output, error FROM job_runs "
        "WHERE job_slug = ? AND started >= ? AND started <= ? AND status != 'running' "
        "ORDER BY started, id",
        (slug, start, end),
    )
    runs = []
    for row in rows:
        run = dict(row)
        try:
            run["perf"] = json.loads(run["perf"]) if run["perf"] else []
        except ValueError:
            run["perf"] = []
        runs.append(run)
    return runs


async def stored_pieces(db: Database, slug: str, start: float, end: float) -> list[Piece]:
    """The chunk summaries of a check that lie fully inside [start, end]."""
    rows = await db.fetchall(
        "SELECT first_started, last_started, runs, level, text FROM chunk_summaries "
        "WHERE job_slug = ? AND first_started >= ? AND last_started <= ? "
        "ORDER BY first_started, last_started, id",
        (slug, start, end),
    )
    return [
        Piece(r["first_started"], r["last_started"], r["runs"], r["level"], r["text"]) for r in rows
    ]


def best_reuse(pieces: list[Piece], runs: list[dict[str, Any]]) -> list[Piece]:
    """The non-overlapping set of stored pieces that covers the most of `runs`; among equal
    sets the earlier one. Pieces covering none of the runs are not used."""
    starts = [r["started"] for r in runs]
    covered = [sum(1 for t in starts if p.first <= t <= p.last) for p in pieces]
    best: list[tuple[int, list[int]]] = []  # best set ending with piece i: (runs, indexes)
    for i, piece in enumerate(pieces):
        entry = (covered[i], [i])
        for j in range(i):
            if pieces[j].last < piece.first:
                total = best[j][0] + covered[i]
                if total > entry[0]:
                    entry = (total, [*best[j][1], i])
        best.append(entry)
    pick: tuple[int, list[int]] = (0, [])
    for entry in best:
        if entry[0] > pick[0]:
            pick = entry
    return [pieces[i] for i in pick[1] if covered[i]]


def take_chunk(runs: Sequence[dict[str, Any]], budget: int, zone: tzinfo) -> int:
    """How many of `runs` (time order) the next chunk takes: as many as their rendered text fits
    `budget`, at least one (a run longer than the budget is a chunk by itself, sent whole)."""
    size = 0
    for count, run in enumerate(runs):
        size += len(render_check_run(run, zone)) + 1
        if count and size > budget:
            return count
    return len(runs)


def group_pieces(pieces: list[Piece], budget: int) -> list[list[Piece]]:
    """Consecutive pieces in groups whose texts fit `budget`. A group has two pieces at least
    (else a merge would never shrink the list); the last one may stand alone."""
    groups: list[list[Piece]] = []
    size = 0
    for piece in pieces:
        length = len(piece.text) + 1
        if groups and (len(groups[-1]) < 2 or size + length <= budget):
            groups[-1].append(piece)
            size += length
        else:
            groups.append([piece])
            size = length
    return groups


async def save_piece(
    db: Database, slug: str, piece: Piece, answer: Answer, turn: str | None
) -> None:
    await db.execute(
        "INSERT INTO chunk_summaries (job_slug, first_started, last_started, runs, level, text, "
        "model, prompt_tokens, completion_tokens, created, trace_turn) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            slug,
            piece.first,
            piece.last,
            piece.runs,
            piece.level,
            piece.text,
            answer.model,
            answer.prompt_tokens,
            answer.completion_tokens,
            time.time(),
            turn,
        ),
    )


async def summarize_check(
    db: Database,
    ask: Ask,
    *,
    slug: str,
    name: str,
    note: str,
    runs: list[dict[str, Any]],
    start: float,
    end: float,
    budget: Callable[[], int],
    zone: tzinfo = UTC,
    turn: str | None = None,
) -> CheckText:
    """Step 1 for one check: one text about `runs` (its finished runs in [start, end], oldest
    first; each has `started`, `status`, `summary`, `perf` (list), `output`, `error`).

    Stored chunk summaries of `slug` inside the period are reused; the rest is summarized with
    `ask` (one call per chunk) and stored with `turn`; several pieces are merged the same way.
    `budget`: characters of input per call (`chunk_budget`), asked for before each call."""
    if not runs:
        return CheckText(NO_RUNS)
    reuse = best_reuse(await stored_pieces(db, slug, start, end), runs)
    pieces: list[Piece] = []
    written = 0
    # The runs a reused piece does not cover, in the stretches between the reused pieces.
    stretches: list[list[dict[str, Any]]] = [[] for _ in range(len(reuse) + 1)]
    for run in runs:
        index = 0
        for piece in reuse:
            if run["started"] > piece.last:
                index += 1
            elif run["started"] >= piece.first:
                index = -1
                break
        if index >= 0:
            stretches[index].append(run)
    for index in range(len(stretches)):
        rest = stretches[index]
        while rest:
            used = budget()
            count = take_chunk(rest, used, zone)
            chunk = rest[:count]
            try:
                answer = await ask(False, chunk_prompt(name, slug, note, chunk, zone))
            except ModelContextWindowExceededError:
                if budget() >= used:  # the server's numbers did not make the next chunk smaller
                    raise
                continue
            rest = rest[count:]
            piece = Piece(chunk[0]["started"], chunk[-1]["started"], len(chunk), 0, answer.text)
            await save_piece(db, slug, piece, answer, turn)
            pieces.append(piece)
            written += 1
        if index < len(reuse):
            pieces.append(reuse[index])
    while len(pieces) > 1:
        merged: list[Piece] = []
        used = budget()
        groups = group_pieces(pieces, used)
        for position, group in enumerate(groups):
            if len(group) == 1:
                merged.append(group[0])
                continue
            prompt = combine_prompt(
                name, slug, note, [(p.first, p.last, p.runs, p.text) for p in group], zone
            )
            try:
                answer = await ask(True, prompt)
            except ModelContextWindowExceededError:
                if budget() >= used:
                    raise
                # Group again what is left, at the smaller budget.
                pieces = [*merged, *(p for rest_group in groups[position:] for p in rest_group)]
                break
            piece = Piece(
                group[0].first,
                group[-1].last,
                sum(p.runs for p in group),
                max(p.level for p in group) + 1,
                answer.text,
            )
            await save_piece(db, slug, piece, answer, turn)
            merged.append(piece)
            written += 1
        else:
            pieces = merged
    return CheckText(pieces[0].text, reused=len(reuse), written=written)
