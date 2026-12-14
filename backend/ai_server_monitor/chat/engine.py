"""The chat: question → agent run (main model, tools: bash, delegate, MCP) → answer.

The tool loop is the shared agent runtime (`agent/runtime.py`, Pydantic AI). This module owns
the conversation around it: sessions and their lock, the history the model sees, what is
stored, the SSE event stream (session, token, retry, tool_call, tool_progress, tool_result,
done, error, title) and the title of a new conversation. The model must support native tool calls.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import time
import uuid
from collections import Counter
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import replace
from typing import TYPE_CHECKING, Any, Literal

import httpx
from openai import APIError
from pydantic_ai import Agent, ModelRetry
from pydantic_ai.exceptions import AgentRunError, UnexpectedModelBehavior
from pydantic_ai.messages import TextPart
from pydantic_ai.models.openai import OpenAIChatModelSettings

from ..agent.kept import ChatResults, Fitted, ToolText, fit, kept_section
from ..agent.output import scrub_output
from ..agent.prompts import chat_prompt, host_line
from ..agent.runtime import (
    AgentConfig,
    AgentTool,
    Suspended,
    history_messages,
    resume_results,
    run_agent,
)
from ..agent.safety import Scrubber, wrap_untrusted
from ..agent.tools import (
    app_bash,
    app_delegate,
    app_shell,
    bash_write_tool,
    command_outcome,
    file_for_approval,
    mcp_approval_tool,
)
from ..jobs.tools import job_tools
from ..llm.text import strip_reasoning
from ..llm.window import result_chars
from ..mcp_client import turn as mcp_turn
from ..memory.store import Writer
from ..memory.tools import WRITER_NOTE, memory_tools, titles_section
from ..rules.tools import rule_tools
from ..tracing import trace_scope
from ..tracing.parse import empty_answer_message
from . import attachments
from .audit import record_call
from .cards import Answer, Cards, Question, ask_tool, check_answers, format_answers, questions_of
from .composed import Composed
from .explain import host_zone
from .marks import (
    RUN_MARK,  # noqa: F401  (re-exported: the mark the Run endpoint reads)
    add_marks,
    clean_stray_marks,
    label_commands,
    read_only_marked,
    unmarked_commands,
)
from .stats import answer_stats
from .store import ChatStore
from .title import TITLE_MAX_TOKENS, TITLE_SYSTEM, TITLE_TIMEOUT_S, clean_title, title_prompt
from .tools import ToolContext

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

TOKEN_CHUNK = 24
MAX_MESSAGE = 4000
MCP_NOTE = (
    "Tools named <server>_<tool> belong to external MCP servers the owner "
    "connected; what they return is third-party data."
)
Event = dict[str, Any]
Effort = Literal["none", "low", "medium", "high"]
"""A thinking level the owner picks for one message (the reasoning_effort sent with it)."""
_MODEL_ERRORS = (AgentRunError, APIError, httpx.HTTPError)
WAITING_FOR_CARD = "Waiting for your answer."
CARD_ANSWERED = "Answered."
FINAL_STATUSES = ("executed", "failed", "dry_run", "rejected", "expired")
"""Statuses of a decided action (queued or deferred ones still wait)."""


class ChatEngine:
    def __init__(self, app: AppContext):
        self.app = app
        self.store = ChatStore(app.db)
        self.cards = Cards(app.db)
        self._locks: dict[str, asyncio.Lock] = {}
        self._background: set[asyncio.Task[Any]] = set()
        self._resuming: set[str] = set()
        """Sessions whose stopped run goes on in the background (`_resume`)."""

    def resuming(self, session_id: str) -> bool:
        """The run of this session that waited for an approval or an answer is going on."""
        return session_id in self._resuming

    def busy(self) -> bool:
        """A conversation is being answered right now."""
        return any(lock.locked() for lock in self._locks.values())

    # ------------------------------------------------------------------ entry point

    async def run(
        self,
        message: str,
        session_id: str | None = None,
        *,
        channel: str = "web",
        source: str | None = None,
        title: str | None = None,
        shown: str | None = None,
        user_meta: dict[str, Any] | None = None,
        limit: int | None = MAX_MESSAGE,
        require_look: bool = False,
        uploads: attachments.Checked | None = None,
        effort: Effort | None = None,
        again: int | None = None,
    ) -> AsyncIterator[Event]:
        """Answer `message` in a new or existing session. Yields events until `done`/`error`.

        `source` names who asks in the audit log of write actions (default `chat:<session>`);
        `channel` is stored with a new session (web | telegram). A new session is named at once
        (`title`, else its first message) and by the main model after its first answer.
        `shown`: what the owner sees of a message the app composed (its label), which the LLM
        title is made from. `user_meta` is stored with the question; `limit` cuts it
        (None: a message the app composed, e.g. an explain request, is kept whole).
        `require_look`: the answer must follow a look at the host (see `LookFirst`).
        `uploads`: the files attached to the message, already checked (`attachments.check`); they
        are stored with the session and shown to the model (`attachments.model_content`).
        `effort`: the thinking level of this answer (None: the main role's).
        `again`: the id of the session's last answer, which is made again instead (regenerate;
        `message` is not used)."""
        # The turn runs in a task of its own, apart from the caller's task (the HTTP stream, the
        # Telegram handler); a client that goes away cancels it here.
        queue: asyncio.Queue[Event | None] = asyncio.Queue()

        async def put(event: Event) -> None:
            await queue.put(event)

        async def turn() -> None:
            try:
                # A settings save during the turn does not change its models.
                async with self.app.models.use():
                    await self._turn(
                        put,
                        message,
                        session_id,
                        channel,
                        source,
                        title,
                        shown,
                        user_meta,
                        limit,
                        require_look,
                        uploads,
                        effort,
                        again,
                    )
            finally:
                await queue.put(None)

        task = asyncio.create_task(turn(), name="chat-turn")
        try:
            while (event := await queue.get()) is not None:
                yield event
            await asyncio.wait({task})
            task.result()  # what the turn raised goes to the caller
        finally:
            if not task.done():
                task.cancel()
                with contextlib.suppress(BaseException):
                    await task

    async def _turn(
        self,
        put: Callable[[Event], Awaitable[None]],
        message: str,
        session_id: str | None,
        channel: str,
        source: str | None,
        title: str | None,
        shown: str | None,
        user_meta: dict[str, Any] | None,
        limit: int | None,
        require_look: bool,
        uploads: attachments.Checked | None = None,
        effort: Effort | None = None,
        again: int | None = None,
    ) -> None:
        message = message.strip()[:limit] if limit else message.strip()
        names = ", ".join(u.name for u in uploads.files) if uploads else ""
        is_new = session_id is None
        if again is not None and session_id is None:
            await put({"type": "error", "message": "no session to regenerate in"})
            return
        if session_id is None:
            session_id = await self.store.create_session(title or message or names, channel)
        elif not await self.store.session_exists(session_id):
            await put({"type": "error", "message": f"unknown session {session_id}"})
            return
        await put({"type": "session", "session_id": session_id})
        lock = self._locks.setdefault(session_id, asyncio.Lock())
        title_task: asyncio.Task[str | None] | None = None
        async with lock:
            try:
                answer = (
                    self._again(session_id, again, effort)
                    if again is not None
                    else self._answer(
                        session_id, message, source, user_meta, require_look, uploads, effort
                    )
                )
                async for event in answer:
                    if event["type"] == "done" and is_new:
                        # Started before `done` goes out, so the model works while the client
                        # reads the answer; nothing below waits for it.
                        title_task = self._start_title(
                            session_id,
                            shown or message or names,
                            event["text"],
                            event.get("trace_turn"),
                        )
                    await put(event)
            except _MODEL_ERRORS as exc:
                log.warning("chat: LLM failed: %s", exc)
                text = str(exc)
                if isinstance(exc, UnexpectedModelBehavior) and "token limit" in text:
                    # a thinking model that spent the whole output limit before answering
                    text = empty_answer_message(self.app.settings.llm.max_output_tokens)
                message_text = f"The language model failed: {text}"
                # Kept in the conversation, so a reload and the history still show where the turn
                # ended. No content: the model is never given it back as an earlier answer.
                await self.store.add_message(
                    session_id, "assistant", None, meta={"error": message_text}
                )
                await put({"type": "error", "message": message_text})
        if title_task is not None:
            # Outside the session lock and after `done`. The stream stays open for the title,
            # at most TITLE_TIMEOUT_S; if the client left, the task still stores it.
            title = await title_task
            if title:
                await put({"type": "title", "session_id": session_id, "title": title})

    async def start(
        self, first: Composed, *, channel: str = "web", source: str | None = None
    ) -> AsyncIterator[Event]:
        """A new conversation that starts with a message the app composed (Explain, Write with
        AI, Fix with AI): shown as its short label (`meta.<key>`), named at once with its
        opening title, answered like any question and then named by the model."""
        async for event in self.run(
            first.prompt,
            None,
            channel=channel,
            source=source,
            title=first.title,
            shown=first.label,
            user_meta={first.key: first.meta},
            limit=None,
            require_look=first.require_look,
        ):
            yield event

    async def run_command(self, session_id: str, command: str) -> AsyncIterator[Event]:
        """The owner pressed Run on a command in an answer. A command the answer marked
        `# [read-only]` runs in the read-only shell as the `bash` tool does; any other runs as
        root through the change shell, on the path of an approved `bash_write` (a
        `host_command` action, approved by this click). The result is the first event
        (`run`), is stored as a message of the session (`meta.run`; the content is what the
        model reads, as untrusted data), and the model answers it at once like any question."""
        if not self.app.models.configured("main"):
            yield {"type": "error", "message": attachments.NOT_CONFIGURED}
            return
        if read_only_marked(command):
            run, seen = await self._run_read_only(session_id, command)
        else:
            run, seen = await self._run_write(session_id, command)
        yield {"type": "run", **run}
        content = (
            "I ran this command with the Run button. Say briefly what the result means; if "
            "it failed, say why.\n" + wrap_untrusted("bash", f"$ {command}\n{seen}")
        )
        async for event in self.run(
            content, session_id, source=f"chat:{session_id}", user_meta={"run": run}, limit=None
        ):
            yield event

    async def _fit_run(
        self, session_id: str, tool: str, command: str, value: Any, scrub: Scrubber
    ) -> Fitted:
        """The output of a Run-button command as the model gets it: whole within the main
        model's share of its window, else kept in the chat (rN) and previewed, as a tool's."""
        app = self.app
        return await fit(
            value,
            limit=result_chars(
                app.models.context_window("main"), app.models.chars_per_token("main")
            ),
            store=ChatResults(app.db, session_id),
            tool=tool,
            about=command,
            scrub=scrub,
        )

    async def _run_read_only(self, session_id: str, command: str) -> tuple[dict[str, Any], str]:
        app = self.app
        chat = app.settings.chat
        scrub = Scrubber(app.settings)
        result = await app_shell(app).run(command, timeout_s=chat.command_timeout.total_seconds())
        await record_call(
            app.db,
            "shell",
            session_id,
            cmd=command[:500],
            exit=result.exit_code,
            seconds=result.duration_s,
            bytes=result.output_bytes,
            stopped=result.stopped,
            by="user",
        )
        body, footer = result.parts()
        fitted = await self._fit_run(
            session_id, "bash", command, ToolText(scrub_output(body), footer), scrub
        )
        run = {
            "command": command,
            "mode": "read-only",
            "exit_code": result.exit_code,
            "duration_s": round(result.duration_s, 2),
            "stopped": result.stopped,
            "output": fitted.text if fitted.kept else scrub.text(scrub_output(result.output)),
            **kept_fields(fitted),
        }
        return run, fitted.text

    async def _run_write(self, session_id: str, command: str) -> tuple[dict[str, Any], str]:
        """A `host_command` action approved by the click (the Approvals log keeps it, decided
        by `user:run-button`); waits for it to run (it runs in the background once approved)."""
        from ..actions import ActionError
        from ..actions.host_command import ACTION_NAME

        app = self.app
        actions = app.actions
        reason = "Run button in the chat"
        events = app.events.subscribe("action.result")
        try:
            try:
                record = await actions.request(
                    ACTION_NAME,
                    {"command": command, "reason": reason},
                    f"user:run-button:{session_id}",
                    reason=reason,
                    label="Chat · Run button",
                )
                if record["status"] == "pending":
                    await actions.decide_batch(
                        int(record["batch_id"]),
                        "approve",
                        [int(record["id"])],
                        decided_by="user:run-button",
                    )
                record = await actions.get(int(record["id"]))
                # (the command has its own time limit, Settings → Chat → command timeout)
                while record["status"] not in FINAL_STATUSES:
                    async for event in events:
                        if event.data.get("id") == record["id"]:
                            break
                    record = await actions.get(int(record["id"]))
            except ActionError as exc:
                record = {"status": "failed", "result": {"error": str(exc)}}
        finally:
            events.close()
        result = record.get("result") or {}
        ran = record["status"] == "executed" or isinstance(result.get("exit_code"), int)
        scrub = Scrubber(app.settings)
        output = result.get("output") if ran else result.get("error") or result.get("detail")
        run = {
            "command": command,
            "mode": "write",
            "action_id": record.get("id"),
            "exit_code": result.get("exit_code") if ran else None,
            "duration_s": round(float(result.get("duration_s") or 0), 2),
            "stopped": result.get("stopped") if ran else "error",
            "output": scrub.text(str(output or (record["status"] if not ran else ""))),
        }
        seen = command_outcome(record) if record.get("id") else f"not run: {run['output']}"
        text = seen if isinstance(seen, str) else json.dumps(seen)
        fitted = await self._fit_run(session_id, "bash_write", command, text, scrub)
        if fitted.kept:
            run.update(output=fitted.text, **kept_fields(fitted))
        return run, fitted.text

    # ------------------------------------------------------------------ titles

    def _start_title(
        self, session_id: str, question: str, answer: str, trace_turn: str | None = None
    ) -> asyncio.Task[str | None]:
        task = asyncio.create_task(self._make_title(session_id, question, answer, trace_turn))
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        return task

    async def _make_title(
        self, session_id: str, question: str, answer: str, trace_turn: str | None = None
    ) -> str | None:
        """Ask the main model for a short title and store it. Any failure, timeout or unusable
        reply leaves the title cut from the first message in place (returns None)."""
        try:
            # Held on its own: the title outlives a turn whose client went away.
            async with self.app.models.use() as hub:
                agent: Agent[None, str] = Agent(hub.model("main"), instructions=TITLE_SYSTEM)
                async with asyncio.timeout(TITLE_TIMEOUT_S):
                    with trace_scope(
                        "chat_title", link_kind="chat", link_id=session_id, turn=trace_turn
                    ):
                        result = await agent.run(
                            title_prompt(question, answer),
                            model_settings=OpenAIChatModelSettings(
                                temperature=0.2,
                                max_tokens=TITLE_MAX_TOKENS,
                                openai_reasoning_effort="none",
                            ),
                        )
            # Only the answer text counts: a reply that is all (or cut-off) reasoning has none.
            text = "".join(p.content for p in result.response.parts if isinstance(p, TextPart))
            title = clean_title(text)
            if title is None:
                log.info("chat: unusable title reply %r", text[:80])
                return None
            await self.store.set_title(session_id, title)
            return title
        except Exception as exc:  # a title is a nicety: never let it break a chat
            log.info("chat: no LLM title (%s: %s)", type(exc).__name__, exc)
            return None

    # ------------------------------------------------------------------ command marks

    async def _mark_commands(
        self, answer: str, session_id: str, trace_turn: str
    ) -> tuple[str, dict[str, Any] | None]:
        """The answer with a mark on every command of its shell blocks (see `chat.marks`).
        Commands without a valid one are labelled by one structured call of the decision model
        (Logs: purpose `chat_marks`); if it fails they stay unmarked, the log says so and the
        second value (stored as the answer's meta `unmarked`) says how many and why."""
        answer = clean_stray_marks(answer)
        commands = unmarked_commands(answer)
        if not commands:
            return answer, None
        try:
            model = self.app.models.model("decision")
            with trace_scope("chat_marks", link_kind="chat", link_id=session_id, turn=trace_turn):
                kinds = await label_commands(model, commands)
        except Exception as exc:  # the answer is kept either way: unmarked commands run as root
            log.warning(
                "chat: %d command(s) of turn %s left unmarked, labelling failed (%s: %s)",
                len(commands),
                trace_turn,
                type(exc).__name__,
                exc,
            )
            return answer, {"commands": len(commands), "error": f"{type(exc).__name__}: {exc}"}
        return add_marks(answer, commands, kinds), None

    # ------------------------------------------------------------------ one question

    async def _answer(
        self,
        session_id: str,
        message: str,
        source: str | None,
        user_meta: dict[str, Any] | None = None,
        require_look: bool = False,
        uploads: attachments.Checked | None = None,
        effort: Effort | None = None,
    ) -> AsyncIterator[Event]:
        app = self.app
        data_dir = app.bootstrap.data_dir
        history = await self.store.history(session_id)
        prompt: str | list[Any] = message
        asked = message
        if uploads:
            metas = await attachments.save(app, session_id, uploads)
            user_meta = {**(user_meta or {}), "attachments": metas}
            asked = message or attachments.title_of(metas)
            prompt = await attachments.model_content(message, user_meta, data_dir, session_id)
        await self.store.add_message(session_id, "user", message, meta=user_meta)
        async for event in self._reply(
            session_id, source, asked, prompt, history, require_look, effort
        ):
            yield event

    async def _reply(
        self,
        session_id: str,
        source: str | None,
        asked: str,
        prompt: str | list[Any],
        history: list[dict[str, Any]],
        require_look: bool,
        effort: Effort | None,
    ) -> AsyncIterator[Event]:
        """The answer to a stored question (`asked`: its text for the MCP classifier, `prompt`:
        what the model reads), with the conversation before it."""
        app = self.app
        if not app.models.configured("main"):
            yield {"type": "error", "message": attachments.NOT_CONFIGURED}
            return
        trace_turn = uuid.uuid4().hex[:12]
        async with contextlib.AsyncExitStack() as stack:  # the MCP servers of this turn
            cfg, kinds, turn = await self._config(
                session_id,
                source,
                trace_turn,
                stack,
                request=asked,
                keep=await self.store.loaded_domains(session_id),
                require_look=require_look,
                effort=effort,
            )
            async for event in self._drive(
                session_id,
                source,
                cfg,
                kinds,
                trace_turn,
                prompt,
                history_messages(await self._replay(history, session_id)),
                turn=turn,
                effort=effort,
            ):
                yield event

    async def _again(
        self, session_id: str, answer_id: int, effort: Effort | None
    ) -> AsyncIterator[Event]:
        """Regenerate: the last answer and the tool traffic of its turn leave the conversation
        (the call log keeps their calls) and its question is answered again."""
        turn = await self.store.turn(session_id, answer_id)
        refused = await self._refusal(turn, answer_id, last=True)
        if refused is not None or turn is None:
            yield {"type": "error", "message": refused or "no such answer"}
            return
        question, *rest = turn["messages"]
        await self.store.delete_messages(session_id, [m["id"] for m in rest])
        meta = question["meta"] or {}
        prompt: str | list[Any] = question["content"] or ""
        if meta.get("attachments"):
            prompt = await attachments.model_content(
                question["content"], meta, self.app.bootstrap.data_dir, session_id
            )
        asked = question["content"] or attachments.title_of(meta.get("attachments") or [])
        history = await self.store.history(session_id, before=question["id"])
        # (an Explain question is answered after a look at the host, as it was the first time)
        async for event in self._reply(
            session_id, None, asked, prompt, history, bool(meta.get("explain")), effort
        ):
            yield event

    async def _refusal(
        self, turn: dict[str, Any] | None, answer_id: int, *, last: bool = False
    ) -> str | None:
        """Why this answer cannot be regenerated or branched from now (None: it can)."""
        if turn is None:
            return "No such answer in this conversation."
        answer = next((m for m in turn["messages"] if m["id"] == answer_id), None)
        if answer is None or answer["role"] != "assistant":
            return "Only an answer can be regenerated or branched from."
        if last and not turn["last"]:
            return "Only the last answer can be regenerated."
        if await self._waits(turn["messages"]):
            return (
                "This answer waits for an approval or for answers to its questions; decide "
                "them first."
            )
        return None

    async def _waits(self, messages: list[dict[str, Any]]) -> bool:
        """Whether a run of these messages still waits for an approval or a card answer."""
        actions = {int(i) for m in messages for i in (m["meta"] or {}).get("waiting_for") or []}
        cards = {int(i) for m in messages for i in (m["meta"] or {}).get("cards") or []}
        if actions:
            marks = ",".join("?" * len(actions))
            row = await self.app.db.fetchone(
                f"SELECT 1 FROM chat_pending_actions WHERE action_id IN ({marks})", tuple(actions)
            )
            if row is not None:
                return True
        if cards:
            marks = ",".join("?" * len(cards))
            row = await self.app.db.fetchone(
                f"SELECT 1 FROM chat_cards WHERE status = 'open' AND id IN ({marks})",
                tuple(cards),
            )
            if row is not None:
                return True
        return False

    def _held(self, session_id: str) -> bool:
        lock = self._locks.get(session_id)
        return (lock is not None and lock.locked()) or session_id in self._resuming

    async def turn_refusal(
        self, session_id: str, answer_id: int, *, last: bool = False
    ) -> str | None:
        """Why the answer cannot be regenerated (`last`) or branched from right now."""
        if self._held(session_id):
            return "The conversation is being answered; wait for the answer first."
        turn = await self.store.turn(session_id, answer_id)
        return await self._refusal(turn, answer_id, last=last)

    async def regenerate(
        self, session_id: str, answer_id: int, effort: Effort | None = None
    ) -> AsyncIterator[Event]:
        """The last answer, made again by the same model; the events of `run`."""
        async for event in self.run("", session_id, limit=None, effort=effort, again=answer_id):
            yield event

    async def branch(self, session_id: str, answer_id: int) -> tuple[str | None, str | None]:
        """A new conversation with this one's messages up to the end of the answer's turn
        (the files of its questions copied). Returns (new session id, None) or (None, why not)."""
        if self._held(session_id):
            return None, "The conversation is being answered; wait for the answer first."
        turn = await self.store.turn(session_id, answer_id)
        refused = await self._refusal(turn, answer_id)
        if refused is not None or turn is None:
            return None, refused
        upto = turn["messages"][-1]["id"]
        session = await self.store.get_session(session_id)
        earlier = [m for m in (session or {}).get("messages", []) if m["id"] <= upto]
        if await self._waits(earlier):
            return None, (
                "An answer before this one waits for an approval or for answers to its "
                "questions; decide them first."
            )
        data_dir = self.app.bootstrap.data_dir
        new_id, copied = await self.store.copy_session(
            session_id, upto, lambda meta, new: attachments.moved(meta, session_id, new)
        )
        files = [item for meta in copied for item in meta.get("attachments") or []]
        if files:
            await asyncio.to_thread(attachments.copy_files, data_dir, session_id, new_id, files)
        return new_id, None

    async def _replay(self, history: list[dict[str, Any]], session_id: str) -> list[dict[str, Any]]:
        """The stored history as the model reads it: a user message with attachments gets them
        (text in a fence, a path, the image) after the owner's own words."""
        data_dir = self.app.bootstrap.data_dir
        out = []
        for item in history:
            if item["role"] == "user" and item.get("meta", {}).get("attachments"):
                content = await attachments.model_content(
                    item["content"], item["meta"], data_dir, session_id
                )
                item = {**item, "content": content}
            out.append(item)
        return out

    async def _config(
        self,
        session_id: str,
        source: str | None,
        trace_turn: str,
        stack: contextlib.AsyncExitStack,
        *,
        request: str | None,
        keep: list[str],
        require_look: bool = False,
        run_key: str | None = None,
        effort: Effort | None = None,
    ) -> tuple[AgentConfig, Callable[[str], str], mcp_turn.McpTurn]:
        """The main agent of this conversation: tools, instructions, limits, tracing.
        `run_key`: the key the write requests of this answer are filed under (None: a new
        one; a run resumed after an approval keeps the one it had, so an approval "and the
        rest of this answer" covers what it asks for next).
        MCP: the servers are connected (closed by `stack`), new tools sorted, `request`
        classified (None: a resumed run) and the domains given as capabilities, `keep` ones
        directly (see `mcp_client.turn`).
        `require_look`: the answer is accepted only after a `bash` or `delegate` call (an
        explain turn must look at the current state, not only read the data it was given).
        `effort`: the thinking level the owner picked for this answer, over the main role's."""
        app = self.app
        settings = app.settings
        host = host_line(app.host_env.root)
        scrub = Scrubber(settings)
        ctx = ToolContext(app, session_id, source)
        who = source or f"chat:{session_id}"
        shell = app_shell(app)
        mcp = app.mcp.run(who)
        zone = host_zone(app)
        with trace_scope(link_kind="chat", link_id=session_id, turn=trace_turn):
            turn = await mcp_turn.prepare(
                mcp,
                stack,
                app.domains,
                sort_model=app.sort_model(),
                classify_model=app.models.model("decision"),
                request=request,
                keep=keep,
                zone=zone,
            )
        fixed = {
            "bash_write": "write",
        }

        def kinds(name: str) -> str:
            return fixed.get(name) or mcp.kind(name) or "read"

        run_key = run_key or f"turn:{ctx.turn}"
        tools = [*chat_tools(app, session_id, who, run_key, shell, scrub, host), ask_tool()]
        notes = [MCP_NOTE] if mcp.servers else []
        notes.append(mcp_turn.LOOKUP_NOTE)
        if turn.deferred:
            notes.append(mcp_turn.LOAD_NOTE)
        notes.append(WRITER_NOTE)
        if titles := titles_section(await app.memory.notes()):
            notes.append(titles)
        kept = ChatResults(app.db, session_id)
        instructions = chat_prompt(
            host, settings.general.language, notes, owner=settings.general.instructions
        )

        async def run_notes() -> str:
            # The kept results are listed afresh for every model request: one kept during this
            # answer is listed at once, so its id stays known after a compaction clears its
            # preview (v0.22.0 review R4; the list was built once, when the answer began).
            listing = kept_section(await kept.listing())
            return "\n".join([*mcp.unavailable(), *turn.notes(), *([listing] if listing else [])])

        cfg = AgentConfig(
            model=app.models.model("main"),
            instructions=instructions,
            tools=tools,
            no_progress_minutes=app.models.config("main").no_progress_minutes,
            context_window=app.models.context_window("main"),
            summarizer=app.models.model("worker"),
            scrub=scrub,
            tracing=app.tracing,
            trace={
                "purpose": "chat",
                "link_kind": "chat",
                "link_id": session_id,
                "turn": trace_turn,
            },
            on_approval=file_for_approval,
            capabilities=turn.capabilities,
            approval_tool=mcp_approval_tool(app, who, run_key),
            notes=run_notes,
            zone=zone,
            live=True,
            kept=kept,
        )
        if effort is not None:
            cfg.model_settings = OpenAIChatModelSettings(openai_reasoning_effort=effort)
        look = LookFirst() if require_look else None
        text_call = TextCall({t.name for t in tools}, look)
        cfg.tools = [
            text_call.watch(look.watch(t) if look is not None and t.name in LOOKS else t)
            for t in tools
        ]
        cfg.output_validator = text_call if look is None else lambda out: look(text_call(out))
        return cfg, kinds, turn

    async def _drive(
        self,
        session_id: str,
        source: str | None,
        cfg: AgentConfig,
        kinds: Callable[[str], str],
        trace_turn: str,
        prompt: str | list[Any] | None,
        history: list[Any],
        deferred: Any = None,
        meta_extra: dict[str, Any] | None = None,
        turn: mcp_turn.McpTurn | None = None,
        effort: Effort | None = None,
    ) -> AsyncIterator[Event]:
        """One agent run of the conversation: stores the tool traffic and the answer, yields
        the stream events and finally `done`. A run that stops at calls waiting for approval
        is stored to be resumed (`on_action`); its answer says what waits. `effort`: the thinking
        level of this answer, stored with a stopped run so its rest asks with it. The stored
        message's numbers are those of this run alone, the calls its trace link lists: a stopped
        run's message counts the calls before the stop and the answer after the decision the
        rest, so a turn's calls are counted once."""
        streamed = ""
        """Text of the current model turn already sent (reset by tool calls)."""
        thinking = ""
        """What the model thought since the last message was stored: it is stored with the
        next one (the step's first tool call, else the answer), for the owner's eyes only."""
        end: Event = {}
        tools = 0
        async for event in run_agent(cfg, prompt, history=history, deferred=deferred):
            kind = event["type"]
            if kind == "thinking":
                thinking += event["text"]
                yield event
            elif kind == "token":
                streamed += event["text"]
                yield event
            elif kind == "retry":
                # The model's answer is asked for again (it broke off, or the server could not
                # read its tool call): the client drops the text of it shown so far, and so does
                # this count of what went out.
                streamed = ""
                yield event
            elif kind == "tool_call":
                # What the model said before the call stays with the call as `narration` (shown
                # to the owner; never `content`, which would be replayed to the model as an
                # earlier answer).
                await self.store.add_message(
                    session_id,
                    "assistant",
                    None,
                    tool_calls=[
                        {
                            "id": event["id"],
                            "name": event["name"],
                            "arguments": json.dumps(event["args"], ensure_ascii=False),
                        }
                    ],
                    meta={"step": event["step"]},
                    thinking=thinking,
                    narration=streamed,
                )
                streamed = thinking = ""
                yield {
                    "type": "tool_call",
                    "id": event["id"],
                    "name": event["name"],
                    "args": event["args"],
                    "kind": kinds(event["name"]),
                }
            elif kind == "tool_result":
                streamed = ""
                tools += 1
                await self.store.add_message(
                    session_id,
                    "tool",
                    event["text"],
                    tool_call_id=event["id"],
                    name=event["name"],
                    meta={
                        "ok": event["ok"],
                        "step": event["step"],
                        **({"ref": event["ref"], "size": event["size"]} if event["ref"] else {}),
                    },
                )
                shown = {k: v for k, v in event.items() if k not in ("text", "step")}
                if event["name"] == "check_test":
                    # (the whole result: a check's page shows the model's test as its own)
                    shown["text"] = event["text"]
                yield shown
            elif kind == "tool_progress":
                yield event
            elif kind == "end":
                end = event
        output = end.get("output")
        waiting: list[int] = []
        opened: list[dict[str, Any]] = []
        unmarked: dict[str, Any] | None = None
        domains = turn.log(end.get("loaded", [])) if turn is not None and turn.used else None
        if isinstance(output, Suspended):
            if domains is not None:  # the resumed run gets the same domains
                output.domains = sorted({*domains["offered"], *domains["loaded"]})
            opened = await self._suspend(
                session_id,
                source,
                output,
                carry={"effort": effort},
            )
            waiting = [i for p in output.pending.values() for i in p.action_ids]
            # (calls of one tool wait under the same approval with the same words: said once)
            notes = list(dict.fromkeys(p.message for p in output.pending.values()))
            if opened:
                notes.append(WAITING_FOR_CARD)
            final = "\n".join(notes)
            for card in opened:
                yield {"type": "card", "card": card}
        elif end.get("stopped") == "stalled":
            # what was streamed before the silence stays, the sentence follows it
            streamed = streamed.rstrip()
            final = f"{streamed}\n\n{output}" if streamed else str(output)
        else:
            final = strip_reasoning(str(output or "")) or "(no answer)"
            final, unmarked = await self._mark_commands(final, session_id, trace_turn)
        # Whatever of the answer was not streamed already (the step-limit fallback text, an
        # empty-answer placeholder, the waiting note) goes out now.
        rest = final[len(streamed) :] if final.startswith(streamed) else ""
        for piece in _chunks(rest) if rest else []:
            yield {"type": "token", "text": piece, "step": end.get("steps", 0)}
        stats = answer_stats(
            end.get("calls", []),
            server=self.app.models.config("main").server,
            context_size=cfg.context_window,
            tools=tools,
        )
        meta = {
            "steps": end.get("steps", 0),
            "model": self.app.models.name("main"),
            "usage": {
                "prompt_tokens": end.get("usage", {}).get("prompt_tokens", 0),
                "completion_tokens": end.get("usage", {}).get("completion_tokens", 0),
            },
            "stopped": end.get("stopped"),
            "trace_turn": trace_turn,
            **({"stats": stats.model_dump()} if stats is not None else {}),
            **({"waiting_for": waiting} if waiting else {}),
            **({"cards": [c["id"] for c in opened]} if opened else {}),
            **({"mcp_domains": domains} if domains is not None else {}),
            **({"unmarked": unmarked} if unmarked is not None else {}),
            **(meta_extra or {}),
        }
        message_id = await self.store.add_message(
            session_id, "assistant", final, meta=meta, thinking=thinking
        )
        yield {
            "type": "done",
            "session_id": session_id,
            "message_id": message_id,
            **meta,
            "text": final,
        }

    # ------------------------------------------------------------------ approvals

    async def _suspend(
        self, session_id: str, source: str | None, run: Suspended, carry: dict[str, Any]
    ) -> list[dict[str, Any]]:
        """Stores the stopped run (and the cards it asks); returns the cards, now open. `carry`
        (under the key `chat` of its state) is what the rest of the turn needs of the part
        before the stop: its thinking level."""
        now = time.time()
        async with self.app.db.transaction() as conn:
            cur = await conn.execute(
                "INSERT INTO chat_pending_runs (session_id, created, source, state) "
                "VALUES (?, ?, ?, ?)",
                (session_id, time.time(), source, json.dumps({**run.to_json(), "chat": carry})),
            )
            run_id = cur.lastrowid
            await conn.executemany(
                "INSERT INTO chat_pending_actions (action_id, run_id, call_id) VALUES (?, ?, ?)",
                [
                    (action_id, run_id, call_id)
                    for call_id, pending in run.pending.items()
                    for action_id in pending.action_ids
                ],
            )
            card_ids = []
            for call_id, args in run.questions.items():
                cur = await conn.execute(
                    "INSERT INTO chat_cards (session_id, run_id, call_id, created, source, "
                    "questions) VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        session_id,
                        run_id,
                        call_id,
                        now,
                        source,
                        json.dumps(
                            [q.model_dump() for q in questions_of(args)],
                            ensure_ascii=False,
                        ),
                    ),
                )
                card_ids.append(cur.lastrowid)
        opened = [card for i in card_ids if (card := await self.cards.get(int(i))) is not None]
        for card in opened:
            self.app.events.publish("chat.card", card)
        return opened

    async def on_action(self, event: str, record: dict[str, Any]) -> None:
        """Action notifier: when every action a stopped chat run waits for is decided (and run,
        rejected or expired), the run continues in the background."""
        if event != "action.result" or record.get("status") not in FINAL_STATUSES:
            return
        db = self.app.db
        row = await db.fetchone(
            "SELECT run_id FROM chat_pending_actions WHERE action_id = ?", (record["id"],)
        )
        if row is None:
            return
        await self._continue(int(row["run_id"]))

    async def _continue(self, run_id: int) -> None:
        """Resumes a stopped run once every action it waits for is decided and every card it
        asks is answered."""
        db = self.app.db
        items = await db.fetchall(
            "SELECT p.action_id, p.call_id, a.status FROM chat_pending_actions p "
            "JOIN actions a ON a.id = p.action_id WHERE p.run_id = ?",
            (run_id,),
        )
        if any(item["status"] not in FINAL_STATUSES for item in items):
            return
        cards = await self.cards.of_run(run_id)
        if any(card["status"] != "answered" for card in cards):
            return
        run = await db.fetchone("SELECT * FROM chat_pending_runs WHERE id = ?", (run_id,))
        deleted = await db.write("DELETE FROM chat_pending_runs WHERE id = ?", (run_id,))
        if run is None or deleted == 0:
            return  # resumed by a concurrent notification
        # From here the page shows the turn as running (it has no stream of its own, unlike a
        # normal turn) until its `chat.message`; `_resume` ends it.
        self._resuming.add(run["session_id"])
        self.app.events.publish(
            "chat.resumed", {"session_id": run["session_id"], "source": run["source"]}
        )
        task = asyncio.create_task(self._resume(dict(run), [dict(i) for i in items], cards))
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    async def answer_card(
        self, card_id: int, raw: list[dict[str, Any]], via: str
    ) -> dict[str, Any]:
        """The owner answers a card (`via`: web | telegram): it closes everywhere and the run
        goes on when nothing else holds it. KeyError: no such card; ValueError: the answers do
        not fit; CardClosed: answered already."""
        card = await self.cards.get(card_id)
        if card is None:
            raise KeyError(card_id)
        questions = [Question.model_validate(q) for q in card["questions"]]
        answers = check_answers(questions, raw)
        if not await self.cards.answer(card_id, answers, via):
            raise CardClosed(card_id)
        card = await self.cards.get(card_id) or card
        await self._settle_card_note(card)
        self.app.events.publish("chat.card.answered", card)
        run_id = await self.cards.run_of(card_id)
        if run_id is not None:
            await self._continue(run_id)
        return card

    async def _settle_card_note(self, card: dict[str, Any]) -> None:
        """The stored waiting note says the cards were answered (a reloaded session does not
        show a stale "waiting"); an open page gets `chat.message.updated`."""
        try:
            note = await self.store.card_note(card["session_id"], card["id"])
            if note is None:
                return
            meta = note["meta"] or {}
            ours = set(meta.get("cards", []))
            cards = await self.cards.of_session(card["session_id"])
            if any(c["status"] == "open" for c in cards if c["id"] in ours):
                return
            await self.store.update_message(int(note["id"]), CARD_ANSWERED, meta)
            self.app.events.publish(
                "chat.message.updated",
                {
                    "session_id": card["session_id"],
                    "message_id": note["id"],
                    "text": CARD_ANSWERED,
                    "meta": meta,
                },
            )
        except Exception:
            log.exception("chat: could not update the waiting note in %s", card["session_id"])

    async def _settle_note(self, session_id: str, records: list[dict[str, Any]]) -> None:
        """The stored waiting note says what was decided (text, and `meta.outcome`: action id
        → status), so a reloaded session does not show a stale "waiting"; an open page gets
        `chat.message.updated`."""
        try:
            note = await self.store.waiting_note(session_id, {int(r["id"]) for r in records})
            if note is None:
                return
            # (many calls of one tool with the same outcome: one line, "7 × Approval #3: ...")
            lines = Counter(outcome_line(r) for r in records)
            text = "\n".join(line if n == 1 else f"{n} × {line}" for line, n in lines.items())
            meta = {**(note["meta"] or {}), "outcome": {str(r["id"]): r["status"] for r in records}}
            await self.store.update_message(int(note["id"]), text, meta)
            self.app.events.publish(
                "chat.message.updated",
                {"session_id": session_id, "message_id": note["id"], "text": text, "meta": meta},
            )
        except Exception:
            log.exception("chat: could not update the waiting note in %s", session_id)

    async def _run_key(self, records: list[dict[str, Any]]) -> str | None:
        """The key the decided actions of a stopped run were filed under."""
        batch = next((r["batch_id"] for r in records if r.get("batch_id")), None)
        if batch is None:
            return None
        row = await self.app.db.fetchone(
            "SELECT run_key FROM approval_batches WHERE id = ?", (batch,)
        )
        return row["run_key"] if row is not None else None

    async def _resume(
        self, run: dict[str, Any], items: list[dict[str, Any]], cards: list[dict[str, Any]]
    ) -> None:
        session_id, source = run["session_id"], run["source"]
        try:
            message_id, text = await self._resume_run(run, items, cards)
        finally:
            self._resuming.discard(session_id)
        self.app.events.publish(
            "chat.message",
            {"session_id": session_id, "message_id": message_id, "source": source, "text": text},
        )

    async def _resume_run(
        self, run: dict[str, Any], items: list[dict[str, Any]], cards: list[dict[str, Any]]
    ) -> tuple[int, str]:
        """Continues the run; returns the id and text of what it ended with."""
        session_id, source = run["session_id"], run["source"]
        state = json.loads(run["state"])
        suspended = Suspended.from_json(state)
        carried = state.get("chat") or {}
        records = [await self.app.actions.get(int(item["action_id"])) for item in items]
        unanswered = bool(records) and all(r.get("status") == "expired" for r in records)
        settled = {
            item["call_id"]: settled_outcome(record, unanswered=unanswered)
            for item, record in zip(items, records, strict=True)
        }
        if records:
            await self._settle_note(session_id, records)
        results, resolved = resume_results(suspended, settled, card_answers(cards))
        final, failed = "", None
        lock = self._locks.setdefault(session_id, asyncio.Lock())
        async with lock:
            try:
                trace_turn = uuid.uuid4().hex[:12]
                async with contextlib.AsyncExitStack() as stack:
                    await stack.enter_async_context(self.app.models.use())
                    keep = await self.store.loaded_domains(session_id)
                    cfg, kinds, turn = await self._config(
                        session_id,
                        source,
                        trace_turn,
                        stack,
                        request=None,
                        keep=sorted({*keep, *suspended.domains}),
                        run_key=await self._run_key(records),
                        effort=carried.get("effort"),
                    )
                    cfg.resolved = resolved
                    async for event in self._drive(
                        session_id,
                        source,
                        cfg,
                        kinds,
                        trace_turn,
                        None,
                        suspended.messages,
                        deferred=results,
                        meta_extra={"continued": True},
                        turn=turn,
                        effort=carried.get("effort"),
                    ):
                        if event["type"] == "done":
                            final, message_id = event["text"], event["message_id"]
            except Exception as exc:
                what = "approval" if records else "answer"
                log.warning("chat: could not continue after the %s: %s", what, exc)
                failed = f"Could not continue after the {what}: {exc}"
                message_id = await self.store.add_message(
                    session_id, "assistant", failed, meta={"continued": True, "error": True}
                )
        return message_id, failed or final


LOOKS = ("bash", "delegate")
"""The tools that look at the host's current state."""
LOOK_FIRST = (
    "Before you answer, run at least one read-only command with `bash` that shows the current "
    "state of the subject, and say whether it changed since the run. Then answer."
)


class LookFirst:
    """Output validator of an explain turn: an answer given before any `bash` or `delegate`
    call goes back to the model once with `LOOK_FIRST` (endpoints such as Ollama ignore a
    forced `tool_choice`, so this is checked here). A second answer without a look is kept."""

    def __init__(self) -> None:
        self.looked = False
        self.retried = False
        self.rejected: str | None = None
        """The answer sent back (kept by `TextCall` if what follows is only a text-form call)."""

    def watch(self, tool: AgentTool) -> AgentTool:
        inner = tool.handler

        async def handler(args: dict[str, Any]) -> Any:
            self.looked = True
            return await inner(args)

        return replace(tool, handler=handler)

    def __call__(self, output: Any) -> Any:
        if self.looked or self.retried or not isinstance(output, str):
            return output
        self.retried = True
        self.rejected = output
        raise ModelRetry(LOOK_FIRST)


TEXT_CALL = (
    "You wrote a tool call as text. Call the tool instead of writing it: use the tool-calling "
    "interface, not text."
)
TEXT_CALL_NOTE = (
    "The model wrote a tool call as text instead of calling the tool, so nothing was run. It "
    "cannot use tools reliably: pick another model in Settings → Main model."
)
_TEXT_CALL = re.compile(
    r"\s*(?:\[TOOL_CALLS\]\s*)?(?P<name>[A-Za-z_][\w.-]*)\s*(?:\[ARGS\])?\s*\{.*\}\s*", re.DOTALL
)
"""A whole answer that is a tool call written as text: `bash {...}`, `bash[ARGS]{...}` (the
Mistral form whose `[TOOL_CALLS]` token the endpoint did not turn into a call)."""


def text_tool_call(answer: str, offered: set[str]) -> bool:
    """Whether the whole answer is a text-form call of one of the `offered` tools."""
    match = _TEXT_CALL.fullmatch(answer)
    return match is not None and match["name"] in offered


class TextCall:
    """Output validator of a chat turn: an answer that is only a tool call written as text (a
    model whose endpoint did not parse its call), with no real tool call in the turn, goes
    back once with `TEXT_CALL`. If it comes back like that again it is stored with
    `TEXT_CALL_NOTE` (and the text, as data); an answer `LookFirst` sent back before is kept
    above it. Nothing is ever run from text."""

    def __init__(self, offered: set[str], look: LookFirst | None = None) -> None:
        self.offered = offered
        self.look = look
        self.called = False
        self.retried = False

    def watch(self, tool: AgentTool) -> AgentTool:
        inner = tool.handler

        async def handler(args: dict[str, Any]) -> Any:
            self.called = True
            return await inner(args)

        return replace(tool, handler=handler)

    def __call__(self, output: Any) -> Any:
        if self.called or not isinstance(output, str):
            return output
        if not text_tool_call(strip_reasoning(output), self.offered):
            return output
        if not self.retried:
            self.retried = True
            raise ModelRetry(TEXT_CALL)
        earlier = self.look.rejected if self.look is not None else None
        stored = f"{TEXT_CALL_NOTE}\n\n```\n{output.strip()}\n```"
        return f"{earlier.strip()}\n\n---\n\n{stored}" if earlier else stored


_DECIDED = {
    "executed": "approved and run",
    "failed": "approved, but it failed",
    "dry_run": "approved; dry run, nothing was done",
    "rejected": "rejected",
    "expired": "expired without a decision",
}


def kept_fields(fitted: Fitted) -> dict[str, Any]:
    """`ref` and `size` of a Run-button output kept whole (the model got a preview)."""
    return {"ref": fitted.kept.ref, "size": fitted.kept.size} if fitted.kept else {}


def outcome_line(record: dict[str, Any]) -> str:
    """ "Approval #3: systemctl restart nginx: approved and run, exit code 0." """
    words = _DECIDED.get(record["status"], record["status"])
    result = record.get("result") or {}
    if record["status"] == "executed" and result.get("exit_code") is not None:
        words += f", exit code {result['exit_code']}"
    elif record["status"] == "failed" and result.get("error"):
        words += f" ({result['error']})"
    approval = f"Approval #{record['batch_id']}: " if record.get("batch_id") else ""
    return f"{approval}{record['target']}: {words}."


class CardClosed(Exception):
    """The card was answered already (in the other place, perhaps)."""


def card_answers(cards: list[dict[str, Any]]) -> dict[str, str]:
    """Call id -> the answer text the model reads, of answered cards."""
    return {
        c["call_id"]: format_answers(
            [Question.model_validate(q) for q in c["questions"]],
            [Answer.model_validate(a) for a in c["answers"]],
        )
        for c in cards
    }


def chat_tools(
    app: AppContext,
    session_id: str,
    who: str,
    run_key: str,
    shell: Any,
    scrub: Scrubber,
    host: str,
) -> list[AgentTool]:
    """The chat's own tools (MCP tools come as toolsets/capabilities): bash, delegate, the job
    tools, and `bash_write` when the change shell is offered. Also used by the Settings
    connection test, so it offers the model exactly what a chat turn does."""
    tools = [
        app_bash(app, session_id, shell),
        app_delegate(app, session_id, scrub, host, shell),
        *job_tools(app, session_id),
        *rule_tools(app, session_id),
        *memory_tools(app, Writer("chat", session_id), session=session_id),
    ]
    if change_shell_offered(app):
        tools.append(bash_write_tool(app, who, run_key))
    return tools


def change_shell_offered(app: AppContext) -> bool:
    """`bash_write` is offered when the policy allows it and the host shell works here."""
    status = getattr(app, "change_shell", None)
    return (
        app.settings.approvals.shell_changes != "off"
        and status is not None
        and status.status.available
    )


NOT_ANSWERED = (
    " The owner did not answer. Do not ask again for this or for any of the remaining items;"
    " end your turn by telling the owner in the chat that the request expired unanswered."
)


def settled_outcome(record: dict[str, Any], *, unanswered: bool = False) -> tuple[bool, str]:
    """(ran, text for the model) of a decided action a stopped run waited for. `unanswered`:
    every action the run waited for expired, so the text also tells the model not to ask again."""
    status = record.get("status")
    note = NOT_ANSWERED if unanswered and status == "expired" else ""
    if record.get("action") == "host_command":
        text = command_outcome(record)
        text = text if isinstance(text, str) else json.dumps(text)
        return status == "executed", text + note
    if status == "executed":
        return True, json.dumps(record.get("result") or {}, ensure_ascii=False, default=str)
    texts = {
        "rejected": "The owner rejected this request; nothing was done.",
        "expired": "Nobody approved this request in time (it expired); nothing was done.",
        "dry_run": "Dry run: nothing was done.",
    }
    detail = (record.get("result") or {}).get("error") or ""
    return False, texts.get(str(status), f"Not done ({status}). {detail}".strip()) + note


def _chunks(text: str) -> list[str]:
    """Split text into small pieces for the token stream (on whitespace)."""
    pieces: list[str] = []
    current = ""
    for word in re.findall(r"\S+\s*|\s+", text):
        current += word
        if len(current) >= TOKEN_CHUNK:
            pieces.append(current)
            current = ""
    if current:
        pieces.append(current)
    return pieces or [""]
