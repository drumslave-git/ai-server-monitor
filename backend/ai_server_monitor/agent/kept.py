"""Tool results too big for the model's context, kept whole instead of cut.

A tool result longer than its share of the model's window (`llm/window.TOOL_RESULT_SHARE`) does
not reach the model cut in the middle. The app keeps it whole under an id (r1, r2, ...) and the
model gets a preview of the same size as the share (`preview`): how big it is, its shape when it
is JSON, a sample item, the first part, and the id. The model reads the rest through `bash` with
`stdin: "rN"` (jq, grep, awk, python3 ...), or hands it to the worker (`delegate` with
`results`).

Where they are kept (`KeptResults`, carried to the tools of a run like the window is):
- a chat: the `chat_tool_results` table, for as long as the chat exists (deleted with it; a
  branch copies those kept up to where it branches, under the same ids, so the copied messages'
  "full result: rN" still reads);
- every other run (a check, a summary, a job, a model check): in memory, gone with the run. A
  `delegate` sub-run shares the store of the run that started it.

The limits that are left, each a choice (not measured, not asked for): `ABOUT_CHARS` (200) of a
call shown per line of the chat's list; the sample item of a JSON preview is the first item of
the list (or of the object's first non-empty list), shown whole or not at all, and at most half
of the preview.
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import re
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ..tracing.codec import pack, unpack

if TYPE_CHECKING:
    from ..db import Database
    from .safety import Scrubber

REF = re.compile(r"^r([1-9][0-9]*)$")
"""A kept result's id as the model writes it: r1, r2, ..."""
ABOUT_CHARS = 200
"""How much of the command or the arguments the chat's list of kept results shows per line."""


@dataclass(frozen=True)
class ToolText:
    """A text result in two parts: `body`, the output itself (what is kept whole when it is too
    big), and `footer`, lines about it that always reach the model (bash: the exit code, the
    time it took, a note)."""

    body: str
    footer: str = ""

    def whole(self) -> str:
        return "\n".join(p for p in (self.body.rstrip("\n"), self.footer) if p)


@dataclass(frozen=True)
class Kept:
    """One kept result."""

    ref: str
    tool: str
    about: str
    """The command or the arguments it came from, on one line."""
    size: int
    """Characters of the kept text."""
    ts: float


@dataclass(frozen=True)
class Fitted:
    """A tool result as the model gets it."""

    text: str
    """What the model reads: the result itself, or the preview of the kept one."""
    full: str
    """The whole result, scrubbed (what the call log stores)."""
    kept: Kept | None = None

    @property
    def size(self) -> int:
        """Characters of the whole result (of the kept text, when it was kept)."""
        return self.kept.size if self.kept is not None else len(self.text)


class KeptResults(ABC):
    """Where the kept results of a chat or a run are."""

    where = "run"
    """What the model is told they belong to ("no kept result r9 in this chat")."""

    @abstractmethod
    async def keep(self, tool: str, about: str, text: str) -> Kept:
        """Keep `text` under the next id."""

    @abstractmethod
    async def read(self, ref: str) -> str | None:
        """The kept text of `ref`; None: there is none."""

    @abstractmethod
    async def listing(self) -> list[Kept]:
        """Every kept result, oldest first."""

    async def find(self, ref: str) -> Kept | None:
        return next((k for k in await self.listing() if k.ref == ref), None)


class RunResults(KeptResults):
    """In memory, for one run (and the sub-runs it starts)."""

    def __init__(self) -> None:
        self._items: list[tuple[Kept, str]] = []

    async def keep(self, tool: str, about: str, text: str) -> Kept:
        kept = Kept(f"r{len(self._items) + 1}", tool, one_line(about), len(text), time.time())
        self._items.append((kept, text))
        return kept

    async def read(self, ref: str) -> str | None:
        number = ref_number(ref)
        if number is None or number > len(self._items):
            return None
        return self._items[number - 1][1]

    async def listing(self) -> list[Kept]:
        return [kept for kept, _ in self._items]


class ChatResults(KeptResults):
    """In the database, for one chat. The next id is one more than the chat's highest. Rows go
    with the whole chat, with retention (`db.prune`) and with a regenerated turn
    (`ChatStore.delete_messages`); the id of a deleted turn can be given again."""

    where = "chat"

    def __init__(self, db: Database, session_id: str):
        self.db = db
        self.session_id = session_id

    async def keep(self, tool: str, about: str, text: str) -> Kept:
        about, ts = one_line(about), time.time()
        blob = await asyncio.to_thread(_packed, text)  # (not on the loop, not under the lock)
        # One statement takes the next id and inserts it: parallel calls of one turn get
        # different ids.
        async with self.db.transaction() as conn:
            cur = await conn.execute(
                "INSERT INTO chat_tool_results (session_id, ref, ts, tool, about, size, body) "
                "SELECT ?, COALESCE(MAX(ref), 0) + 1, ?, ?, ?, ?, ? FROM chat_tool_results "
                "WHERE session_id = ? RETURNING ref",
                (self.session_id, ts, tool, about, len(text), blob, self.session_id),
            )
            rows = await cur.fetchall()
        return Kept(f"r{rows[0][0]}", tool, about, len(text), ts)

    async def read(self, ref: str) -> str | None:
        number = ref_number(ref)
        if number is None:
            return None
        row = await self.db.fetchone(
            "SELECT body FROM chat_tool_results WHERE session_id = ? AND ref = ?",
            (self.session_id, number),
        )
        return unpack(row["body"]) if row is not None else None

    async def listing(self) -> list[Kept]:
        rows = await self.db.fetchall(
            "SELECT ref, tool, about, size, ts FROM chat_tool_results WHERE session_id = ? "
            "ORDER BY ref",
            (self.session_id,),
        )
        return [Kept(f"r{r['ref']}", r["tool"], r["about"], r["size"], r["ts"]) for r in rows]


def _utf8(text: str) -> str:
    """`text` with each lone surrogate (JSON from a tool can carry one) as "?": it can be
    encoded as UTF-8 (the table, the request to the model), and is as long as before."""
    return text.encode("utf-8", "replace").decode("utf-8")


def _packed(text: str) -> bytes:
    """`text` packed for the table (`_utf8`: a lone surrogate does not fail the encoding)."""
    return pack(_utf8(text))


def ref_number(ref: str) -> int | None:
    match = REF.match(ref.strip()) if isinstance(ref, str) else None
    return int(match.group(1)) if match else None


def one_line(text: str) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= ABOUT_CHARS else flat[: ABOUT_CHARS - 1] + "…"


def about_call(args: dict[str, Any]) -> str:
    """What a call was, for the list of kept results: its command, else its arguments."""
    command = args.get("command")
    if isinstance(command, str) and command.strip():
        return command
    return json.dumps(args, ensure_ascii=False, default=str, separators=(",", ":"))


# --------------------------------------------------------------------------- the run's store

_current: contextvars.ContextVar[KeptResults | None] = contextvars.ContextVar(
    "asm_kept_results", default=None
)
"""The store of the agent run this task belongs to (set by `runtime.run_agent`, the way the
tracing scope is carried), so `bash` finds what `stdin: "rN"` names without being handed it."""


def use_kept(store: KeptResults) -> None:
    _current.set(store)


def current_kept() -> KeptResults | None:
    return _current.get()


# --------------------------------------------------------------------------- keep or preview


async def fit(
    value: Any,
    *,
    limit: int,
    store: KeptResults,
    tool: str,
    about: str,
    scrub: Scrubber | None = None,
) -> Fitted:
    """`value` (a tool's text, `ToolText` or JSON-able data), scrubbed, as the model gets it:
    whole when it is within `limit` characters (compact JSON for data), else kept in `store`
    and the model gets the preview. Kept is the text itself, the output part of a `ToolText`
    (its footer stays in the preview), or data as indented JSON (line tools can read it).
    The work on a big text (scrubbing, JSON, the preview) runs in a thread, so the loop stays
    free for the other requests."""
    whole, body, data, footer = await asyncio.to_thread(_prepared, value, scrub)
    if len(whole) <= limit:
        return Fitted(whole, whole)
    about = scrub.text(about) if scrub else about
    if data is None:
        data = await asyncio.to_thread(parsed_json, body)
    else:
        body = await asyncio.to_thread(json.dumps, data, ensure_ascii=False, default=str, indent=2)
    kept = await store.keep(tool, about, body)
    text = await asyncio.to_thread(preview, body, kept.ref, limit, value=data, footer=footer)
    return Fitted(_utf8(text), whole, kept)


def _prepared(value: Any, scrub: Scrubber | None) -> tuple[str, str, Any, str]:
    """`value` scrubbed: the whole text the model would get, the body to keep (empty for data,
    which is kept as indented JSON), the data (None for text) and the footer."""
    footer = ""
    data: Any = None
    if isinstance(value, ToolText):
        body = scrub.text(value.body) if scrub else value.body
        footer = scrub.text(value.footer) if scrub else value.footer
        whole = ToolText(body, footer).whole()
    elif isinstance(value, str):
        body = whole = scrub.text(value) if scrub else value
    else:
        data = scrub.clean(value) if scrub else value
        whole = json.dumps(data, ensure_ascii=False, default=str, separators=(",", ":"))
        body = ""
    return _utf8(whole), body, data, footer


def parsed_json(text: str) -> Any:
    """A text that is JSON as a whole (an object or a list): the data; anything else: None."""
    if text.lstrip()[:1] not in ("{", "["):
        return None
    try:
        return json.loads(text)
    except ValueError:
        return None


def preview(text: str, ref: str, limit: int, *, value: Any = None, footer: str = "") -> str:
    """What the model gets of a kept result, within `limit` characters: a header (its size and
    id), for JSON its shape and one sample item (whole, at most half of `limit`; none when it is
    bigger), then the first part
    of `text` in what is left, and the `footer`. The header and the footer always go whole; when
    even they do not fit, the header is only "[full result: rN]" (and a window too small for that
    gets it all the same: without the id the result could not be read)."""
    lines = text.count("\n") + (not text.endswith("\n"))
    header = (
        f"[result too big for the context: {len(text):,} chars, {_count(lines, 'line')} — "
        f"full result: {ref}]"
    )
    tail = f"\n{footer}" if footer else ""
    if len(header) + len(tail) > limit:
        header = f"[full result: {ref}]"
    out = header
    room = limit - len(out) - len(tail)
    if isinstance(value, dict | list):
        shape = shape_line(value, room - 1)
        if shape:
            out += "\n" + shape
            room -= len(shape) + 1
        sample = sample_item(value)
        if sample is not None:
            path, item = sample
            label = f"\nsample item ({path}):\n"
            budget = min(limit // 2, room - len(label))
            text_item = _within(item, budget)
            if text_item is not None:
                out += label + text_item
                room -= len(label) + len(text_item)
    label = "\nfirst part:\n"
    if room > len(label):
        out += label + text[: room - len(label)]
    return out + tail


_COMPACT = json.JSONEncoder(ensure_ascii=False, default=str, separators=(",", ":"))


def _within(item: Any, budget: int) -> str | None:
    """`item` as compact JSON when it is at most `budget` characters, else None; encoding stops
    as soon as it is longer, so a huge item is not written out only to be left out."""
    if isinstance(item, str) and len(item) + 2 > budget:  # its quotes at least
        return None
    parts: list[str] = []
    size = 0
    for part in _COMPACT.iterencode(item):
        size += len(part)
        if size > budget:
            return None
        parts.append(part)
    return "".join(parts)


def _kind(value: Any) -> str:
    if isinstance(value, bool):
        return "true/false"
    if isinstance(value, int | float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return f"list of {_count(len(value), 'item')}"
    if isinstance(value, dict):
        return f"object of {_count(len(value), 'key')}"
    return "null"


def _count(n: int, noun: str) -> str:
    return f"{n:,} {noun}" if n == 1 else f"{n:,} {noun}s"


def shape_line(value: dict[str, Any] | list[Any], room: int) -> str:
    """The top level of JSON in one line within `room` characters: a list's length, or an
    object's keys with their kinds. Keys that do not fit are counted ("… and 12 more keys");
    when not even that fits, nothing."""
    if isinstance(value, list):
        line = f"shape: a list of {_count(len(value), 'item')}"
        return line if len(line) <= room else ""
    head = f"shape: an object of {_count(len(value), 'key')}: "
    parts = [f"{key} ({_kind(item)})" for key, item in value.items()]
    kept: list[str] = []
    for i, part in enumerate(parts):
        rest = len(parts) - i - 1
        more = f", … and {rest:,} more keys" if rest else ""
        if len(head + ", ".join([*kept, part]) + more) > room:
            break
        kept.append(part)
    else:
        line = head + ", ".join(kept)
        return line if len(line) <= room else ""
    more = f"… and {len(parts) - len(kept):,} more keys"
    line = head + ", ".join([*kept, more])
    return line if len(line) <= room else ""


_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def sample_item(value: dict[str, Any] | list[Any]) -> tuple[str, Any] | None:
    """One item to show, with its jq path: a list's first item, or the first item of an
    object's first non-empty list."""
    if isinstance(value, list):
        return (".[0]", value[0]) if value else None
    for key, item in value.items():
        if isinstance(item, list) and item:
            step = f".{key}" if _NAME.match(str(key)) else f".[{json.dumps(key)}]"
            return f"{step}[0]", item[0]
    return None


async def worker_brief(store: KeptResults, refs: list[str], limit: int) -> str:
    """What the worker's task says about the kept results handed to it: a preview of each at
    the worker's own share of its window, and how to read the rest."""
    parts = [
        "Kept results for this task, too big to show whole. Read each in pieces with bash and "
        'stdin: "rN" (sed -n, head -c, jq, python3):'
    ]
    for ref in refs:
        text = await store.read(ref) or ""
        parts.append(preview(text, ref, limit, value=parsed_json(text)))
    return "\n\n".join(parts)


def kept_section(items: list[Kept]) -> str:
    """The chat's instructions about its kept results: one line each."""
    if not items:
        return ""
    lines = [
        "Tool results of this chat kept whole (too big for the context); read one with bash and "
        'stdin: "rN", or hand it to the worker with delegate and results: ["rN"]:'
    ]
    # (a backtick in the model-written command would close the span: it becomes a quote)
    for k in items:
        about = k.about.replace("`", "'")
        lines.append(f"- {k.ref}: {k.tool} `{about}`, {k.size:,} chars")
    return "\n".join(lines)
