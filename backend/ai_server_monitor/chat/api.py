"""HTTP API of the chat: one SSE endpoint to ask, plus session history."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from ..context import AppContext
from ..jobs import authoring
from ..jobs.schemas import PROMPT_MAX, SCRIPT_MAX
from ..outputs.sse import SSE_HEADERS
from . import attachments, audit
from . import explain as explaining
from .cards import Answer
from .composed import Composed
from .engine import MAX_MESSAGE, CardClosed, Effort
from .stats import AnswerStats

router = APIRouter()


def _ctx(request: Request) -> AppContext:
    return request.app.state.ctx


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=MAX_MESSAGE)
    session_id: str | None = None
    """Continue this conversation; omit to start a new one."""
    reasoning_effort: Effort | None = None
    """The thinking level of this answer (sent as reasoning_effort); omit for the main model's
    own setting."""


class RegenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reasoning_effort: Effort | None = None
    """The thinking level of the new answer; omit for the main model's own setting."""


class BranchResult(BaseModel):
    session_id: str
    """The new conversation."""


class ExplainRequest(BaseModel):
    run_id: int
    """The job run to explain."""
    finding: int | None = Field(default=None, ge=0)
    """Explain this finding of the run (its 0-based index) instead of the run as a whole."""


class WriteCheckRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: str = Field(min_length=1, max_length=PROMPT_MAX)
    """What the check should find out, in the owner's words."""
    slug: str | None = None
    """The check whose editor this is (empty: a new check)."""
    name: str | None = Field(default=None, max_length=200)
    """A new check's name, if the form has one."""
    script: str | None = Field(default=None, max_length=SCRIPT_MAX)
    """The script in the editor, to be improved (empty: write one from scratch)."""


class FixRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    run_id: int
    """The run of a check to fix the script from."""


class ChatMessageMeta(BaseModel):
    """What the app keeps with a message beside its text. Only `stats` is described here; its
    other keys (steps, usage, cards, attachments, explain, author...) pass through as stored."""

    model_config = ConfigDict(extra="allow")

    stats: AnswerStats | None = Field(default=None, exclude_if=lambda v: v is None)
    """An answer's numbers (`chat/stats.py`); absent for answers from before they were kept."""


class ChatMessage(BaseModel):
    id: int
    ts: float
    role: str
    content: str | None = None
    tool_calls: list[dict[str, Any]] | None = None
    tool_call_id: str | None = None
    name: str | None = None
    meta: ChatMessageMeta | None = None
    # For the owner's eyes; never given back to the model: what the model thought in the step
    # this message ends (`thinking`), and the text it streamed before a tool call (`narration`).
    thinking: str | None = None
    narration: str | None = None


class ChatCard(BaseModel):
    """A card of questions the model asked the owner (see `POST /api/chat/cards/{id}/answer`)."""

    id: int
    session_id: str
    call_id: str
    status: str
    """open | answered"""
    questions: list[dict[str, Any]]
    """Each {text, kind (single | multi | text), options}."""
    answers: list[Answer] | None = None
    created: float
    answered: float | None = None
    answered_via: str | None = None
    """web | telegram"""
    telegram_error: str | None = None
    """Telegram's error when the card could not be sent there (null: sent, or Telegram is off)."""


class CardAnswer(BaseModel):
    answers: list[Answer]
    """One per question: the options chosen (single: at most one) and/or the free text (a text
    question's answer, or the own answer of a choice question)."""


class ChatSessionSummary(BaseModel):
    id: str
    created: float
    updated: float
    channel: str
    title: str | None = None
    messages: int
    """User and assistant messages (tool traffic not counted)."""


class ChatSessionList(BaseModel):
    items: list[ChatSessionSummary]
    total: int
    limit: int
    offset: int


class ChatSession(BaseModel):
    id: str
    created: float
    updated: float
    channel: str
    title: str | None = None
    messages: list[ChatMessage]
    cards: list[ChatCard] = []
    """The question cards of the conversation, open or answered."""
    resuming: bool | None = None
    """True while the run that waited for an approval or an answer goes on in the background
    (its answer arrives as `chat.message`)."""


class AuditEntry(BaseModel):
    model_config = ConfigDict(extra="allow")
    ts: float
    kind: str
    """What kind of call: shell (host commands), api, mcp, ..."""
    session: str | None = None
    """The chat session that made the call."""


class AuditList(BaseModel):
    items: list[AuditEntry]


def _frame(event: dict[str, Any]) -> str:
    data = json.dumps({k: v for k, v in event.items() if k != "type"}, default=str)
    return f"event: {event['type']}\ndata: {data}\n\n"


@router.post(
    "/api/chat",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "SSE stream"}},
)
async def chat(body: ChatRequest, request: Request) -> StreamingResponse:
    """Ask a question. The reply is a server-sent-event stream:
    `session` {session_id}, `thinking` {text, step} (what the model thinks, in pieces, before it
    answers or calls a tool; kept apart from the answer), `tool_call` {id, name, args, kind}
    (the `token`s before it were said to the owner: they stay as that call's narration),
    `tool_progress` {id, name,
    elapsed_s} (every few seconds while a tool is still running), `tool_result` {id, name, ok,
    ref (the id the result is kept whole under when it was too big for the model's context, the
    model got a preview; else null), size (of the whole result), preview; for `check_test` its
    whole result `text` too}, `token` {text}
    (the answer, in pieces), `retry` {attempt, of}
    (the answer broke off and is asked for again: drop its text shown since the last
    `tool_call`/`tool_result`; attempt 2 of `of` = 1 + `max_retries`), `card` {card} (the model
    asked the owner questions: the open card, see `POST /api/chat/cards/{id}/answer`), then `done`
    {session_id, message_id, steps, usage, stopped} — or `error` {message}.
    For the first answer of a new conversation one more event may follow `done`:
    `title` {session_id, title}, the LLM-written session title (the stream closes right after;
    without it the session keeps the title cut from the first message)."""
    ctx = _ctx(request)
    if not ctx.models.configured("main"):
        raise HTTPException(status_code=409, detail=attachments.NOT_CONFIGURED)
    if body.session_id and not await ctx.chat.store.session_exists(body.session_id):
        raise HTTPException(status_code=404, detail=f"no session {body.session_id}")

    async def frames() -> AsyncIterator[str]:
        async for event in ctx.chat.run(
            body.message, body.session_id, effort=body.reasoning_effort
        ):
            yield _frame(event)

    return StreamingResponse(frames(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.post(
    "/api/chat/upload",
    response_class=StreamingResponse,
    responses={
        200: {"content": {"text/event-stream": {}}, "description": "SSE stream"},
        404: {"description": "No such session"},
        409: {"description": "The LLM is not configured"},
        422: {"description": "A file cannot be taken (the reason names it), or no files"},
    },
)
async def chat_upload(
    request: Request,
    files: Annotated[list[UploadFile] | None, File()] = None,
    message: Annotated[str, Form(max_length=MAX_MESSAGE)] = "",
    session_id: Annotated[str | None, Form()] = None,
    reasoning_effort: Annotated[Effort | None, Form()] = None,
) -> StreamingResponse:
    """`POST /api/chat` with files (multipart/form-data: `message`, `session_id`,
    `reasoning_effort`, `files`). The
    kind of each file is found from its content: an image (PNG, JPEG, WebP, GIF) or UTF-8 text.
    Everything is checked before the stream starts (409 / 404 / 422 with `detail`); then the
    reply is the same SSE stream as `/api/chat`, and the files are kept with the conversation
    (`meta.attachments` of the question, `GET /api/chat/sessions/{id}/attachments/{id}`)."""
    ctx = _ctx(request)
    if not ctx.models.configured("main"):
        raise HTTPException(status_code=409, detail=attachments.NOT_CONFIGURED)
    session_id = session_id or None
    if session_id and not await ctx.chat.store.session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"no session {session_id}")
    try:
        checked = await attachments.check(
            ctx, [(f.filename or "file", await f.read()) for f in files or []]
        )
    except attachments.Refused as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    async def frames() -> AsyncIterator[str]:
        async for event in ctx.chat.run(
            message, session_id, uploads=checked, effort=reasoning_effort
        ):
            yield _frame(event)

    return StreamingResponse(frames(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.get("/api/chat/capabilities")
async def chat_capabilities(request: Request) -> attachments.Capability:
    """What the main model can take: `images` (reads images) and `reason` (where the answer comes
    from: the Reads images setting, or why it is not known)."""
    return attachments.image_capability(_ctx(request))


@router.get(
    "/api/chat/sessions/{session_id}/attachments/{attachment_id}",
    response_class=Response,
    responses={404: {"description": "No such attachment (or its file is gone)"}},
)
async def get_attachment(session_id: str, attachment_id: str, request: Request) -> Response:
    """The stored file: an image with its type, text as `text/plain; charset=utf-8`."""
    ctx = _ctx(request)
    item = await ctx.chat.store.attachment(session_id, attachment_id)
    path = attachments.stored_file(ctx.bootstrap.data_dir, session_id, item) if item else None
    if item is None or path is None or not path.is_file():
        raise HTTPException(status_code=404, detail="no such attachment")
    media = item["mime"] if item["kind"] == "image" else "text/plain; charset=utf-8"
    plain = re.sub(r'[^ -~]|["\\]', "_", item["name"])
    name = quote(item["name"])
    return Response(
        path.read_bytes(),
        media_type=media,
        headers={
            "Content-Disposition": f"inline; filename=\"{plain}\"; filename*=UTF-8''{name}",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post(
    "/api/chat/explain",
    response_class=StreamingResponse,
    responses={
        200: {"content": {"text/event-stream": {}}, "description": "SSE stream"},
        404: {"description": "No such run (old runs are pruned) or no such finding"},
        409: {"description": "The run is still running"},
    },
)
async def explain(body: ExplainRequest, request: Request) -> StreamingResponse:
    """Explain a job run, or one of its findings, in a new conversation. The server composes
    the first message from the stored run (job, run, findings with evidence, the commands of
    its trace and their output) and answers it like `/api/chat`, with the same SSE events (the
    `session` event also carries `explain` {label, source}: the label and the whole message); the
    stored first message carries `meta.explain` {label, run_id, job, finding}. The session is
    named "<job or finding> Explanation <date>" at once and by the model after the answer."""
    ctx = _ctx(request)
    try:
        prepared = await explaining.build(ctx, body.run_id, body.finding)
    except explaining.ExplainNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except explaining.ExplainError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _started(ctx, prepared)


_AUTHOR_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {"content": {"text/event-stream": {}}, "description": "SSE stream"},
    404: {"description": "No such check, or no such run (old runs are pruned)"},
    409: {
        "description": "The main model is not configured, the run is still running, or "
        "the job is a summary"
    },
}


@router.post(
    "/api/chat/write-check",
    response_class=StreamingResponse,
    responses=_AUTHOR_RESPONSES,
)
async def write_check(body: WriteCheckRequest, request: Request) -> StreamingResponse:
    """Write with AI: a new conversation with the main model that writes (or improves) a check
    script and tests it with `check_test`; the owner opens a tested script in the editor. The
    server composes the first message (the request, the script in the editor, the script
    format) and answers it like `/api/chat`; the `session` event also carries `author`
    {label, source, check} and the stored first message `meta.author` {label, kind: write,
    check}."""
    ctx = _ctx(request)
    try:
        prepared = await authoring.write_check(
            ctx, body.request, name=body.name, slug=body.slug, script=body.script
        )
    except authoring.AuthoringNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except authoring.AuthoringError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _started(ctx, prepared)


@router.post(
    "/api/chat/fix-run",
    response_class=StreamingResponse,
    responses=_AUTHOR_RESPONSES,
)
async def fix_run(body: FixRunRequest, request: Request) -> StreamingResponse:
    """Fix with AI: a new conversation with the main model that finds why a check's run failed
    and tests a fixed script with `check_test`, like Write with AI. The first message holds the
    check's script, note and parameters and what the run printed; the stored first message
    carries `meta.author` {label, kind: fix, check, run_id}."""
    ctx = _ctx(request)
    try:
        prepared = await authoring.fix_check_run(ctx, body.run_id)
    except authoring.AuthoringNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except authoring.AuthoringError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _started(ctx, prepared)


def _started(ctx: AppContext, first: Composed) -> StreamingResponse:
    """The SSE stream of a new conversation that starts with a composed message."""
    shown = {"label": first.label, "source": first.prompt}
    if first.key == "author":
        # where a tested script opens: the check, or a new one by the name the owner gave
        shown["check"] = first.meta.get("check")
        shown["name"] = first.meta.get("name")

    async def frames() -> AsyncIterator[str]:
        async for event in ctx.chat.start(first):
            if event["type"] == "session":
                # the short label and the composed message, to show before anything is stored
                event = {**event, first.key: shown}
            yield _frame(event)

    return StreamingResponse(frames(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.get("/api/chat/sessions")
async def list_sessions(
    request: Request,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    channel: Literal["web", "telegram"] | None = None,
) -> ChatSessionList:
    """The conversations, newest first; `channel` keeps only those of that channel (`total`
    counts only those too)."""
    items, total = await _ctx(request).chat.store.list_sessions(limit, offset, channel)
    return ChatSessionList.model_validate(
        {"items": items, "total": total, "limit": limit, "offset": offset}
    )


@router.get("/api/chat/sessions/{session_id}")
async def get_session(session_id: str, request: Request) -> ChatSession:
    session = await _ctx(request).chat.store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"no session {session_id}")
    cards = await _ctx(request).chat.cards.of_session(session_id)
    resuming = _ctx(request).chat.resuming(session_id) or None
    return ChatSession.model_validate({**session, "cards": cards, "resuming": resuming})


@router.post(
    "/api/chat/cards/{card_id}/answer",
    responses={
        404: {"description": "No such card"},
        409: {"description": "The card was answered already (here or in Telegram)"},
        422: {"description": "The answers do not fit the questions"},
    },
)
async def answer_card(card_id: int, body: CardAnswer, request: Request) -> ChatCard:
    """Answer a card the model asked. The run waiting for it goes on (the answer appears in the
    conversation: `chat.message` event); the card closes in Telegram too."""
    try:
        card = await _ctx(request).chat.answer_card(
            card_id, [a.model_dump() for a in body.answers], "web"
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"no card {card_id}") from exc
    except CardClosed as exc:
        raise HTTPException(status_code=409, detail="The card was answered already.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ChatCard.model_validate(card)


class RunRequest(BaseModel):
    command: str = Field(min_length=1, max_length=MAX_MESSAGE)
    """The command exactly as shown in the answer, with its comment lines (the mark)."""


@router.post(
    "/api/chat/sessions/{session_id}/run",
    response_class=StreamingResponse,
    responses={
        200: {"content": {"text/event-stream": {}}, "description": "SSE stream"},
        404: {"description": "No such session"},
    },
)
async def run_command(session_id: str, body: RunRequest, request: Request) -> StreamingResponse:
    """Run a command from an answer; the click is the owner's approval. A command marked
    `# [read-only]` runs in the read-only shell, any other as root through the change shell (a
    `host_command` action decided by `user:run-button`). SSE: first `run` {command, mode
    (read-only | write), action_id, exit_code, duration_s, stopped ('error': could not run,
    `output` says why), output; ref and size when the output was too big for the model's
    context: kept whole as `ref`, `output` is the preview}, then the model's answer to it with
    the events of `/api/chat` (session, tool_call, token, done | error)."""
    ctx = _ctx(request)
    if not await ctx.chat.store.session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"no session {session_id}")
    if not body.command.strip():
        raise HTTPException(status_code=422, detail="the command is empty")

    async def frames() -> AsyncIterator[str]:
        async for event in ctx.chat.run_command(session_id, body.command):
            yield _frame(event)

    return StreamingResponse(frames(), media_type="text/event-stream", headers=SSE_HEADERS)


_TURN_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"description": "No such session"},
    409: {
        "description": "Not now (the reason says why): the conversation is being answered, the "
        "answer waits for an approval or for answers, or it is not an answer (regenerate: not "
        "the last one)"
    },
}


async def _turn_check(ctx: AppContext, session_id: str, answer_id: int, *, last: bool) -> None:
    if not await ctx.chat.store.session_exists(session_id):
        raise HTTPException(status_code=404, detail=f"no session {session_id}")
    refused = await ctx.chat.turn_refusal(session_id, answer_id, last=last)
    if refused is not None:
        raise HTTPException(status_code=409, detail=refused)


@router.post(
    "/api/chat/sessions/{session_id}/messages/{answer_id}/regenerate",
    response_class=StreamingResponse,
    responses={
        200: {"content": {"text/event-stream": {}}, "description": "SSE stream"},
        **_TURN_RESPONSES,
    },
)
async def regenerate(
    session_id: str, answer_id: int, body: RegenerateRequest, request: Request
) -> StreamingResponse:
    """Make the last answer again with the same model: the answer and the tool messages of its
    turn leave the conversation (the call log keeps their calls) and the question is answered
    again, with the events of `/api/chat`."""
    ctx = _ctx(request)
    if not ctx.models.configured("main"):
        raise HTTPException(status_code=409, detail=attachments.NOT_CONFIGURED)
    await _turn_check(ctx, session_id, answer_id, last=True)

    async def frames() -> AsyncIterator[str]:
        async for event in ctx.chat.regenerate(session_id, answer_id, body.reasoning_effort):
            yield _frame(event)

    return StreamingResponse(frames(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.post(
    "/api/chat/sessions/{session_id}/messages/{answer_id}/branch",
    responses=_TURN_RESPONSES,
)
async def branch(session_id: str, answer_id: int, request: Request) -> BranchResult:
    """A new conversation with this one's messages up to this answer (the files of the
    questions copied with them, and the answered question cards)."""
    ctx = _ctx(request)
    await _turn_check(ctx, session_id, answer_id, last=False)
    new_id, refused = await ctx.chat.branch(session_id, answer_id)
    if new_id is None:
        raise HTTPException(status_code=409, detail=refused)
    return BranchResult(session_id=new_id)


@router.delete("/api/chat/sessions/{session_id}", status_code=204)
async def delete_session(session_id: str, request: Request) -> Response:
    if not await _ctx(request).chat.store.delete_session(session_id):
        raise HTTPException(status_code=404, detail=f"no session {session_id}")
    await asyncio.to_thread(
        attachments.remove_session, _ctx(request).bootstrap.data_dir, session_id
    )
    return Response(status_code=204)


@router.get("/api/chat/audit")
async def chat_audit(
    request: Request,
    limit: Annotated[int, Query(ge=1, le=300)] = 50,
    kind: str | None = None,
) -> AuditList:
    """What the chat did on its own (commands run on the host, API and MCP calls), newest
    first. Extra fields per entry depend on the kind (shell: cmd, exit, seconds, bytes)."""
    rows = await audit.recent(_ctx(request).db, limit, kind)
    return AuditList.model_validate({"items": rows})
