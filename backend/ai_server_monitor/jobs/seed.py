"""The one-time start-up step of 0.17.0: the gallery's checks and summaries become the owner's
own copies.

It runs on a fresh install and after the upgrade from prompt jobs (migration 0036 left the
tables `jobs_seed_summaries` and `jobs_seed_members` for it), once: the flag in the kv store is
set afterwards, so what the owner deletes never comes back."""

from __future__ import annotations

import logging

from ..db import Database
from .examples import CHECKS, SUMMARIES, Example
from .store import JobStore

log = logging.getLogger(__name__)

FLAG = "jobs.gallery_seeded"


async def seed_gallery(db: Database, store: JobStore) -> bool:
    """Copy the gallery into the owner's jobs unless that was done before. Returns whether it
    ran."""
    if await db.kv_get(FLAG):
        return False
    replace = {
        r["slug"]: bool(r["replace_prompt"])
        for r in await db.fetchall("SELECT slug, replace_prompt FROM jobs_seed_summaries")
    }
    remembered: dict[str, list[str]] = {}
    for r in await db.fetchall(
        "SELECT summary_slug, member_slug FROM jobs_seed_members ORDER BY position"
    ):
        remembered.setdefault(r["summary_slug"], []).append(r["member_slug"])

    for example in CHECKS:
        if example.seed and await store.get(example.slug) is None:
            await store.add_example(example)
    for example in SUMMARIES:
        if example.seed:
            await _seed_summary(db, store, example, replace, remembered)
    # An old summary of the owner's own: its remembered members that are checks now.
    for slug, members in remembered.items():
        job = await store.get(slug)
        if job is not None and job["kind"] == "summary" and not job["members"]:
            await _link(store, slug, members)

    await db.execute("DROP TABLE IF EXISTS jobs_seed_summaries")
    await db.execute("DROP TABLE IF EXISTS jobs_seed_members")
    await db.kv_set(FLAG, True)
    log.info("the gallery of example checks was copied once")
    return True


async def _seed_summary(
    db: Database,
    store: JobStore,
    example: Example,
    replace: dict[str, bool],
    remembered: dict[str, list[str]],
) -> None:
    job = await store.get(example.slug)
    if job is None:
        await store.add_example(example)
        return
    if job["kind"] != "summary":
        return
    if replace.get(example.slug):
        await db.execute(
            "UPDATE jobs SET prompt = ?, example = ?, example_hash = ? WHERE slug = ?",
            (example.text, example.slug, example.content_hash, example.slug),
        )
    wanted = remembered.get(example.slug) or list(example.members)
    await _link(store, example.slug, wanted)


async def _link(store: JobStore, summary: str, members: list[str]) -> None:
    """Make the given checks that exist the summary's members."""
    known = {j["slug"] for j in await store.list() if j["kind"] == "check"}
    chosen = [m for m in dict.fromkeys(members) if m in known]
    if chosen:
        await store.set_members(summary, chosen)
