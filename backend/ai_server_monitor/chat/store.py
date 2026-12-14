"""Chat persistence: sessions and their messages (including tool calls and results)."""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import Callable
from typing import Any

from ..db import Database

TITLE_LENGTH = 60


def make_title(message: str, limit: int = TITLE_LENGTH) -> str:
    """One-line session title: the message with whitespace collapsed, cut at a word boundary."""
    text = " ".join(message.split())
    if len(text) <= limit:
        return text
    cut = text[: limit - 1]
    if text[limit - 1] != " " and " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip(" ,.;:-") + "…"


NAMED_REF = "COALESCE(json_extract(meta, '$.ref'), json_extract(meta, '$.run.ref'))"
"""SQL: the kept result a stored message names (`r3`): a tool result's or a Run card's."""


def _message(row: Any) -> dict[str, Any]:
    out = dict(row)
    for key in ("tool_calls", "meta"):
        out[key] = json.loads(out[key]) if out.get(key) else None
    return out


class ChatStore:
    def __init__(self, db: Database):
        self.db = db

    async def create_session(self, title: str, channel: str = "web") -> str:
        session_id = uuid.uuid4().hex
        now = time.time()
        await self.db.execute(
            "INSERT INTO chat_sessions (id, created, updated, channel, title) "
            "VALUES (?, ?, ?, ?, ?)",
            (session_id, now, now, channel, make_title(title)),
        )
        return session_id

    async def set_title(self, session_id: str, title: str) -> None:
        # (does not touch `updated`: a title is not new activity)
        await self.db.execute(
            "UPDATE chat_sessions SET title = ? WHERE id = ?", (title[:200], session_id)
        )

    async def session_exists(self, session_id: str) -> bool:
        row = await self.db.fetchone("SELECT 1 FROM chat_sessions WHERE id = ?", (session_id,))
        return row is not None

    async def session_updated(self, session_id: str) -> float | None:
        """When the session last got a message (None = no such session)."""
        row = await self.db.fetchone(
            "SELECT updated FROM chat_sessions WHERE id = ?", (session_id,)
        )
        return float(row["updated"]) if row else None

    async def add_message(
        self,
        session_id: str,
        role: str,
        content: str | None,
        *,
        tool_calls: list[dict[str, Any]] | None = None,
        tool_call_id: str | None = None,
        name: str | None = None,
        meta: dict[str, Any] | None = None,
        thinking: str | None = None,
        narration: str | None = None,
    ) -> int:
        """`thinking` and `narration` are shown to the owner and never replayed to the model:
        the reasoning of the step the message belongs to, and the text streamed before a tool
        call."""
        now = time.time()
        message_id = await self.db.execute(
            "INSERT INTO chat_messages (session_id, ts, role, content, tool_calls, tool_call_id, "
            "name, meta, thinking, narration) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                session_id,
                now,
                role,
                content,
                json.dumps(tool_calls) if tool_calls else None,
                tool_call_id,
                name,
                json.dumps(meta) if meta else None,
                thinking or None,
                narration or None,
            ),
        )
        await self.db.execute(
            "UPDATE chat_sessions SET updated = ? WHERE id = ?", (now, session_id)
        )
        return message_id

    async def update_message(self, message_id: int, content: str, meta: dict[str, Any]) -> None:
        await self.db.execute(
            "UPDATE chat_messages SET content = ?, meta = ? WHERE id = ?",
            (content, json.dumps(meta), message_id),
        )

    async def waiting_note(self, session_id: str, action_ids: set[int]) -> dict[str, Any] | None:
        """The newest assistant message of the session that waits for one of these actions."""
        rows = await self.db.fetchall(
            "SELECT * FROM chat_messages WHERE session_id = ? AND role = 'assistant' "
            "AND meta LIKE '%waiting_for%' ORDER BY id DESC LIMIT 20",
            (session_id,),
        )
        for row in rows:
            message = _message(row)
            if set((message["meta"] or {}).get("waiting_for") or []) & action_ids:
                return message
        return None

    async def card_note(self, session_id: str, card_id: int) -> dict[str, Any] | None:
        """The assistant message of the session that says it waits for this card."""
        rows = await self.db.fetchall(
            "SELECT * FROM chat_messages WHERE session_id = ? AND role = 'assistant' "
            "AND meta LIKE '%\"cards\"%' ORDER BY id DESC LIMIT 20",
            (session_id,),
        )
        for row in rows:
            message = _message(row)
            if card_id in ((message["meta"] or {}).get("cards") or []):
                return message
        return None

    async def history(self, session_id: str, before: int | None = None) -> list[dict[str, Any]]:
        """All user/assistant texts of the conversation as LLM messages (tool traffic of earlier
        turns is kept in the database for display but not replayed to the model). A user message
        with attachments is kept even when its text is empty; its `meta` says what was attached
        (the engine builds what the model reads from both). What does not fit the model's window
        is compacted by the run (`agent/compaction.py`). `before`: only the messages older than
        that one."""
        rows = await self.db.fetchall(
            "SELECT role, content, meta FROM chat_messages WHERE session_id = ? "
            "AND (? IS NULL OR id < ?) "
            "AND role IN ('user', 'assistant') AND ((content IS NOT NULL AND content != '') "
            "OR (role = 'user' AND json_valid(meta) "
            "AND json_type(meta, '$.attachments') = 'array')) ORDER BY id",
            (session_id, before, before),
        )
        out: list[dict[str, Any]] = []
        for r in rows:
            item: dict[str, Any] = {"role": r["role"], "content": r["content"] or ""}
            if r["role"] == "user" and r["meta"]:
                meta = json.loads(r["meta"])
                if meta.get("attachments"):
                    item["meta"] = {"attachments": meta["attachments"]}
            out.append(item)
        return out

    async def attachment(self, session_id: str, attachment_id: str) -> dict[str, Any] | None:
        """The `meta.attachments` entry of this conversation with that id."""
        rows = await self.db.fetchall(
            "SELECT meta FROM chat_messages WHERE session_id = ? AND role = 'user' "
            "AND json_valid(meta) AND json_type(meta, '$.attachments') = 'array'",
            (session_id,),
        )
        for row in rows:
            for item in json.loads(row["meta"])["attachments"]:
                if item.get("id") == attachment_id:
                    return item
        return None

    async def loaded_domains(self, session_id: str) -> list[str]:
        """The MCP domains the model loaded (`load_capability`) in earlier turns of this
        conversation (turn log: assistant message meta `mcp_domains.loaded`)."""
        rows = await self.db.fetchall(
            "SELECT DISTINCT value AS name FROM chat_messages, "
            "json_each(json_extract(meta, '$.mcp_domains.loaded')) "
            "WHERE session_id = ? AND role = 'assistant' AND json_valid(meta)",
            (session_id,),
        )
        return sorted(r["name"] for r in rows)

    async def used_tools(self, session_id: str, limit: int = 60) -> list[str]:
        """Names of the tools called in this conversation (newest results first, distinct)."""
        rows = await self.db.fetchall(
            "SELECT name FROM chat_messages WHERE session_id = ? AND role = 'tool' "
            "AND name IS NOT NULL ORDER BY id DESC LIMIT ?",
            (session_id, limit),
        )
        return list(dict.fromkeys(r["name"] for r in rows))

    async def list_sessions(
        self, limit: int = 50, offset: int = 0, channel: str | None = None
    ) -> tuple[list[dict[str, Any]], int]:
        total = await self.db.fetchone(
            "SELECT COUNT(*) AS n FROM chat_sessions WHERE (? IS NULL OR channel = ?)",
            (channel, channel),
        )
        rows = await self.db.fetchall(
            "SELECT s.id, s.created, s.updated, s.channel, s.title, "
            "(SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id "
            " AND m.role IN ('user', 'assistant') "
            " AND m.content IS NOT NULL AND m.content != '') AS messages "
            "FROM chat_sessions s WHERE (? IS NULL OR s.channel = ?) "
            "ORDER BY s.updated DESC LIMIT ? OFFSET ?",
            (channel, channel, limit, offset),
        )
        return [dict(r) for r in rows], int(total["n"]) if total else 0

    async def get_session(self, session_id: str) -> dict[str, Any] | None:
        row = await self.db.fetchone(
            "SELECT id, created, updated, channel, title FROM chat_sessions WHERE id = ?",
            (session_id,),
        )
        if row is None:
            return None
        messages = await self.db.fetchall(
            "SELECT id, ts, role, content, tool_calls, tool_call_id, name, meta, thinking, "
            "narration FROM chat_messages WHERE session_id = ? ORDER BY id",
            (session_id,),
        )
        return {**dict(row), "messages": [_message(m) for m in messages]}

    async def turn(self, session_id: str, message_id: int) -> dict[str, Any] | None:
        """The turn holding a message: the question before it and every message up to the
        next question (`messages`, the question first); `last` says no question follows. None:
        no such message in the session, or no question before it."""
        here = await self.db.fetchone(
            "SELECT 1 FROM chat_messages WHERE id = ? AND session_id = ?", (message_id, session_id)
        )
        start = await self.db.fetchone(
            "SELECT id FROM chat_messages WHERE session_id = ? AND role = 'user' AND id <= ? "
            "ORDER BY id DESC LIMIT 1",
            (session_id, message_id),
        )
        if here is None or start is None:
            return None
        end = await self.db.fetchone(
            "SELECT id FROM chat_messages WHERE session_id = ? AND role = 'user' AND id > ? "
            "ORDER BY id LIMIT 1",
            (session_id, start["id"]),
        )
        rows = await self.db.fetchall(
            "SELECT * FROM chat_messages WHERE session_id = ? AND id >= ? "
            "AND (? IS NULL OR id < ?) ORDER BY id",
            (session_id, start["id"], end["id"] if end else None, end["id"] if end else None),
        )
        return {"messages": [_message(r) for r in rows], "last": end is None}

    async def delete_messages(self, session_id: str, ids: list[int]) -> None:
        """Deletes these messages, the cards asked by their tool calls, and the tool results
        kept whole since the message before the first of them (the turn's own, whether or not
        a message names them: a worker's are named by none)."""
        if not ids:
            return
        marks = ",".join("?" * len(ids))
        async with self.db.transaction() as conn:
            # (the time the turn began: its question, the message before the first deleted one;
            # else the first deleted message itself)
            cur = await conn.execute(
                "SELECT COALESCE((SELECT MAX(ts) FROM chat_messages WHERE session_id = ? "
                f"AND id < (SELECT MIN(id) FROM chat_messages WHERE id IN ({marks}))), "
                f"(SELECT MIN(ts) FROM chat_messages WHERE id IN ({marks})))",
                (session_id, *ids, *ids),
            )
            row = await cur.fetchone()
            if row is not None and row[0] is not None:
                await conn.execute(
                    "DELETE FROM chat_tool_results WHERE session_id = ? AND ts >= ?",
                    (session_id, row[0]),
                )
            await conn.execute(
                "DELETE FROM chat_cards WHERE session_id = ? AND call_id IN ("
                "SELECT json_extract(c.value, '$.id') FROM chat_messages m, "
                f"json_each(m.tool_calls) c WHERE m.id IN ({marks}) AND json_valid(m.tool_calls))",
                (session_id, *ids),
            )
            await conn.execute(
                f"DELETE FROM chat_messages WHERE session_id = ? AND id IN ({marks})",
                (session_id, *ids),
            )

    async def copy_session(
        self,
        session_id: str,
        upto: int,
        meta_of: Callable[[dict[str, Any], str], dict[str, Any]],
    ) -> tuple[str, list[dict[str, Any]]]:
        """A new session with the messages of this one up to message `upto` (with it), the
        answered cards their tool calls asked, and the tool results kept whole by then that no
        later message names (same ids: the copied previews name them). `meta_of(meta, new
        session id)` gives the meta a copied question with attachments gets (its files in the
        new session). Returns the new id and the copied questions' old meta (to copy their
        files)."""
        source = await self.db.fetchone(
            "SELECT channel, title FROM chat_sessions WHERE id = ?", (session_id,)
        )
        rows = await self.db.fetchall(
            "SELECT * FROM chat_messages WHERE session_id = ? AND id <= ? ORDER BY id",
            (session_id, upto),
        )
        messages = [_message(r) for r in rows]
        calls = {c["id"] for m in messages for c in (m["tool_calls"] or []) if isinstance(c, dict)}
        cards = await self.db.fetchall(
            "SELECT * FROM chat_cards WHERE session_id = ? AND status = 'answered'",
            (session_id,),
        )
        new_id = uuid.uuid4().hex
        now = time.time()
        copied: list[dict[str, Any]] = []
        async with self.db.transaction() as conn:
            await conn.execute(
                "INSERT INTO chat_sessions (id, created, updated, channel, title) "
                "VALUES (?, ?, ?, ?, ?)",
                (new_id, now, now, "web", source["title"] if source else None),
            )
            card_ids: dict[int, int] = {}
            for card in cards:
                if card["call_id"] not in calls:
                    continue
                cur = await conn.execute(
                    "INSERT INTO chat_cards (session_id, run_id, call_id, created, source, "
                    "questions, status, answers, answered, answered_via) "
                    "VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        new_id,
                        card["call_id"],
                        card["created"],
                        card["source"],
                        card["questions"],
                        card["status"],
                        card["answers"],
                        card["answered"],
                        card["answered_via"],
                    ),
                )
                card_ids[int(card["id"])] = int(cur.lastrowid or 0)
            for m in messages:
                meta = m["meta"]
                if meta and m["role"] == "user" and meta.get("attachments"):
                    copied.append(meta)
                    meta = meta_of(meta, new_id)
                if meta and meta.get("cards"):
                    meta = {**meta, "cards": [card_ids[i] for i in meta["cards"] if i in card_ids]}
                await conn.execute(
                    "INSERT INTO chat_messages (session_id, ts, role, content, tool_calls, "
                    "tool_call_id, name, meta, thinking, narration) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        new_id,
                        m["ts"],
                        m["role"],
                        m["content"],
                        json.dumps(m["tool_calls"]) if m["tool_calls"] else None,
                        m["tool_call_id"],
                        m["name"],
                        json.dumps(meta) if meta else None,
                        m["thinking"],
                        m["narration"],
                    ),
                )
            if messages:
                # Kept by the time of the last copied message, less those a later message names
                # (tool result meta `ref`, Run card meta `run.ref`): the Run button keeps its
                # result before its card waits for the turn being answered, so that result can
                # be older than the branch point while its card comes after it.
                await conn.execute(
                    "INSERT INTO chat_tool_results (session_id, ref, ts, tool, about, size, body) "
                    "SELECT ?, ref, ts, tool, about, size, body FROM chat_tool_results "
                    "WHERE session_id = ? AND ts <= ? AND 'r' || ref NOT IN ("
                    f"SELECT {NAMED_REF} FROM chat_messages WHERE session_id = ? AND id > ? "
                    f"AND json_valid(meta) AND {NAMED_REF} IS NOT NULL)",
                    (new_id, session_id, messages[-1]["ts"], session_id, upto),
                )
        return new_id, copied

    async def delete_session(self, session_id: str) -> bool:
        # Messages go with it (ON DELETE CASCADE).
        return await self.db.write("DELETE FROM chat_sessions WHERE id = ?", (session_id,)) > 0
