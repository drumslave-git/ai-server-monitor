"""Telegram bot: chat, approval buttons, job commands, the summaries.

Built on python-telegram-bot, run inside the app's own event loop (no `run_polling()`): long
polling, no webhook, because the server sits behind a reverse proxy and nothing needs to be
reachable from outside. Only chats on the allowlist are served; everything else is ignored
without a reply. The one exception is `/id`: it answers in any chat (so the id to put on the
allowlist can be found), at most once per `ID_COOLDOWN` seconds per chat. The bot token is only
ever used to build request URLs: it is not logged, and errors never contain request URLs.

Text with the model's Markdown in it (chat answers, run results, the summary, /status, the
explain header, approvals) is built as Markdown, the code-built parts escaped, and sent as
plain text plus entities made by telegramify-markdown, which also splits it below Telegram's
4096 limit. Messages built only by code are sent as HTML (only `&`, `<`, `>` need escaping)
and split on paragraph boundaries.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import html
import json
import logging
import re
import time
from typing import TYPE_CHECKING, Any

import httpx
import pyromark
from telegram import (
    BotCommand,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    Message,
    MessageEntity,
    Update,
)
from telegram.constants import ParseMode
from telegram.error import BadRequest, InvalidToken, TelegramError
from telegram.ext import (
    Application,
    ApplicationBuilder,
    ApplicationHandlerStop,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    TypeHandler,
    filters,
)
from telegram.request import HTTPXRequest
from telegramify_markdown import RenderConfig, convert, split_entities
from telegramify_markdown.converter import STANDARD_OPTIONS

from ..actions import ActionError, Conflict, NotFound
from ..actions.service import outcome_text
from ..benchmarks.lock import BenchmarkRunning
from ..chat import attachments
from ..chat import explain as explaining
from ..chat.cards import Answer, answer_line
from ..chat.engine import WAITING_FOR_CARD, CardClosed
from ..config import TelegramSettings
from ..emergency import REFUSED, TELEGRAM_LINE, EmergencyStopped
from ..jobs.prompts import schedule_text
from ..jobs.proposals import ProposalError, ProposalNotFound
from ..jobs.status import headline, job_status

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)
# httpx logs every request URL at INFO, and a Telegram URL contains the bot token.
logging.getLogger("httpx").setLevel(logging.WARNING)

MESSAGE_LIMIT = 4096
POLL_TIMEOUT = 25
BACKOFF_MAX = 60.0
TYPING_EVERY = 4.0
APPROVAL_DEBOUNCE = 30.0
"""Seconds an approval waits before it is announced: requests of the same run that arrive in
this window end up in one message instead of several."""
MESSAGE_ITEMS = 10
"""How many items an approval message lists (the rest is "+N more")."""
SUMMARY_ITEMS = 8
"""How many warnings a summary message lists (the rest is "+N more")."""
SUMMARY_KEY = "telegram.summary_seen"
"""kv key (+ ":" + the summary's slug): status and warnings of its last run, for notify
"changed" (kept in the database, so a restart does not resend it)."""
CHECK_ITEMS = 10
"""How many findings a check's message lists (the rest is "+N more")."""
NOTIFY_ON = {"always": ("ok", "warn", "crit", "error"), "warn_crit": ("warn", "crit", "error")}
"""A job's `notify` → the run statuses that are sent (changed: as the previous run tells;
never: none)."""
STOP_GRACE = 10.0
"""Seconds a stopping bot lets running handlers finish before they are cancelled."""
HELP = (
    "<b>AI Server Monitor</b>\n"
    "Just write a question to chat about the server.\n\n"
    "/status — overall status and the last result of every job\n"
    "/jobs — the jobs and when they run next\n"
    "/run &lt;job&gt; — run one job now and show its result\n"
    "/summary — pick a summary to run now; /summary &lt;name&gt; runs that one\n"
    "/approvals — actions waiting for your decision\n"
    "/new — start a fresh chat (the old one stays in the web Chat list)\n"
    "/id — this chat's id (works in any chat)\n"
    "/help — this text"
)
COMMANDS = [
    BotCommand("status", "Overall status and last job results"),
    BotCommand("jobs", "List the jobs and their next runs"),
    BotCommand("run", "Run a job now: /run <job>"),
    BotCommand("summary", "Run a summary now: /summary [name]"),
    BotCommand("approvals", "Actions waiting for approval"),
    BotCommand("new", "Start a fresh chat"),
    BotCommand("stop", "Emergency stop: cancel everything, nothing runs"),
    BotCommand("release", "Release the emergency stop"),
    BotCommand("id", "Show this chat's id"),
    BotCommand("help", "What I can do"),
]
ID_COOLDOWN = 10.0
"""Seconds between two /id answers in the same chat: it works for everybody, so it is limited."""
ICONS = {"ok": "✅", "warn": "⚠️", "crit": "🔴", "error": "❗"}
ORIGINS = {"user": "by user", "llm": "by LLM"}
"""Where a job comes from, in the words of the web UI."""
WORDS = {"ok": "OK", "warn": "Warning", "crit": "Critical", "error": "Error"}


# --------------------------------------------------------------------------- formatting


def _render_config() -> RenderConfig:
    """telegramify-markdown's settings: headings stay bold and underlined, without the symbol
    (📌, ✏️, …) it puts in front of them by default."""
    config = RenderConfig.isolated()
    for level in range(1, 7):
        setattr(config.markdown_symbol, f"heading_level_{level}", "")
    return config


RENDER = _render_config()


def md_escape(text: str) -> str:
    """`text` as literal Markdown: every ASCII punctuation character backslash-escaped, which
    CommonMark reads as that character."""
    return re.sub(r"([!-/:-@\[-`{-~])", r"\\\1", text)


def md_code(text: str) -> str:
    """`text` as an inline code span: fenced by more backticks than it holds in a row."""
    fence = "`" * (max((len(run) for run in re.findall(r"`+", text)), default=0) + 1)
    return f"{fence} {text} {fence}"


def _literal_html(markdown: str) -> str:
    """`markdown` with its HTML escaped into literal text. telegramify-markdown drops HTML, and
    a server's `<none>:<none>` or `<unknown>` has to show; what is code is left alone. The
    package's own parser (pyromark, same options) decides what is HTML and what is code."""
    if "<" not in markdown:
        return markdown
    source = markdown.encode("utf-8")  # pyromark's ranges count UTF-8 bytes
    parts, cursor = [], 0
    for event, span in pyromark.events_with_range(markdown, options=STANDARD_OPTIONS):
        if isinstance(event, dict) and ("Html" in event or "InlineHtml" in event):
            parts.append(source[cursor : span["start"]].decode("utf-8"))
            parts.append(md_escape(source[span["start"] : span["end"]].decode("utf-8")))
            cursor = span["end"]
    parts.append(source[cursor:].decode("utf-8"))
    return "".join(parts)


def md_cut(markdown: str, limit: int) -> str:
    """The first `limit` characters of `markdown`; a code span the cut would break is left out
    whole, so its opening backticks do not show as text (pyromark, the package's parser)."""
    if len(markdown) <= limit:
        return markdown
    end = len(markdown[:limit].encode("utf-8"))  # pyromark's ranges count UTF-8 bytes
    for event, span in pyromark.events_with_range(markdown, options=STANDARD_OPTIONS):
        if isinstance(event, dict) and "Code" in event and span["start"] < end < span["end"]:
            return markdown.encode("utf-8")[: span["start"]].decode("utf-8")
    return markdown[:limit]


def _convert(markdown: str) -> tuple[str, list[Any]]:
    """Markdown → (text, entities). The package's LaTeX pass (`\\(…\\)` → math) is off: it
    rewrites shell code such as `find \\( … \\)` inside code blocks."""
    return convert(_literal_html(markdown), latex_escape=False, config=RENDER)


def markdown_messages(
    markdown: str, limit: int = MESSAGE_LIMIT
) -> list[tuple[str, list[MessageEntity]]]:
    """Markdown → (text, entities) messages of at most `limit` UTF-16 units, converted and
    split by telegramify-markdown (a code block at a boundary can be cut into two blocks)."""
    text, entities = _convert(markdown)
    return [
        (piece, _entities(piece_entities))
        for piece, piece_entities in split_entities(text, entities, limit)
    ]


def _entities(entities: list[Any]) -> list[MessageEntity]:
    """telegramify-markdown's entities as python-telegram-bot's."""
    return [MessageEntity(**entity.to_dict()) for entity in entities]


def split_message(text: str, limit: int = MESSAGE_LIMIT) -> list[str]:
    """Pieces of at most `limit` characters, cut at paragraph boundaries where possible
    (then at line ends, then anywhere)."""
    pieces: list[str] = []
    current = ""
    for block in text.split("\n\n"):
        for part in _hard_split(block, limit):
            candidate = f"{current}\n\n{part}" if current else part
            if len(candidate) <= limit:
                current = candidate
            else:
                pieces.append(current)
                current = part
    if current:
        pieces.append(current)
    return pieces or [""]


def _hard_split(block: str, limit: int) -> list[str]:
    if len(block) <= limit:
        return [block]
    parts: list[str] = []
    current = ""
    for line in block.split("\n"):
        while len(line) > limit:
            if current:
                parts.append(current)
                current = ""
            parts.append(line[:limit])
            line = line[limit:]
        candidate = f"{current}\n{line}" if current else line
        if len(candidate) <= limit:
            current = candidate
        else:
            parts.append(current)
            current = line
    if current:
        parts.append(current)
    return parts


def _one_line(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _command(text: str) -> tuple[str, str] | None:
    """("id", "") for "/ID", ("id", "mybot") for "/id@mybot args"; None for plain text."""
    if not text.startswith("/"):
        return None
    word = text.split(maxsplit=1)[0][1:]
    name, _, target = word.partition("@")
    return name.lower(), target


def _age(ts: float | None, now: float) -> str:
    if ts is None:
        return "never"
    seconds = max(now - ts, 0)
    if seconds < 90:
        return "just now"
    if seconds < 5400:
        return f"{round(seconds / 60)} min ago"
    if seconds < 172800:
        return f"{round(seconds / 3600)} h ago"
    return f"{round(seconds / 86400)} d ago"


def _in(ts: float | None, now: float) -> str:
    seconds = (ts or now) - now
    if seconds < 90:
        return "in under 2 min"
    if seconds < 5400:
        return f"in {round(seconds / 60)} min"
    if seconds < 172800:
        return f"in {round(seconds / 3600)} h"
    return f"in {round(seconds / 86400)} d"


def _outcome_line(view: dict[str, Any]) -> str:
    """ "Approved by @name: 37 executed, 2 failed, 1 deferred". The same text whichever path
    (button callback or bus event) edits the message."""
    decision = str(view.get("decision") or "")
    decided_by = str(view.get("decided_by") or "")
    by = f"@{decided_by[9:]}" if decided_by.startswith("telegram:") else decided_by
    verb = {"approve": "Approved", "reject": "Rejected", "expired": "Expired"}.get(decision, "Done")
    counts = {k: v for k, v in (view.get("counts") or {}).items() if k != "pending"}
    tail = f": {outcome_text(counts)}{view.get('queue_note') or ''}" if counts else ""
    who = f" by {by}" if by and decision != "expired" else ""
    return f"{verb}{who}{tail}"


def _attention(run: dict[str, Any]) -> list[dict[str, Any]]:
    """The findings that need attention (warn, crit); info is left out."""
    return [f for f in run.get("findings") or [] if f.get("severity") in ("warn", "crit")]


def _finding_lines(findings: list[dict[str, Any]], limit: int) -> list[str]:
    """Markdown lines: title and detail are the model's text, the evidence is a code span."""
    lines = []
    for f in findings[:limit]:
        icon = ICONS["crit"] if f.get("severity") == "crit" else ICONS["warn"]
        detail = _one_line(str(f.get("detail") or ""), 120)
        lines.append(
            f"• {icon} {_one_line(str(f.get('title') or ''), 120)}"
            + (f" — {detail}" if detail else "")
            + (" _(not confirmed by command output)_" if f.get("verified") is False else "")
        )
        evidence = [str(e) for e in f.get("evidence") or [] if str(e).strip()]
        if evidence:
            lines.append(md_code(_one_line(evidence[0], 120)))
    if len(findings) > limit:
        lines.append(md_escape(f"+{len(findings) - limit} more"))
    return lines


def _run_text(text: str, status: str) -> str:
    """A run's text as Markdown: the model's summary as it is; a failed run's text is the
    app's own error message, escaped."""
    return md_escape(text) if status == "error" else text


def summary_message(run: dict[str, Any], name: str | None = None) -> str:
    """Status, headline and the warnings of a summary run (Markdown); `name` = the summary's or
    job's name, shown first."""
    status = str(run.get("status") or "error")
    first = _run_text(_one_line(headline(run), 300), status)
    title = f"{md_escape(name)}: " if name else ""
    lines = [
        f"{ICONS.get(status, '❔')} **{title}{WORDS.get(status, status)}**"
        + (f" — {first}" if first else "")
    ]
    for topic in run.get("topics") or []:  # one line per check, the fine ones too
        icon = ICONS.get(str(topic.get("status")), "▫️")
        clause = _one_line(str(topic.get("clause") or ""), 120)
        lines.append(f"{icon} {md_escape(str(topic.get('slug') or ''))}: {clause}")
    attention = _attention(run)
    if attention:
        lines.append("")
        lines.extend(_finding_lines(attention, SUMMARY_ITEMS))
    return "\n".join(lines)


def check_message(name: str, run: dict[str, Any]) -> str:
    """A check's run (Markdown): its name, status, the status text and one line per finding
    (its title)."""
    status = str(run.get("status") or "error")
    lines = [f"{ICONS.get(status, '❔')} **{md_escape(name)}** — {WORDS.get(status, status)}"]
    text = (run.get("summary") or "").strip() or (run.get("error") or "").strip()
    if text:
        lines += ["", md_escape(_one_line(text, 300))]
    findings = run.get("findings") or []
    if findings:
        lines.append("")
        for f in findings[:CHECK_ITEMS]:
            icon = {"crit": ICONS["crit"], "warn": ICONS["warn"]}.get(f.get("severity"), "•")
            lines.append(f"{icon} {md_escape(_one_line(str(f.get('title') or ''), 120))}")
        if len(findings) > CHECK_ITEMS:
            lines.append(md_escape(f"+{len(findings) - CHECK_ITEMS} more"))
    return "\n".join(lines)


def check_changed(run: dict[str, Any], previous: dict[str, Any] | None) -> bool:
    """notify "changed": the status or the set of finding titles differs from the check's
    previous run (a check without one counts as changed)."""
    if previous is None:
        return True

    def key(r: dict[str, Any]) -> tuple[Any, frozenset[str]]:
        return r.get("status"), frozenset(
            str(f.get("title") or "") for f in r.get("findings") or []
        )

    return key(run) != key(previous)


def run_message(name: str, run: dict[str, Any]) -> str:
    """The result of a run a person asked for: its summary text and all findings (Markdown)."""
    status = str(run.get("status") or "error")
    lines = [f"{ICONS.get(status, '❔')} **{md_escape(name)}** — {WORDS.get(status, status)}"]
    summary = (run.get("summary") or "").strip()
    error = (run.get("error") or "").strip()
    if summary:
        lines += ["", summary]
    elif error:
        lines += ["", md_escape(error)]
    findings = run.get("findings") or []
    if findings:
        lines.append("")
        lines.extend(_finding_lines(findings, 15))
    return "\n".join(lines)


def summary_signature(run: dict[str, Any]) -> dict[str, Any]:
    """What "changed" compares: the overall status and the (severity, title) of the warnings."""
    return {
        "status": run.get("status"),
        "findings": sorted([f["severity"], f.get("title", "")] for f in _attention(run)),
    }


# --------------------------------------------------------------------------- the bot


class TelegramBot:
    def __init__(
        self,
        app: AppContext,
        cfg: TelegramSettings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        poll_timeout: int = POLL_TIMEOUT,
    ):
        self.app = app
        self.cfg = cfg
        token = cfg.token.get_secret_value()
        self.poll_timeout = poll_timeout
        self._key = hashlib.sha256(f"asm-telegram|{token}".encode()).digest()
        self.allowed = set(cfg.allowed_chat_ids)
        self._ignored: set[int] = set()
        self._id_replied: dict[int, float] = {}
        self._tasks: set[asyncio.Task[None]] = set()
        self._supervisor: asyncio.Task[None] | None = None
        self._events: asyncio.Task[None] | None = None
        self.debounce = APPROVAL_DEBOUNCE
        self._announcing: dict[int, asyncio.Task[None]] = {}
        self._own_runs: dict[int, int] = {}
        """Runs started by a command: run id → the chat that asked and gets the result."""
        self.ready = asyncio.Event()
        """Set once the bot is polling."""
        self._initialized = False
        self.ptb = self._build(token, transport)

    def _build(self, token: str, transport: httpx.AsyncBaseTransport | None) -> Application:  # type: ignore[type-arg]
        extra: dict[str, Any] = {"httpx_kwargs": {"transport": transport}} if transport else {}
        builder = (
            ApplicationBuilder()
            .token(token)
            .request(HTTPXRequest(read_timeout=20.0, write_timeout=20.0, **extra))
            .get_updates_request(
                HTTPXRequest(
                    connection_pool_size=1,
                    read_timeout=self.poll_timeout + 10.0,
                    write_timeout=20.0,
                    **extra,
                )
            )
            .concurrent_updates(True)  # a long chat answer must not hold up a button press
            .job_queue(None)  # the app has its own scheduler
        )
        base = self.cfg.api_url.strip().rstrip("/")
        if base:
            builder = builder.base_url(f"{base}/bot").base_file_url(f"{base}/file/bot")
        application = builder.build()
        application.add_handler(CommandHandler("id", self._id_command), group=-2)
        application.add_handler(TypeHandler(Update, self._gate), group=-1)
        for names, callback in (
            (("start", "help"), self._help),
            (("new",), self._new),
            (("stop",), self._stop),
            (("release",), self._release),
            (("approvals",), self._approvals),
            (("status",), self._status),
            (("jobs",), self._jobs),
            (("run",), self._run),
            (("summary",), self._summary),
        ):
            application.add_handler(CommandHandler(names, callback))
        application.add_handler(MessageHandler(filters.COMMAND, self._unknown))
        application.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, self._chat))
        application.add_handler(
            MessageHandler(filters.Document.ALL | filters.PHOTO, self._attachment)
        )
        application.add_handler(CallbackQueryHandler(self._on_explain, pattern=r"^x:"))
        application.add_handler(CallbackQueryHandler(self._on_summary_button, pattern=r"^s:"))
        application.add_handler(CallbackQueryHandler(self._on_card_button, pattern=r"^c[ows]:"))
        application.add_handler(CallbackQueryHandler(self._on_proposal_button, pattern=r"^p[ar]:"))
        application.add_handler(CallbackQueryHandler(self._on_callback))
        application.add_error_handler(self._on_error)
        return application

    @property
    def bot(self) -> Any:
        return self.ptb.bot

    # ------------------------------------------------------------------ lifecycle

    async def start(self) -> None:
        """Start in the background: a Telegram that cannot be reached yet must not hold up
        (or break) the app; the bot retries until it gets through."""
        if not self.allowed:
            log.warning("telegram: no allowed chat IDs are set, so the bot ignores everyone")
        self._supervisor = asyncio.create_task(self._supervise(), name="telegram-start")

    async def _supervise(self) -> None:
        delay = 1.0
        while True:
            try:
                await self.ptb.initialize()  # getMe
                break
            except InvalidToken:
                log.error("telegram: the bot token was rejected; the bot is off")
                return
            except (TelegramError, OSError) as exc:
                log.warning("telegram: cannot reach Telegram (%s); retrying in %.0fs", exc, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, BACKOFF_MAX)
        self._initialized = True
        try:
            await self.ptb.start()
            await self.ptb.updater.start_polling(  # type: ignore[union-attr]
                timeout=self.poll_timeout,
                allowed_updates=[Update.MESSAGE, Update.CALLBACK_QUERY],
                bootstrap_retries=-1,
            )
            self._events = asyncio.create_task(self._event_loop(), name="telegram-events")
            self._spawn(self._catch_up())
            self._spawn(self._catch_up_cards())
            self._spawn(self._catch_up_proposals())
            with contextlib.suppress(TelegramError):
                await self.bot.set_my_commands(COMMANDS)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("telegram: could not start polling")
            return
        self.ready.set()
        log.info("telegram: bot started (%d allowed chat(s))", len(self.allowed))

    async def stop(self) -> None:
        for task in (self._supervisor, self._events):
            if task is not None:
                task.cancel()
        await asyncio.gather(
            *(t for t in (self._supervisor, self._events) if t), return_exceptions=True
        )
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        ptb = self.ptb
        try:
            if ptb.updater is not None and ptb.updater.running:
                await ptb.updater.stop()
            if ptb.running:
                try:
                    async with asyncio.timeout(STOP_GRACE):
                        await ptb.stop()  # lets running handlers finish, up to the grace time
                except TimeoutError:
                    log.info("telegram: cancelled handlers that were still running")
            if self._initialized:
                await ptb.shutdown()
        except Exception:
            log.exception("telegram: stopping the bot failed")

    def _spawn(self, coro: Any) -> None:
        task = asyncio.create_task(self._guard(coro))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _guard(self, coro: Any) -> None:
        try:
            await coro
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("telegram: handling an event failed")

    async def _on_error(self, update: object, context: ContextTypes.DEFAULT_TYPE) -> None:
        error = context.error
        if isinstance(error, TelegramError):  # network trouble, rate limits: no traceback
            log.warning("telegram: %s: %s", type(error).__name__, error)
        else:
            log.error("telegram: handling an update failed", exc_info=error)  # type: ignore[arg-type]

    # ------------------------------------------------------------------ gate and /id

    async def _gate(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Only allowed chats get past this point (the /id answer comes before it)."""
        chat = update.effective_chat
        if chat is not None and chat.id in self.allowed:
            await self._stopped_line(update, chat.id)
            return
        command = (
            _command(update.effective_message.text or "") if update.effective_message else None
        )
        if (
            chat is not None
            and not (command and command[0] == "id")
            and chat.id not in self._ignored
        ):
            self._ignored.add(chat.id)
            log.warning("telegram: ignoring chat %s (not in the allowlist)", chat.id)
        raise ApplicationHandlerStop

    async def _stopped_line(self, update: Update, chat_id: int) -> None:
        """While the emergency stop is on, everything but /stop and /release gets one line and
        goes no further (a button press is answered with it). A stop a benchmark holds is not
        the owner's: the benchmark's own message answers there (the handlers' gate)."""
        if not self.app.emergency.active or self.app.benchmark_lock.active:
            return
        query = update.callback_query
        if query is not None:
            await self._answer(query, TELEGRAM_LINE)
            raise ApplicationHandlerStop
        text = update.effective_message.text if update.effective_message else None
        command = _command(text or "")
        if command is not None and command[0] in ("stop", "release"):
            return
        await self.send(chat_id, TELEGRAM_LINE, markdown=False)
        raise ApplicationHandlerStop

    async def _id_command(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """Reply with the chat id, sender id and chat type, in any chat, rate-limited."""
        chat, message = update.effective_chat, update.effective_message
        if chat is None or message is None:
            return
        now = time.monotonic()
        last = self._id_replied.get(chat.id)
        if last is not None and now - last < ID_COOLDOWN:
            return
        if len(self._id_replied) > 1000:  # forget old entries: strangers can create many
            self._id_replied = {c: t for c, t in self._id_replied.items() if now - t < ID_COOLDOWN}
        self._id_replied[chat.id] = now
        sender = message.from_user.id if message.from_user else None
        lines = [
            f"<b>Chat id:</b> <code>{chat.id}</code>",
            f"<b>Your user id:</b> <code>{sender if sender is not None else 'unknown'}</code>",
            f"<b>Chat type:</b> {html.escape(str(chat.type or 'unknown'))}",
            "This chat is already allowed to use the bot."
            if chat.id in self.allowed
            else "Add this chat id under Settings → Outputs → Telegram → Allowed chat IDs.",
        ]
        log.info("telegram: /id answered in chat %s", chat.id)
        await self.send(chat.id, "\n".join(lines), markdown=False)

    # ------------------------------------------------------------------ commands

    async def _help(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        await self.send(update.effective_chat.id, HELP, markdown=False)  # type: ignore[union-attr]

    async def _unknown(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        command = _command(
            (update.effective_message.text or "") if update.effective_message else ""
        )
        if command is None or command[0] == "id":
            return
        if command[1] and command[1].lower() != (self.bot.username or "").lower():
            return  # meant for another bot in the group
        await self.send(
            update.effective_chat.id,  # type: ignore[union-attr]
            "Unknown command. /help lists them.",
            markdown=False,
        )

    async def _new(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        await self.app.db.execute("DELETE FROM kv WHERE key = ?", (f"telegram.session.{chat_id}",))
        await self.send(
            chat_id,
            "Fresh chat started. The earlier one stays in the Chat list on the web page.",
            markdown=False,
        )

    async def _benchmark_holds_the_stop(self, chat_id: int) -> bool:
        """A running benchmark has the emergency stop on until it ends: /stop and /release change
        nothing then and say so."""
        try:
            self.app.benchmark_lock.guard()
        except BenchmarkRunning as exc:
            text = f"{exc} The emergency stop is on until it ends."
            await self.send(chat_id, text, markdown=False)
            return True
        return False

    async def _stop(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        if await self._benchmark_holds_the_stop(chat_id):
            return
        await self.app.engage_emergency("telegram")
        await self.send(
            chat_id,
            "Emergency stop is on: everything running was cancelled and nothing runs until "
            "/release.",
            markdown=False,
        )

    async def _release(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        if await self._benchmark_holds_the_stop(chat_id):
            return
        await self.app.release_emergency("telegram")
        await self.send(chat_id, "Emergency stop released.", markdown=False)

    async def _approvals(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        batches = [b for b in await self.app.actions.pending_batches() if b["pending"]]
        if not batches:
            await self.send(chat_id, "Nothing is waiting for approval.", markdown=False)
        for batch in batches:
            await self._send_approval(chat_id, batch)

    async def _status(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        now = time.time()
        data = await job_status(self.app)
        overall = data["overall"]
        if overall is None:
            lines = ["No summary has run yet."]
        else:
            lines = [f"{ICONS[overall.status]} **{WORDS[overall.status]}**"]
            for summary in overall.summaries:
                if summary.status is None:
                    lines.append(md_escape(f"• {summary.name} — never ran"))
                    continue
                first = _run_text(_one_line(summary.headline, 300), summary.status)
                lines.append(
                    md_escape(f"• {summary.name}: ")
                    + f"{ICONS[summary.status]} {WORDS[summary.status]}"
                    + (f" — {first}" if first else "")
                    + md_escape(f" ({_age(summary.finished, now)})")
                )
        lines.append("")
        for job in data["jobs"]:
            state = (
                f"{ICONS[job.status]} {WORDS[job.status]}, {_age(job.finished, now)}"
                if job.status
                else "never ran"
            )
            off = "" if job.enabled else " (off)"
            lines.append(md_escape(f"• {job.name}{off} — {state}"))
        await self.send(update.effective_chat.id, "\n".join(lines))  # type: ignore[union-attr]

    async def _jobs(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        now = time.time()
        lines = []
        for job in await self.app.jobs.store.list():
            nxt = self.app.job_next_run(job["slug"])
            if not job["enabled"]:
                when = "off"
            elif not (job["interval_s"] or job["cron"]):
                when = "on, no schedule"
            elif nxt is None:
                when = "on, not scheduled (paused)"
            else:
                when = f"on, next run {_in(nxt, now)}"
            origin = ORIGINS.get(job.get("created_by"), "")
            kind = job["kind"].capitalize() + (f" {origin}" if origin else "")
            lines.append(
                f"• <b>{html.escape(job['name'])}</b> (<code>{html.escape(job['slug'])}</code>)"
                f" — {kind}, {when}"
            )
        await self.send(
            update.effective_chat.id,  # type: ignore[union-attr]
            "\n".join(lines) or "No jobs.",
            markdown=False,
        )

    async def _run(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        jobs = {j["slug"]: j for j in await self.app.jobs.store.list()}
        wanted = (context.args[0] if context.args else "").strip().lower()
        job = jobs.get(wanted) or next(
            (j for j in jobs.values() if j["name"].lower() == wanted), None
        )
        if job is None:
            slugs = ", ".join(f"<code>{html.escape(s)}</code>" for s in jobs)
            await self.send(
                chat_id,
                f"Which job? Usage: /run &lt;job&gt;. Jobs: {slugs}",
                markdown=False,
            )
            return
        await self._run_and_reply(chat_id, job)

    async def _summary(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """`/summary <slug>` (with or without `summary:`) runs that summary; without one, or
        with an unknown one, the enabled summaries come as buttons."""
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        jobs = await self.app.jobs.store.list()
        summaries = {j["slug"]: j for j in jobs if j["kind"] == "summary"}
        wanted = (context.args[0] if context.args else "").strip().lower()
        if wanted:
            job = summaries.get(wanted) or summaries.get(f"summary:{wanted}")
            if job is not None:
                await self._run_and_reply(chat_id, job)
                return
        enabled = [j for j in summaries.values() if j["enabled"]]
        if not enabled:
            await self.send(chat_id, "No summary is enabled.", markdown=False)
            return
        head = f"There is no summary <code>{html.escape(wanted)}</code>. " if wanted else ""
        await self.send(
            chat_id,
            f"{head}Which summary should run now?",
            markdown=False,
            reply_markup=self._summary_keyboard(enabled),
        )

    def _summary_keyboard(self, summaries: list[dict[str, Any]]) -> InlineKeyboardMarkup:
        def label(job: dict[str, Any]) -> str:
            return f"{job['name']} · {schedule_text(job).replace('`', '')}"

        return InlineKeyboardMarkup(
            [
                [
                    InlineKeyboardButton(
                        label(j), callback_data=f"s:{j['slug']}:{self._sign_text('s', j['slug'])}"
                    )
                ]
                for j in summaries
            ]
        )

    async def _on_summary_button(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """A tap on one of /summary's buttons: run that summary here."""
        query = update.callback_query
        if query is None or update.effective_chat is None:
            return
        chat_id = update.effective_chat.id
        _, _, rest = (query.data or "").partition(":")
        slug, _, signature = rest.rpartition(":")
        if not slug or not hmac.compare_digest(signature, self._sign_text("s", slug)):
            log.warning("telegram: rejected a callback with a bad signature from chat %s", chat_id)
            await self._answer(query, "Invalid button.")
            return
        job = await self.app.jobs.store.get(slug)
        if job is None or job["kind"] != "summary":
            await self._answer(query, "This summary no longer exists.")
            return
        await self._answer(query, f"Running {job['name']}")
        await self._run_and_reply(chat_id, job)

    async def _run_and_reply(self, chat_id: int, job: dict[str, Any]) -> None:
        """Run `job` now and answer with its result here. The run is started in the
        background (it goes on if this bot is restarted meanwhile) and waited for through the
        `job.finished` event."""
        await self.send(chat_id, f"Running <b>{html.escape(job['name'])}</b>…", markdown=False)
        runner = self.app.jobs
        sub = self.app.events.subscribe("job.finished")
        try:
            try:
                run_id = await runner.start(job["slug"], "manual")
            except REFUSED as exc:
                await self.send(chat_id, str(exc), markdown=False)
                return
            self._own_runs[run_id] = chat_id
            async for event in sub:  # (a run ends itself: no progress, or cancelled)
                if event.data.get("run_id") == run_id:
                    break
        finally:
            sub.close()
        run = await runner.store.get_run(run_id)
        if run is None:
            await self.send(chat_id, "The run is gone.", markdown=False)
            return
        message = (check_message if job["kind"] == "check" else run_message)(job["name"], run)
        await self.send(chat_id, message, reply_markup=self._explain_keyboard(run_id))

    # ------------------------------------------------------------------ chat

    async def _session_for(self, chat_id: int) -> str | None:
        return await self.app.db.kv_get(f"telegram.session.{chat_id}")

    async def _chat(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        text = (update.effective_message.text or "").strip()  # type: ignore[union-attr]
        if not text:
            return
        reply = update.effective_message.reply_to_message  # type: ignore[union-attr]
        if reply is not None and await self._card_reply(chat_id, reply.message_id, text):
            return  # the answer to a card, not a chat message
        session_id = await self._live_session(chat_id)
        await self._converse(
            chat_id,
            self.app.chat.run(text, session_id, channel="telegram", source=f"telegram:{chat_id}"),
        )

    async def _live_session(self, chat_id: int) -> str | None:
        """This chat's session, or None when it is gone or quiet for long enough (the next
        message then starts a new one)."""
        session_id = await self._session_for(chat_id)
        if session_id is not None:
            last = await self.app.chat.store.session_updated(session_id)
            gap = self.app.settings.outputs.telegram.new_session_after.total_seconds()
            if last is None or (gap > 0 and time.time() - last > gap):
                return None
        return session_id

    async def _attachment(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """A document or photo (its caption is the message): checked and answered like the web
        upload; a refusal is a reply with the reason and no turn. An album arrives as separate
        messages, each its own turn."""
        chat_id = update.effective_chat.id  # type: ignore[union-attr]
        message = update.effective_message
        if message is None:
            return
        if message.document is not None:
            item, name = message.document, message.document.file_name or "file"
        elif message.photo:
            item, name = message.photo[-1], "photo.jpg"
        else:
            return
        try:
            data = bytes(await (await item.get_file()).download_as_bytearray())
        except TelegramError as exc:  # e.g. "File is too big": Telegram's own words
            await self.send(
                chat_id,
                f"{name}: Telegram would not hand the file over ({exc.message}).",
                markdown=False,
            )
            return
        try:
            checked = await attachments.check(self.app, [(name, data)])
        except attachments.Refused as exc:
            await self.send(chat_id, str(exc), markdown=False)
            return
        await self._converse(
            chat_id,
            self.app.chat.run(
                (message.caption or "").strip(),
                await self._live_session(chat_id),
                channel="telegram",
                source=f"telegram:{chat_id}",
                uploads=checked,
            ),
        )

    async def _converse(self, chat_id: int, events: Any) -> None:
        """Send the answer of one chat turn here; its session becomes this chat's."""
        typing = asyncio.create_task(self._typing(chat_id))
        answer, error, asked = "", None, False
        try:
            async for event in events:
                if event["type"] == "session":
                    await self.app.db.kv_set(f"telegram.session.{chat_id}", event["session_id"])
                elif event["type"] == "done":
                    answer = event["text"]
                    if event.get("cards"):  # the card message says it: no "waiting" line too
                        asked = True
                        answer = "\n".join(
                            line for line in answer.splitlines() if line != WAITING_FOR_CARD
                        )
                    break  # the title that may follow is stored by the engine on its own
                elif event["type"] == "error":
                    error = event["message"]
        finally:
            typing.cancel()
        if answer or error or not asked:
            await self.send(chat_id, answer or (error or "No answer."))

    async def _typing(self, chat_id: int) -> None:
        while True:
            with contextlib.suppress(TelegramError):
                await self.bot.send_chat_action(chat_id, "typing")
            await asyncio.sleep(TYPING_EVERY)

    # ------------------------------------------------------------------ sending

    async def send(
        self,
        chat_id: int,
        text: str,
        *,
        markdown: bool = True,
        reply_markup: InlineKeyboardMarkup | None = None,
    ) -> list[Message]:
        """Send `text` (Markdown, or ready HTML with markdown=False), split to fit."""
        pieces: list[tuple[str, list[MessageEntity] | None]] = (
            list(markdown_messages(text))
            if markdown
            else [(piece, None) for piece in split_message(text)]
        )
        sent = []
        for i, (piece, entities) in enumerate(pieces):
            markup = reply_markup if i == len(pieces) - 1 else None  # buttons on the last piece
            try:
                if entities is None:
                    message = await self.bot.send_message(
                        chat_id, piece, parse_mode=ParseMode.HTML, reply_markup=markup
                    )
                else:
                    message = await self.bot.send_message(
                        chat_id, piece, entities=entities, reply_markup=markup
                    )
            except BadRequest as exc:  # refused formatting: send it as plain text
                log.warning(
                    "telegram: Telegram refused a message (%s), sending it as plain text: "
                    "%r entities=%s",
                    exc,
                    piece,
                    "[" + ", ".join(e.to_json() for e in entities or []) + "]",
                )
                if entities is None:
                    piece = html.unescape(re.sub(r"<[^>]+>", "", piece))
                message = await self.bot.send_message(chat_id, piece, reply_markup=markup)
            sent.append(message)
        return sent

    async def broadcast(
        self,
        text: str,
        *,
        markdown: bool = True,
        skip: int | None = None,
        reply_markup: InlineKeyboardMarkup | None = None,
    ) -> None:
        for chat_id in sorted(self.allowed):
            if chat_id == skip:
                continue
            try:
                await self.send(chat_id, text, markdown=markdown, reply_markup=reply_markup)
            except TelegramError as exc:
                log.warning("telegram: could not send to chat %s: %s", chat_id, exc)

    # ------------------------------------------------------------------ bus events

    async def _event_loop(self) -> None:
        sub = self.app.events.subscribe(
            "approval.pending",
            "approval.updated",
            "approval.decided",
            "approval.expired",
            "approval.progress",
            "job.finished",
            "chat.message",
            "chat.card",
            "proposal.created",
            "proposal.decided",
        )
        async for event in sub:
            self._spawn(self.on_event(event.type, event.data))

    async def on_event(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "approval.pending":
            await self._announce(int(data["id"]))
        elif kind == "approval.updated":
            if int(data["id"]) not in self._announcing:  # else the message is still to be sent
                await self._refresh(int(data["id"]))
        elif kind in ("approval.decided", "approval.expired", "approval.progress"):
            self._cancel_announcement(int(data["id"]))
            await self._reflect_decision(data)
        elif kind == "job.finished":
            await self._on_job_finished(data)
        elif kind == "chat.message":
            await self._on_chat_message(data)
        elif kind == "chat.card":
            await self._announce_card(data)
        elif kind == "chat.card.answered":
            await self._reflect_card(data)
        elif kind == "proposal.created":
            await self._announce_proposal(int(data["id"]))
        elif kind == "proposal.decided":
            await self._reflect_proposal(int(data["id"]))

    async def _on_chat_message(self, data: dict[str, Any]) -> None:
        """A chat that waited for an approval continued by itself: the answer goes to the
        Telegram chat that asked (web sessions see it on the chat page)."""
        source = str(data.get("source") or "")
        if not source.startswith("telegram:"):
            return
        try:
            chat_id = int(source.removeprefix("telegram:"))
        except ValueError:
            return
        if chat_id in self.allowed and data.get("text"):
            await self.send(chat_id, str(data["text"]))

    # ------------------------------------------------------------------ results

    async def _on_job_finished(self, data: dict[str, Any]) -> None:
        """A check or summary ended: tell the chats as its `notify` says. A check: changed =
        its status or the titles of its findings differ from its previous run's. A summary:
        changed = its status or warnings differ from its last run's."""
        run_id = int(data["run_id"])
        asked_by = self._own_runs.pop(run_id, None)  # it answered there already
        store = self.app.jobs.store
        job = await store.get(str(data.get("slug") or ""))
        run = await store.get_run(run_id)
        if job is None or run is None:
            return
        notify = job["notify"]
        if notify == "never":
            return
        if job["kind"] == "check":
            if notify == "changed":
                if not check_changed(run, await store.previous_run(job["slug"], run_id)):
                    return
            elif run["status"] not in NOTIFY_ON.get(notify, ()):
                return
            message = check_message(job["name"], run)
        else:
            key = f"{SUMMARY_KEY}:{job['slug']}"
            signature = summary_signature(run)
            seen = await self.app.db.kv_get(key)
            await self.app.db.kv_set(key, signature)
            if notify == "changed":
                if seen == signature:
                    return
            elif run["status"] not in NOTIFY_ON.get(notify, ()):
                return
            message = summary_message(run, job["name"])
        await self.broadcast(message, skip=asked_by, reply_markup=self._explain_keyboard(run_id))

    def _explain_keyboard(self, run_id: int) -> InlineKeyboardMarkup:
        data = f"x:{run_id}:{self.sign('x', run_id)}"
        return InlineKeyboardMarkup([[InlineKeyboardButton("Explain", callback_data=data)]])

    async def _on_explain(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        """The Explain button of a summary: its explanation as a new chat turn here."""
        query = update.callback_query
        if query is None or update.effective_chat is None:
            return
        chat_id = update.effective_chat.id
        parts = (query.data or "").split(":")
        if (
            len(parts) != 3
            or not parts[1].isdigit()
            or not hmac.compare_digest(parts[2], self.sign("x", int(parts[1])))
        ):
            log.warning("telegram: rejected a callback with a bad signature from chat %s", chat_id)
            await self._answer(query, "Invalid button.")
            return
        try:
            prepared = await explaining.build(self.app, int(parts[1]))
        except explaining.ExplainError as exc:
            await self._answer(query, str(exc)[:190])
            await self.send(chat_id, f"Cannot explain: {exc}.", markdown=False)
            return
        await self._answer(query, "Explaining…")
        # "Explain: <the finding's title>" holds the model's text, "Explain: <job> run from
        # <time>" only the app's.
        finding = prepared.meta.get("finding")
        await self.send(
            chat_id, prepared.label if finding is not None else md_escape(prepared.label)
        )
        await self._converse(
            chat_id,
            self.app.chat.explain(prepared, channel="telegram", source=f"telegram:{chat_id}"),
        )

    # ------------------------------------------------------------------ approvals
    #
    # One message per approval *batch* (the items one run asked for), with Approve all /
    # Reject all / Review buttons. The message lists the first items and is edited with the
    # outcome; its (chat, message) is stored so that survives a restart.

    def sign(self, decision: str, batch_id: int) -> str:
        return self._sign_text(decision, str(batch_id))

    def _sign_text(self, prefix: str, value: str) -> str:
        return hmac.new(self._key, f"{prefix}:{value}".encode(), hashlib.sha256).hexdigest()[:12]

    def _keyboard(self, batch: dict[str, Any]) -> InlineKeyboardMarkup:
        batch_id = int(batch["id"])

        def button(label: str, decision: str) -> InlineKeyboardButton:
            return InlineKeyboardButton(
                label, callback_data=f"{decision}:{batch_id}:{self.sign(decision, batch_id)}"
            )

        many = int(batch.get("pending") or 0) > 1
        rows = [
            [
                button("✅ Approve all" if many else "✅ Approve", "ba"),
                button("❌ Reject all" if many else "❌ Reject", "br"),
            ]
        ]
        web = self.cfg.web_url.strip().rstrip("/")
        if web:
            rows.append([InlineKeyboardButton("🔍 Review", url=f"{web}/#/approvals/{batch_id}")])
        return InlineKeyboardMarkup(rows)

    @staticmethod
    def _batch_text(batch: dict[str, Any], *, expiry: bool = True) -> str:
        items = batch.get("items") or []
        waiting = [i for i in items if i.get("status") == "pending"]
        queued = [i for i in items if i.get("status") == "queued"]
        """The approval message (Markdown): the reason ("why") is the model's text, the rest
        is the app's and escaped."""
        lines = [
            "**" + md_escape(f"Approval {'needed ' if waiting else ''}#{batch['id']}") + "**",
            md_escape(str(batch.get("title") or "")),
            "",
        ]
        shown = waiting or queued or items
        for item in shown[:MESSAGE_ITEMS]:
            lines.append(md_escape("• " + _one_line(str(item.get("target") or ""), 90)))
        if len(shown) > MESSAGE_ITEMS:
            lines.append(md_escape(f"+{len(shown) - MESSAGE_ITEMS} more"))
        done = {k: v for k, v in (batch.get("counts") or {}).items() if k != "pending"}
        if (waiting or queued) and done:
            lines.append(md_escape(f"so far: {outcome_text(done)}{batch.get('queue_note') or ''}"))
        lines.append("")
        lines.append(md_escape(f"asked by: {batch.get('source') or ''}"))
        reasons = {i.get("reason") for i in waiting if i.get("reason")}
        if len(reasons) == 1:
            lines.append(f"why: {md_cut(str(next(iter(reasons))), 300)}")
        if expiry and waiting and batch.get("expires_at"):
            minutes = max(int((batch["expires_at"] - time.time()) // 60), 0)
            lines.append(f"expires in about {minutes} min")
        return "\n".join(lines)

    async def _announce(self, batch_id: int) -> None:
        """Send the approval message of a new batch, after the debounce window."""
        if self.debounce <= 0:
            await self._announce_now(batch_id)
            return
        self._cancel_announcement(batch_id)
        task = asyncio.create_task(self._announce_later(batch_id))
        self._announcing[batch_id] = task
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _announce_later(self, batch_id: int) -> None:
        try:
            await asyncio.sleep(self.debounce)
            self._announcing.pop(batch_id, None)
            await self._announce_now(batch_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("telegram: could not announce approval %s", batch_id)
        finally:
            self._announcing.pop(batch_id, None)

    def _cancel_announcement(self, batch_id: int) -> None:
        task = self._announcing.pop(batch_id, None)
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    async def _announce_now(self, batch_id: int) -> None:
        try:
            batch = await self.app.actions.get_batch(batch_id)
        except NotFound:
            return
        if not batch["pending"]:
            return  # decided or expired during the debounce window
        for chat_id in sorted(self.allowed):
            await self._send_approval(chat_id, batch)

    async def _send_approval(self, chat_id: int, batch: dict[str, Any]) -> None:
        sent = await self.send(chat_id, self._batch_text(batch), reply_markup=self._keyboard(batch))
        await self.app.db.execute(
            "INSERT OR REPLACE INTO telegram_batch_messages "
            "(batch_id, chat_id, message_id, created_ts) VALUES (?, ?, ?, ?)",
            (int(batch["id"]), chat_id, sent[-1].message_id, time.time()),
        )

    async def _refresh(self, batch_id: int) -> None:
        """Re-render the messages of a batch that is still open (items were added)."""
        known = await self._stored_messages(batch_id)
        if not known:
            return
        batch = await self.app.actions.get_batch(batch_id)
        if not batch["pending"]:
            return
        for chat_id, message_id in known:
            await self._edit(chat_id, message_id, self._batch_text(batch), self._keyboard(batch))

    async def _on_callback(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        if query is None or update.effective_chat is None:
            return
        chat_id = update.effective_chat.id
        message = query.message
        message_id = message.message_id if message is not None else None
        decision, batch_id, only_item = await self._parse_callback(query.data or "")
        if decision is None or batch_id is None:
            log.warning("telegram: rejected a callback with a bad signature from chat %s", chat_id)
            await self._answer(query, "Invalid button.")
            return
        who = query.from_user.username or str(query.from_user.id)
        try:
            view = await self.app.actions.decide_batch(
                batch_id,
                decision,
                None if only_item is None else [only_item],
                decided_by=f"telegram:{who}",
            )
        except (NotFound, Conflict, ActionError, EmergencyStopped) as exc:
            note = await self._closed_note(batch_id, exc)
            await self._answer(query, note)
            original = getattr(message, "text", None)
            await self._finish_message(chat_id, message_id, original, note)
            return
        await self._answer(query, _outcome_line(view)[:190])
        await self._reflect(batch_id, view, only=(chat_id, message_id))

    async def _closed_note(self, batch_id: int, exc: Exception) -> str:
        """Why a button no longer works: expired (also approvals closed by an upgrade) or
        already decided."""
        if isinstance(exc, NotFound) or "expired" in str(exc):
            return "This approval has expired."
        try:
            counts = (await self.app.actions.get_batch(batch_id)).get("counts") or {}
        except Exception:
            return "This approval has expired."
        if set(counts) <= {"expired"}:
            return "This approval has expired."
        done = {k: v for k, v in counts.items() if k != "pending"}
        if done:
            return f"Already decided: {outcome_text(done)}"[:190]
        return str(exc)[:190]

    async def _parse_callback(self, data: str) -> tuple[str | None, int | None, int | None]:
        """(approve | reject, batch id, item id when the button is an old per-item one)."""
        parts = data.split(":")
        if len(parts) != 3 or not parts[1].isdigit():
            return None, None, None
        kind, number = parts[0], int(parts[1])
        if kind not in ("ba", "br", "a", "r"):
            return None, None, None
        if not hmac.compare_digest(parts[2], self.sign(kind, number)):
            return None, None, None
        decision = "approve" if kind in ("ba", "a") else "reject"
        if kind in ("ba", "br"):
            return decision, number, None
        # A button from before approvals were batched: `number` is an action id.
        row = await self.app.db.fetchone("SELECT batch_id FROM actions WHERE id = ?", (number,))
        if row is None or row["batch_id"] is None:
            return None, None, None
        return decision, int(row["batch_id"]), number

    async def _answer(self, query: Any, text: str) -> None:
        try:
            await query.answer(text=text)
        except TelegramError as exc:  # e.g. the button is too old to be answered
            log.info("telegram: answering a button failed: %s", exc)

    async def _finish_message(
        self, chat_id: int, message_id: int | None, original: str | None, note: str
    ) -> None:
        """Take the buttons off a card that no longer applies and say why."""
        if message_id is None:
            return
        if original:
            await self._edit(chat_id, message_id, f"{md_escape(original)}\n\n— {md_escape(note)}")
            return
        with contextlib.suppress(TelegramError):  # too old to read its text: only the buttons go
            await self.bot.edit_message_reply_markup(chat_id, message_id, reply_markup=None)

    async def _edit(
        self,
        chat_id: int,
        message_id: int,
        text: str,
        keyboard: InlineKeyboardMarkup | None = None,
    ) -> None:
        """Replace a message's text with `text` (Markdown)."""
        plain, entities = _convert(text)
        try:
            await self.bot.edit_message_text(
                plain,
                chat_id=chat_id,
                message_id=message_id,
                entities=_entities(entities),
                reply_markup=keyboard,  # none: Telegram drops the buttons
            )
        except TelegramError as exc:
            log.info("telegram: could not edit a message: %s", exc)  # e.g. "not modified"

    async def _reflect(
        self,
        batch_id: int,
        view: dict[str, Any] | None = None,
        only: tuple[int, int | None] | None = None,
    ) -> None:
        """Edit every message of this approval with where it stands now: once nothing is
        pending any more the buttons go and the outcome is shown (and the message forgotten);
        while items still wait, the buttons stay and apply to the rest."""
        batch = await self.app.actions.get_batch(batch_id)
        known = await self._stored_messages(batch_id)
        keyboard: InlineKeyboardMarkup | None
        if batch["pending"]:
            text, keyboard = self._batch_text(batch), self._keyboard(batch)
        elif batch["queued"]:  # approved, running by itself as the hourly cap frees up
            text, keyboard = self._batch_text(batch, expiry=False), None
        else:
            text = (
                self._batch_text(batch, expiry=False)
                + "\n\n**"
                + md_escape(_outcome_line(view or batch))
                + "**"
            )
            keyboard = None
        for chat_id, message_id in known:
            await self._edit(chat_id, message_id, text, keyboard)
        if only and only[1] and (only[0], only[1]) not in known:
            await self._edit(only[0], only[1], text, keyboard)
        if not batch["pending"] and not batch["queued"]:
            await self.app.db.execute(
                "DELETE FROM telegram_batch_messages WHERE batch_id = ?", (batch_id,)
            )

    async def _stored_messages(self, batch_id: int) -> list[tuple[int, int]]:
        rows = await self.app.db.fetchall(
            "SELECT chat_id, message_id FROM telegram_batch_messages WHERE batch_id = ?",
            (batch_id,),
        )
        return [(int(r["chat_id"]), int(r["message_id"])) for r in rows]

    async def _reflect_decision(self, data: dict[str, Any]) -> None:
        batch_id = int(data["id"])
        if not await self._stored_messages(batch_id):
            return
        await self._reflect(batch_id, data)

    async def _catch_up(self) -> None:
        """Edit messages of approvals that were decided or expired while the bot was down."""
        try:
            rows = await self.app.db.fetchall(
                "SELECT DISTINCT batch_id FROM telegram_batch_messages"
            )
            for row in rows:
                batch_id = int(row["batch_id"])
                try:
                    batch = await self.app.actions.get_batch(batch_id)
                except NotFound:
                    await self.app.db.execute(
                        "DELETE FROM telegram_batch_messages WHERE batch_id = ?", (batch_id,)
                    )
                    continue
                if batch["pending"]:
                    continue
                await self._reflect(batch_id)
        except Exception:
            log.exception("telegram: could not catch up on approval messages")

    # ------------------------------------------------------------------ cards
    # A card the chat model asks (`ask_owner`): one message per allowed chat with the questions,
    # the options as buttons and a Send button; free text comes as a reply to the message. The
    # choices made before Send are kept in telegram_card_drafts and the messages in
    # telegram_card_messages, so both survive a restart. Answering anywhere closes the card
    # everywhere (`chat.card.answered` edits these messages).

    @staticmethod
    def _immediate(card: dict[str, Any]) -> bool:
        """A card of one single-choice or text question is sent by the tap or the reply itself."""
        questions = card["questions"]
        return len(questions) == 1 and questions[0]["kind"] != "multi"

    async def _drafts(self, card_id: int) -> dict[int, Answer]:
        rows = await self.app.db.fetchall(
            "SELECT question, answer FROM telegram_card_drafts WHERE card_id = ?", (card_id,)
        )
        return {int(r["question"]): Answer.model_validate(json.loads(r["answer"])) for r in rows}

    async def _save_draft(self, card_id: int, number: int, answer: Answer) -> None:
        if not answer.chosen and not answer.text:
            await self.app.db.execute(
                "DELETE FROM telegram_card_drafts WHERE card_id = ? AND question = ?",
                (card_id, number),
            )
            return
        await self.app.db.execute(
            "INSERT OR REPLACE INTO telegram_card_drafts (card_id, question, answer) "
            "VALUES (?, ?, ?)",
            (card_id, number, json.dumps(answer.model_dump(), ensure_ascii=False)),
        )

    @staticmethod
    def _card_text(
        card: dict[str, Any], answers: dict[int, Answer], awaiting: int | None = None
    ) -> str:
        """The card message (Markdown): the questions, the answers so far, what to do next."""
        kinds = {"single": "one option", "multi": "any options", "text": "free text"}
        lines = ["**" + md_escape(f"Question #{card['id']}") + "**", ""]
        for number, question in enumerate(card["questions"]):
            lines.append(md_escape(f"{number + 1}. {question['text']}"))
            lines.append(md_escape(f"   ({kinds[question['kind']]})"))
            if number in answers:
                lines.append(md_escape(f"   → {answer_line(answers[number])}"))
        lines.append("")
        if card["status"] == "answered":
            where = "here in Telegram" if card["answered_via"] == "telegram" else "in the web chat"
            lines.append("**" + md_escape(f"Answered {where}.") + "**")
        elif awaiting is not None:
            lines.append(
                md_escape(f"Reply to this message with your answer to question {awaiting + 1}.")
            )
        else:
            if any(
                q["kind"] == "text" and n not in answers for n, q in enumerate(card["questions"])
            ):
                lines.append(md_escape("Reply to this message with the free-text answer."))
            if not TelegramBot._immediate(card):
                lines.append(md_escape("Tap Send when every question is answered."))
        return "\n".join(lines)

    def _card_keyboard(
        self, card: dict[str, Any], answers: dict[int, Answer]
    ) -> InlineKeyboardMarkup | None:
        card_id = int(card["id"])
        many = len(card["questions"]) > 1
        rows: list[list[InlineKeyboardButton]] = []
        for number, question in enumerate(card["questions"]):
            answer = answers.get(number)
            if question["kind"] != "text":
                buttons = []
                for index, option in enumerate(question["options"]):
                    label = _one_line(option, 40)
                    if many:
                        label = f"{number + 1}. {label}"
                    if answer is not None and option in answer.chosen:
                        label = f"✅ {label}"
                    value = f"{card_id}:{number}:{index}"
                    buttons.append(
                        InlineKeyboardButton(
                            label, callback_data=f"co:{value}:{self._sign_text('co', value)}"
                        )
                    )
                rows.extend(buttons[i : i + 2] for i in range(0, len(buttons), 2))
                label = "Own answer"
            elif answer is not None:
                label = "Change the answer"
            else:
                continue  # a text question is answered by a reply
            if answer is not None and answer.text:
                label = f"✅ {label}"
            if many:
                label = f"{label} ({number + 1})"
            value = f"{card_id}:{number}"
            rows.append(
                [
                    InlineKeyboardButton(
                        f"✏️ {label}", callback_data=f"cw:{value}:{self._sign_text('cw', value)}"
                    )
                ]
            )
        if not self._immediate(card):
            value = str(card_id)
            rows.append(
                [
                    InlineKeyboardButton(
                        "📨 Send", callback_data=f"cs:{value}:{self._sign_text('cs', value)}"
                    )
                ]
            )
        return InlineKeyboardMarkup(rows) if rows else None

    async def _announce_card(self, card: dict[str, Any]) -> None:
        """Send the card to every allowed chat. A chat that refuses it leaves Telegram's error on
        the card (the web card shows it); a later send that goes through clears it."""
        errors: list[str] = []
        for chat_id in sorted(self.allowed):
            try:
                await self._send_card(chat_id, card)
            except TelegramError as exc:
                log.warning("telegram: could not send a card to chat %s: %s", chat_id, exc)
                errors.append(str(exc) or type(exc).__name__)
        if not self.allowed:
            return
        cards = self.app.chat.cards
        if await cards.set_telegram_error(int(card["id"]), errors[0] if errors else None):
            current = await cards.get(int(card["id"]))
            if current is not None:
                self.app.events.publish("chat.card.telegram", current)

    async def _send_card(self, chat_id: int, card: dict[str, Any]) -> None:
        known = await self.app.db.fetchone(
            "SELECT 1 FROM telegram_card_messages WHERE card_id = ? AND chat_id = ?",
            (card["id"], chat_id),
        )
        if known is not None:
            return
        answers = await self._drafts(int(card["id"]))
        sent = await self.send(
            chat_id,
            self._card_text(card, answers),
            reply_markup=self._card_keyboard(card, answers),
        )
        await self.app.db.execute(
            "INSERT OR REPLACE INTO telegram_card_messages (card_id, chat_id, message_id) "
            "VALUES (?, ?, ?)",
            (int(card["id"]), chat_id, sent[-1].message_id),
        )

    async def _refresh_card(self, card: dict[str, Any]) -> None:
        """Edit the messages of an open card to show the choices made so far."""
        answers = await self._drafts(int(card["id"]))
        rows = await self.app.db.fetchall(
            "SELECT chat_id, message_id, awaiting FROM telegram_card_messages WHERE card_id = ?",
            (card["id"],),
        )
        for row in rows:
            awaiting = None if row["awaiting"] is None else int(row["awaiting"])
            await self._edit(
                int(row["chat_id"]),
                int(row["message_id"]),
                self._card_text(card, answers, awaiting),
                self._card_keyboard(card, answers),
            )

    async def _reflect_card(self, card: dict[str, Any]) -> None:
        """A card was answered (here or in the web chat): its messages show the answers and
        lose their buttons, and the card is forgotten here."""
        card_id = int(card["id"])
        rows = await self.app.db.fetchall(
            "SELECT chat_id, message_id FROM telegram_card_messages WHERE card_id = ?", (card_id,)
        )
        if not rows:
            return
        answers = {n: Answer.model_validate(a) for n, a in enumerate(card.get("answers") or [])}
        text = self._card_text(card, answers)
        for row in rows:
            await self._edit(int(row["chat_id"]), int(row["message_id"]), text)
        await self.app.db.execute(
            "DELETE FROM telegram_card_messages WHERE card_id = ?", (card_id,)
        )
        await self.app.db.execute("DELETE FROM telegram_card_drafts WHERE card_id = ?", (card_id,))

    async def _submit_card(self, card: dict[str, Any], answers: dict[int, Answer]) -> str:
        """Answer the card with the drafts; the note says how it went (the card closes through
        its `chat.card.answered` event)."""
        raw = [answers.get(n, Answer()).model_dump() for n in range(len(card["questions"]))]
        try:
            await self.app.chat.answer_card(int(card["id"]), raw, via="telegram")
        except (ValueError, *REFUSED) as exc:  # e.g. "question 2 is not answered"
            return str(exc)
        except (CardClosed, KeyError):
            return "This question was answered already."
        return "Sent."

    def _parse_card_callback(self, data: str) -> tuple[str, int, int, int] | None:
        """(co | cw | cs, card id, question, option) of a button, None when it is not ours."""
        parts = data.split(":")
        sizes = {"co": 5, "cw": 4, "cs": 3}
        if parts[0] not in sizes or len(parts) != sizes[parts[0]]:
            return None
        if not all(p.isdigit() for p in parts[1:-1]):
            return None
        if not hmac.compare_digest(parts[-1], self._sign_text(parts[0], ":".join(parts[1:-1]))):
            return None
        numbers = [int(p) for p in parts[1:-1]]
        return (
            parts[0],
            numbers[0],
            (numbers[1] if len(numbers) > 1 else 0),
            (numbers[2] if len(numbers) > 2 else 0),
        )

    async def _on_card_button(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        if query is None or update.effective_chat is None:
            return
        parsed = self._parse_card_callback(query.data or "")
        if parsed is None:
            log.warning("telegram: rejected a card button with a bad signature")
            await self._answer(query, "Invalid button.")
            return
        kind, card_id, number, option = parsed
        card = await self.app.chat.cards.get(card_id)
        if card is None or card["status"] != "open":
            await self._answer(query, "This question was answered already.")
            if card is not None:
                await self._reflect_card(card)
            return
        questions = card["questions"]
        if kind != "cs" and number >= len(questions):
            await self._answer(query, "Invalid button.")
            return
        answers = await self._drafts(card_id)
        if kind == "cs":
            await self._answer(query, await self._submit_card(card, answers))
            return
        if kind == "cw":
            await self.app.db.execute(
                "UPDATE telegram_card_messages SET awaiting = ? WHERE card_id = ? AND chat_id = ?",
                (number, card_id, update.effective_chat.id),
            )
            await self._answer(query, "Reply to this message with your answer.")
        else:
            question = questions[number]
            if question["kind"] == "text" or option >= len(question["options"]):
                await self._answer(query, "Invalid button.")
                return
            name = question["options"][option]
            current = answers.get(number, Answer())
            if question["kind"] == "single":  # a choice replaces the own answer
                new = Answer(chosen=[] if current.chosen == [name] else [name])
            else:
                picked = {c for c in current.chosen if c != name} | (
                    set() if name in current.chosen else {name}
                )
                new = Answer(
                    chosen=[o for o in question["options"] if o in picked], text=current.text
                )
            await self._save_draft(card_id, number, new)
            answers[number] = new
            if self._immediate(card) and new.chosen:
                await self._answer(query, await self._submit_card(card, answers))
                return
            await self._answer(query, "")
        await self._refresh_card(card)

    async def _card_reply(self, chat_id: int, message_id: int, text: str) -> bool:
        """A reply to a card message is the free-text answer to a question: the one the
        "Own answer" button asked for, else the first text question still unanswered. False
        when the message is no open card's (the text is then a chat message)."""
        row = await self.app.db.fetchone(
            "SELECT card_id, awaiting FROM telegram_card_messages "
            "WHERE chat_id = ? AND message_id = ?",
            (chat_id, message_id),
        )
        if row is None:
            return False
        card_id = int(row["card_id"])
        card = await self.app.chat.cards.get(card_id)
        if card is None or card["status"] != "open":
            return False
        questions = card["questions"]
        answers = await self._drafts(card_id)
        number = None if row["awaiting"] is None else int(row["awaiting"])
        if number is None:
            number = next(
                (n for n, q in enumerate(questions) if q["kind"] == "text" and n not in answers),
                None,
            )
        if number is None:
            await self.send(
                chat_id,
                "Tap “Own answer” under a question first, then reply with your answer.",
                markdown=False,
            )
            return True
        current = answers.get(number, Answer())
        keep = current.chosen if questions[number]["kind"] == "multi" else []
        answers[number] = Answer(chosen=keep, text=text)
        await self._save_draft(card_id, number, answers[number])
        await self.app.db.execute(
            "UPDATE telegram_card_messages SET awaiting = NULL WHERE card_id = ? AND chat_id = ?",
            (card_id, chat_id),
        )
        if self._immediate(card):
            note = await self._submit_card(card, answers)
            if note != "Sent.":
                await self.send(chat_id, note, markdown=False)
        else:
            await self._refresh_card(card)
        return True

    async def _catch_up_cards(self) -> None:
        """After a start: edit the messages of cards answered while the bot was down, and send
        the open cards that no chat has been told about yet."""
        try:
            for row in await self.app.db.fetchall(
                "SELECT DISTINCT card_id FROM telegram_card_messages"
            ):
                card = await self.app.chat.cards.get(int(row["card_id"]))
                if card is not None and card["status"] != "open":
                    await self._reflect_card(card)
            for row in await self.app.db.fetchall(
                "SELECT id FROM chat_cards WHERE status = 'open' "
                "AND id NOT IN (SELECT card_id FROM telegram_card_messages)"
            ):
                card = await self.app.chat.cards.get(int(row["id"]))
                if card is not None:
                    await self._announce_card(card)
        except Exception:
            log.exception("telegram: could not catch up on cards")

    # ------------------------------------------------------------------ proposals
    # A change the model proposes (`propose`): one message per allowed chat with Approve /
    # Reject buttons (and Review, the proposal in the web UI, when web_url is set). The
    # (chat, message) pairs are kept in kv (`telegram.proposal.<id>`) so the messages are
    # edited with the outcome whoever decides, also after a restart.

    @staticmethod
    def _proposal_key(proposal_id: int) -> str:
        return f"telegram.proposal.{proposal_id}"

    def _proposal_keyboard(self, proposal_id: int) -> InlineKeyboardMarkup:
        def button(label: str, prefix: str) -> InlineKeyboardButton:
            sig = self._sign_text(prefix, str(proposal_id))
            return InlineKeyboardButton(label, callback_data=f"{prefix}:{proposal_id}:{sig}")

        rows = [[button("\u2705 Approve", "pa"), button("\u274c Reject", "pr")]]
        web = self.cfg.web_url.strip().rstrip("/")
        if web:
            rows.append(
                [InlineKeyboardButton("\U0001f50d Review", url=f"{web}/#/proposals/{proposal_id}")]
            )
        return InlineKeyboardMarkup(rows)

    @staticmethod
    def _proposal_text(view: Any) -> str:
        """The message: what is proposed, why, and (decided) the outcome."""
        payload = view.payload
        what = {
            "improve_script": "a new script",
            "new_check": "a new check",
            "schedule": "another schedule",
            "disable": "to switch it off",
        }[view.kind]
        name = view.job_name or view.job_slug
        title = f"**Proposal: {md_escape(what)}** for {md_escape(name)}"
        lines = [f"{title} ({md_code(view.job_slug)})"]
        lines.append(md_escape(view.reason))
        if view.kind == "schedule":
            every = payload.get("cron") or (
                f"every {payload['interval_s']} s" if payload.get("interval_s") else "by hand only"
            )
            lines.append(f"Schedule: {md_escape(str(every))}")
        elif view.kind in ("improve_script", "new_check"):
            lines.append(f"Script: {len(str(payload.get('script', '')).splitlines())} lines")
            if view.test is not None:
                lines.append(
                    f"Test run: {md_escape(view.test.status)}, {md_escape(view.test.summary)}"
                )
        if view.status != "pending":
            outcome = {
                "approved": "Approved",
                "rejected": "Rejected",
                "failed": f"Approved, but it did not apply: {view.error or 'failed'}",
            }[view.status]
            by = f" (from {view.decided_by})" if view.decided_by else ""
            lines.append(f"**{md_escape(outcome + by)}**")
        return "\n\n".join(lines)

    async def _announce_proposal(self, proposal_id: int) -> None:
        try:
            view = await self.app.proposals.view(await self.app.proposals.get(proposal_id))
            if view.status != "pending":
                return
            sent: list[list[int]] = []
            for chat_id in sorted(self.allowed):
                try:
                    message = await self.send(
                        chat_id,
                        self._proposal_text(view),
                        reply_markup=self._proposal_keyboard(proposal_id),
                    )
                except TelegramError as exc:
                    log.warning("telegram: could not send proposal to chat %s: %s", chat_id, exc)
                    continue
                sent.append([chat_id, message[-1].message_id])
            if sent:
                await self.app.db.kv_set(self._proposal_key(proposal_id), sent)
        except Exception:
            log.exception("telegram: could not announce proposal %s", proposal_id)

    async def _reflect_proposal(
        self, proposal_id: int, only: tuple[int, int | None] | None = None
    ) -> None:
        """Edit the messages of a proposal with its outcome (buttons gone) and forget them."""
        key = self._proposal_key(proposal_id)
        known = [(int(c), int(m)) for c, m in await self.app.db.kv_get(key, [])]
        try:
            view = await self.app.proposals.view(await self.app.proposals.get(proposal_id))
        except Exception:
            return
        if view.status == "pending":
            return
        text = self._proposal_text(view)
        for chat_id, message_id in known:
            await self._edit(chat_id, message_id, text)
        if only and only[1] and (only[0], only[1]) not in known:
            await self._edit(only[0], only[1], text)
        if known:
            await self.app.db.execute("DELETE FROM kv WHERE key = ?", (key,))

    async def _on_proposal_button(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        if query is None or update.effective_chat is None:
            return
        parts = (query.data or "").split(":")
        if (
            len(parts) != 3
            or parts[0] not in ("pa", "pr")
            or not parts[1].isdigit()
            or not hmac.compare_digest(parts[2], self._sign_text(parts[0], parts[1]))
        ):
            log.warning("telegram: rejected a proposal button with a bad signature")
            await self._answer(query, "Invalid button.")
            return
        proposal_id = int(parts[1])
        message = query.message
        message_id = message.message_id if message is not None else None
        try:
            decided = await self.app.proposals.decide(proposal_id, parts[0] == "pa", "telegram")
        except ProposalNotFound:
            await self._answer(query, "This proposal no longer exists.")
            return
        except ProposalError as exc:
            await self._answer(query, str(exc)[:190])
            await self._reflect_proposal(proposal_id, only=(update.effective_chat.id, message_id))
            return
        note = {"approved": "Approved.", "rejected": "Rejected."}.get(
            decided["status"], f"It did not apply: {decided['error']}"
        )
        await self._answer(query, note[:190])
        await self._reflect_proposal(proposal_id, only=(update.effective_chat.id, message_id))

    async def _catch_up_proposals(self) -> None:
        """After a start: edit the messages of proposals decided while the bot was down."""
        try:
            for row in await self.app.db.fetchall(
                "SELECT key FROM kv WHERE key LIKE 'telegram.proposal.%'"
            ):
                tail = str(row["key"]).rsplit(".", 1)[-1]
                if tail.isdigit():
                    await self._reflect_proposal(int(tail))
        except Exception:
            log.exception("telegram: could not catch up on proposals")
