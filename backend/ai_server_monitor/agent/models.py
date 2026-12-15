"""The model profiles as Pydantic AI models: `main` (Settings → Main model: a server
and one of its models, picked from Settings → LLM servers), `worker` (Settings → Worker model;
falls back to the main model) and `decision` (Settings → Decision model, for the short yes/no and
pick-one calls; falls back to the worker).

Every request goes through our own httpx client whose transport is the tracing transport, so
each call lands in `llm_calls` (bodies, tokens, timing) whatever agent made it.

Retries are the OpenAI SDK's own (`max_retries` of the profile, the SDK's waits between them).
Its retry loop ends when the response headers are in, so `WholeBody` reads the whole answer
before handing the response up: a streamed answer that breaks off is then a failed request the
SDK repeats like any other. Only the chat's own answer is passed on as it arrives (`live`); when
it breaks off, `Reopened` asks for it again, and `AnswerRetry` tells the client to drop the text
it has shown of it. `Reopened` also asks once more, with the server's error, for any streamed
response whose tool call the server could not read.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import (
    AbstractAsyncContextManager,
    AsyncExitStack,
    asynccontextmanager,
    contextmanager,
)
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

import httpx
from openai import AsyncOpenAI
from openai._models import FinalRequestOptions
from pydantic_ai import NativeOutput
from pydantic_ai.exceptions import ModelAPIError, ModelConnectionError
from pydantic_ai.messages import (
    CustomEvent,
    ModelMessage,
    ModelRequest,
    ModelResponse,
    RetryFeedbackPart,
    RetryInfo,
)
from pydantic_ai.models import ModelRequestParameters, StreamedResponse
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIChatModelSettings
from pydantic_ai.profiles import ModelProfile, merge_profile
from pydantic_ai.profiles.cohere import cohere_model_profile
from pydantic_ai.profiles.deepseek import deepseek_model_profile
from pydantic_ai.profiles.google import google_model_profile
from pydantic_ai.profiles.harmony import harmony_model_profile
from pydantic_ai.profiles.meta import meta_model_profile
from pydantic_ai.profiles.mistral import mistral_model_profile
from pydantic_ai.profiles.moonshotai import moonshotai_model_profile
from pydantic_ai.profiles.openai import OpenAIModelProfile
from pydantic_ai.profiles.qwen import qwen_model_profile
from pydantic_ai.profiles.zai import _glm_5_3_schema_profile  # pyright: ignore[reportPrivateUsage]
from pydantic_ai.providers.openai_compatible import OpenAICompatibleProvider
from pydantic_ai.settings import ModelSettings

from ..config import DecisionLLMSettings, LLMSettings, Settings, WorkerLLMSettings
from ..llm.rates import START
from ..tracing.scope import CallGroup, trace_call

log = logging.getLogger(__name__)

Profile = Literal["main", "worker", "decision"]
PROFILE_SECTION = {"main": "Main model", "worker": "Worker model", "decision": "Decision model"}
NO_KEY = "not-needed"
"""The OpenAI SDK insists on a key; local servers ignore it."""


def _in_use(own: WorkerLLMSettings | DecisionLLMSettings) -> bool:
    """The profile's switch is on and it has a model; else the fallback does its work."""
    return own.enabled and bool(own.model.strip())


def _effective(
    settings: Settings, own: WorkerLLMSettings | DecisionLLMSettings, fallback: LLMSettings
) -> LLMSettings:
    """`own` (its model on its server) when its switch is on and a model is set, else
    `fallback`. Without a server of its own it is on `fallback`'s server."""
    if not _in_use(own):
        return fallback
    return settings.resolve(own, own.server or fallback.server, own.model)


def worker_config(settings: Settings) -> LLMSettings:
    """The worker model's effective settings: its own when its switch is on and a model is set
    (on the main model's server when it names none), else the main model's."""
    return _effective(settings, settings.worker, settings.llm_config(settings.llm))


def decision_config(settings: Settings) -> LLMSettings:
    """The decision model's effective settings: its own when its switch is on and a model is set
    (on the worker model's server when it names none), else the worker model's."""
    return _effective(settings, settings.decision, worker_config(settings))


FAMILY_PROFILES: dict[str, Callable[[str], ModelProfile | None]] = {
    "llama": meta_model_profile,
    "gemma": google_model_profile,
    "qwen": qwen_model_profile,
    "qwq": qwen_model_profile,
    "deepseek": deepseek_model_profile,
    "mistral": mistral_model_profile,
    "command": cohere_model_profile,
    "gpt-oss": harmony_model_profile,
    "glm": _glm_5_3_schema_profile,
    "kimi": moonshotai_model_profile,
}
"""The model families Pydantic AI describes, by the prefix of a plain model name (llama3.1:8b,
qwen3:14b, ...). Its own Ollama provider keeps the same table (and Ollama-only overrides on top,
which are not taken); a `vendor/model` name gets its family from `OpenAICompatibleProvider`."""


def family_profile(model: str) -> ModelProfile | None:
    """The family profile of a plain model name (see `FAMILY_PROFILES`); None for a `vendor/model`
    name (the provider's own default covers it) and for a family without one."""
    name = model.lower()
    if "/" in name:
        return None
    profile = None
    for prefix, profile_func in FAMILY_PROFILES.items():
        if name.startswith(prefix):
            profile = profile_func(name)
    return profile


def model_profile(cfg: LLMSettings) -> ModelProfile:
    """Local OpenAI-compatible servers: `max_tokens` (not `max_completion_tokens`), no strict
    tool schemas, the typed `context_size` as the context window (so no guessed one is filled
    in), and the model family's profile of a plain model name. Thinking text is not configured:
    Pydantic AI reads `reasoning`, `reasoning_content` and `<think>` tags by itself.
    `supports_json_schema_output` lets `NativeOutput` through (Pydantic AI refuses it on a
    profile without the flag). It changes nothing else: an agent without `NativeOutput` still
    gets its result through the output tool."""
    local = OpenAIModelProfile(
        openai_chat_supports_max_completion_tokens=False,
        openai_supports_strict_tool_definition=False,
        supports_json_schema_output=True,
        context_window=cfg.context_size,
    )
    return merge_profile(family_profile(cfg.model), local)


class HubModel(OpenAIChatModel):
    """A model of the hub, knowing its profile's Settings "Structured output".

    Each request is one call group of the trace: the SDK's retries of it are logged as
    attempt 2, 3, ... of the same call."""

    structured_output: str = "tool_call"
    token_rate: Callable[[], float] | None = None
    """Its characters per token as measured now (`ModelHub.chars_per_token`; `llm/rates.py`)."""

    async def request(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> ModelResponse:
        with trace_call():
            return await super().request(messages, model_settings, model_request_parameters)

    @asynccontextmanager
    async def request_stream(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
        run_context: Any = None,
    ) -> AsyncIterator[StreamedResponse]:
        opener = super().request_stream

        def open_stream(feedback: str | None) -> AbstractAsyncContextManager[StreamedResponse]:
            sent = messages
            if feedback is not None:
                # pydantic-ai's own feedback on a response it could not use, as it renders it
                # (`messages` came prepared: only the new request is)
                part = RetryFeedbackPart(content=feedback, retry=RetryInfo(cause="model_retry"))
                asked = self.prepare_messages(
                    [ModelRequest(parts=[part])], model_request_parameters
                )
                sent = [*messages, *asked]
            return opener(sent, model_settings, model_request_parameters, run_context)

        # The HTTP request, with its retries, is made when the stream is opened; the group is
        # set only around that, never while the caller holds the stream.
        retries = self.client.max_retries if _live.get() else 0
        reopened = await Reopened.start(open_stream, retries, self._retry_wait)
        try:
            yield reopened
        finally:
            await reopened.release()

    def _retry_wait(self, retry: int) -> float:
        """The OpenAI SDK's own wait before its `retry`-th retry (1, 2, ...) of a request: 0.5 s,
        doubling up to 8 s, less up to a quarter at random."""
        client = self.client
        options = FinalRequestOptions(method="post", url="/chat/completions")
        return client._calculate_retry_timeout(client.max_retries - retry + 1, options)


@dataclass(kw_only=True)
class AnswerRetry(CustomEvent):
    """The model's answer is asked for again: drop the text shown of it so far; the new
    attempt's text follows. `reason`: the live answer `broke_off`, or the server could not read
    the answer's tool call (`bad_tool_call`, see `Reopened`). `attempt` counts the requests made
    for that reason from 1 (the first request); `of` is how many there may be (1 + `max_retries`
    for `broke_off`, 1 + `TOOL_CALL_REPAIRS` for `bad_tool_call`)."""

    attempt: int
    of: int
    reason: Literal["broke_off", "bad_tool_call"] = "broke_off"


TOOL_CALL_REPAIRS = 1
"""How many times a response whose tool call the server could not read is asked for again, with
the server's error added (option (b) agreed with the owner on 2026-12-07)."""
UNREAD_TOOL_CALL = "error parsing tool call"
"""How Ollama starts the error it sends inside the stream, and then ends the stream, when it
cannot parse a tool call the model wrote (e.g. a quote left unescaped in a JSON string)."""


def unread_tool_call(exc: ModelAPIError) -> bool:
    """`exc` is the server's report that it could not read the model's tool call."""
    return exc.in_stream and UNREAD_TOOL_CALL in exc.message


def tool_call_feedback(exc: ModelAPIError) -> str:
    """What the model is told when it is asked again after `unread_tool_call`."""
    return (
        f"The server could not read the tool call of your last response, so no tool was run: "
        f"{exc.message}\nMake the call again with arguments that are valid JSON."
    )


OpenStream = Callable[[str | None], AbstractAsyncContextManager[StreamedResponse]]
"""Opens the model request's stream; with feedback text, the request carries it after the
messages, as pydantic-ai's feedback on a response it could not use."""


class Reopened(StreamedResponse):
    """A model request's stream, asked for again when it fails part-way:

    - The live answer (see `live_answer`, `retries` > 0) breaks off (`ModelConnectionError`
      while reading it): asked for again at most `retries` times, with the SDK's wait before
      each. (Other requests are read whole first, see `WholeBody`, and the SDK repeats them.)
    - The server could not read the response's tool call (`unread_tool_call`): asked for again
      at most `TOOL_CALL_REPAIRS` times, at once, with the server's error as retry feedback
      (`tool_call_feedback`), so the model sees what to fix. The feedback is part of the repeated
      request only, not of the run's messages.

    Each new request is the same call of the trace (attempt 2, 3, ...), and one `AnswerRetry`
    comes before its events. Only this model request is repeated: the tools of a response run
    once it is complete, so none has run for one that failed. The response, usage and state are
    those of the last request."""

    def __init__(
        self,
        first: StreamedResponse,
        stack: AsyncExitStack,
        group: CallGroup,
        open_stream: OpenStream,
        retries: int,
        wait: Callable[[int], float],
    ):
        super().__init__(model_request_parameters=first.model_request_parameters)
        self._inner = first
        self._stack = stack
        self._group = group
        self._open = open_stream
        self._retries = retries
        self._wait = wait
        self._feedback: str | None = None
        """The retry prompt the current request carries (`tool_call_feedback`)."""

    @classmethod
    async def start(
        cls,
        open_stream: OpenStream,
        retries: int,
        wait: Callable[[int], float],
    ) -> Reopened:
        stack = AsyncExitStack()
        try:
            with trace_call() as group:
                first = await stack.enter_async_context(open_stream(None))
        except BaseException:
            await stack.aclose()
            raise
        return cls(first, stack, group, open_stream, retries, wait)

    async def release(self) -> None:
        await self._stack.aclose()

    def __aiter__(self) -> AsyncIterator[Any]:
        # The inner streams add the final-result and part-end events and guard their own
        # cancellation: their events are passed on as they are.
        if self._event_iterator is None:
            self._event_iterator = self._events()
        return self._event_iterator

    async def _events(self) -> AsyncIterator[Any]:
        broke = repaired = 0
        while True:
            try:
                async for event in self._inner:
                    if self._first_chunk_monotonic is None:
                        self._first_chunk_monotonic = time.perf_counter()
                    self.final_result_event = self._inner.final_result_event
                    yield event
            except ModelConnectionError:
                if broke >= self._retries or self._cancelled or self._inner.cancelled:
                    raise
                broke += 1
                self.final_result_event = None
                yield AnswerRetry(attempt=broke + 1, of=self._retries + 1)
                log.info(
                    "the live answer broke off: asking again (retry %d of %d)", broke, self._retries
                )
                await self._reopen(self._wait(broke))
                continue
            except ModelAPIError as exc:
                if (
                    not unread_tool_call(exc)
                    or repaired >= TOOL_CALL_REPAIRS
                    or self._cancelled
                    or self._inner.cancelled
                ):
                    raise
                repaired += 1
                self.final_result_event = None
                self._feedback = tool_call_feedback(exc)
                yield AnswerRetry(
                    attempt=repaired + 1, of=TOOL_CALL_REPAIRS + 1, reason="bad_tool_call"
                )
                log.info("the server could not read the model's tool call: asking again")
                await self._reopen(0.0)
                continue
            self._finished = True
            return

    async def _reopen(self, wait: float) -> None:
        await self._stack.aclose()
        await asyncio.sleep(wait)
        self._stack = AsyncExitStack()
        with trace_call(self._group):
            stream = await self._stack.enter_async_context(self._open(self._feedback))
        if self._request_deadline is not None:
            stream._enforce_request_deadline(self._request_deadline)
        self._inner = stream

    async def _get_event_iterator(self) -> AsyncIterator[Any]:  # pragma: no cover
        raise NotImplementedError("__aiter__ passes the inner stream's events on")
        yield

    def _enforce_request_deadline(self, deadline: Any) -> None:
        super()._enforce_request_deadline(deadline)
        self._inner._enforce_request_deadline(deadline)

    async def cancel(self) -> None:
        self._cancelled = True
        await self._inner.cancel()

    async def close_stream(self) -> None:
        await self._inner.close_stream()

    def get_stream_cancel_errors(self) -> tuple[type[BaseException], ...]:
        return self._inner.get_stream_cancel_errors()

    def get(self) -> ModelResponse:
        return self._inner.get()

    @property
    def usage(self) -> Any:
        return self._inner.usage

    @property
    def model_name(self) -> str:
        return self._inner.model_name

    @property
    def provider_name(self) -> str | None:
        return self._inner.provider_name

    @property
    def provider_url(self) -> str | None:
        return self._inner.provider_url

    @property
    def timestamp(self) -> datetime:
        return self._inner.timestamp


def helper_output(model: Any, output_type: Any) -> Any:
    """The `output_type` of a helper call (domain classification, command marks, tool sorting)
    on `model`: `NativeOutput` (the request carries `response_format` with the JSON schema, so
    the model cannot answer in prose) when the model's "Structured output" is json_schema, else
    `output_type` itself (the `final_result` tool). Models not built by the hub: the tool."""
    if getattr(model, "structured_output", None) == "json_schema":
        return NativeOutput(output_type)
    return output_type


def model_settings(cfg: LLMSettings) -> ModelSettings:
    out: dict[str, Any] = {"max_tokens": cfg.max_output_tokens}
    for name in ("temperature", "top_p"):
        value = getattr(cfg, name)
        if value != "auto":
            out[name] = value
    if cfg.reasoning_effort != "auto":
        # Sent as the API's `reasoning_effort`. (Pydantic AI's generic `thinking` setting sends
        # nothing for OpenAI-compatible profiles: measured.)
        out["openai_reasoning_effort"] = cfg.reasoning_effort
    # Pydantic AI's OpenAI chat model never sends its `top_k` setting, so it goes in the body.
    extra_body = {"top_k": cfg.top_k} if cfg.top_k != "auto" else {}
    extra_body.update(cfg.extra_body)
    if extra_body:
        out["extra_body"] = extra_body
    return OpenAIChatModelSettings(**out)  # type: ignore[typeddict-item]


_live: ContextVar[bool] = ContextVar("asm_live_answer", default=False)


@contextmanager
def live_answer(live: bool = True) -> Iterator[None]:
    """Streamed model requests made inside pass their answer on as it arrives (`live`, the
    chat shows it word by word), or only once it is complete (not `live`, see `WholeBody`)."""
    token = _live.set(live)
    try:
        yield
    finally:
        _live.reset(token)


class WholeBody(httpx.AsyncBaseTransport):
    """Reads the whole response body before returning the response, so an answer whose body
    breaks off fails inside the OpenAI SDK's retry loop and is repeated like a request that got
    no headers. Not under `live_answer()`: there the stream is passed on untouched (the chat's
    answer, shown as it arrives) and `Reopened` asks again when it breaks off. A request without
    streaming is read whole by httpx anyway; this only reads it a step earlier."""

    def __init__(self, inner: httpx.AsyncBaseTransport):
        self._inner = inner

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        response = await self._inner.handle_async_request(request)
        if _live.get():
            return response
        return await _read_whole(response)

    async def aclose(self) -> None:
        await self._inner.aclose()


async def _read_whole(response: httpx.Response) -> httpx.Response:
    """`response` with its whole body read, as a new response whose body can be read again.
    The connection's own stream must be read only once: httpcore reads a finished one again in a
    loop that never awaits, and once the server closes the connection that loop spins forever and
    the whole app stands still (measured on httpcore 1.0.9)."""
    try:
        body = b"".join([chunk async for chunk in response.stream])  # type: ignore[union-attr]
    finally:
        await response.aclose()
    return httpx.Response(
        response.status_code,
        headers=response.headers,
        stream=httpx.ByteStream(body),
        extensions=response.extensions,
    )


class EffortGuard(httpx.AsyncBaseTransport):
    """Leaves out `reasoning_effort` for an endpoint that rejects it: the first HTTP 400 that
    names the field is retried once without it, and every later request of this model profile
    goes without it (until the settings change)."""

    def __init__(self, inner: httpx.AsyncBaseTransport):
        self._inner = inner
        self.rejected = False

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if self.rejected:
            request = await _without_effort(request) or request
        response = await self._inner.handle_async_request(request)
        if self.rejected or response.status_code != 400:
            return response
        # Read through `_read_whole`, not `response.aread()`: `WholeBody` reads the body of the
        # response returned here once more.
        response = await _read_whole(response)
        await response.aread()
        if "reasoning_effort" not in response.text:
            return response
        retry = await _without_effort(request)
        if retry is None:
            return response
        self.rejected = True
        log.warning("%s rejects reasoning_effort: it is no longer sent", request.url.host)
        return await self._inner.handle_async_request(retry)

    async def aclose(self) -> None:
        await self._inner.aclose()


async def _without_effort(request: httpx.Request) -> httpx.Request | None:
    """The same request without `reasoning_effort` in its JSON body; None when it has none."""
    body = await request.aread()
    if b"reasoning_effort" not in body:
        return None
    try:
        data = json.loads(body)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.pop("reasoning_effort", None) is None:
        return None
    headers = httpx.Headers(request.headers)
    headers.pop("content-length", None)
    return httpx.Request(
        request.method,
        request.url,
        headers=headers,
        content=json.dumps(data).encode(),
        extensions=request.extensions,
    )


class ModelHub:
    """Builds and owns the models (and their HTTP clients) of one settings generation."""

    def __init__(
        self,
        settings: Settings,
        *,
        tracing: Any = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self._configs: dict[Profile, LLMSettings] = {
            "main": settings.llm_config(settings.llm),
            "worker": worker_config(settings),
            "decision": decision_config(settings),
        }
        # No decision model in use (switch off or no model): the profile is the worker's (same
        # config, same model)
        self._decision_is_worker = not _in_use(settings.decision)
        self._tracing = tracing
        self._transport = transport
        self._models: dict[Profile, OpenAIChatModel] = {}
        self._clients: list[httpx.AsyncClient] = []
        self._users = 0
        """The work (a chat turn, a summary run...) inside `use` right now."""
        self._retired = False
        """A settings save replaced the hub: its clients close once `_users` is 0."""

    @asynccontextmanager
    async def use(self) -> AsyncIterator[ModelHub]:
        """Hold the hub for one piece of work: inside, `AppContext.models` is this hub (in this
        task and the tasks it starts), and a settings save that replaces it closes its clients
        only after the last holder lets go."""
        self._users += 1
        token = _held.set(self)
        try:
            yield self
        finally:
            self._users -= 1
            try:
                if self._retired and not self._users:
                    await self._close()
            finally:
                _held.reset(token)

    def _slot(self, profile: Profile) -> Profile:
        return "worker" if profile == "decision" and self._decision_is_worker else profile

    def config(self, profile: Profile) -> LLMSettings:
        return self._configs[self._slot(profile)]

    def configured(self, profile: Profile = "main") -> bool:
        """Address and model are set, and so is the context size (not asked of the decision
        model: nothing it does needs a window)."""
        cfg = self.config(profile)
        return cfg.configured and (profile == "decision" or cfg.context_size is not None)

    def name(self, profile: Profile) -> str:
        return self.config(profile).model

    def model(self, profile: Profile) -> OpenAIChatModel:
        slot = self._slot(profile)
        if slot not in self._models:
            self._models[slot] = self._build(self._configs[slot], slot)
        return self._models[slot]

    def settings(self, profile: Profile) -> ModelSettings:
        return model_settings(self.config(profile))

    def chars_per_token(self, profile: Profile, scope: str = "") -> float:
        """Characters per token of the profile's model, measured from the counts its server
        reported (`llm/rates.py`; `scope`: a check's slug for its summary chunks)."""
        rates = getattr(self._tracing, "rates", None)
        return rates.rate(self.name(profile), scope) if rates is not None else START

    def context_window(self, profile: Profile) -> int:
        """The context window the owner typed for the profile's model (Settings → LLM servers).
        Callers check `configured` first: a profile without one is not configured."""
        cfg = self.config(profile)
        if cfg.context_size is None:
            raise ValueError(
                f"{profile} model is not configured: type the context size of {cfg.model} "
                f"in Settings → LLM servers → {cfg.server or PROFILE_SECTION[profile]}"
            )
        windows = getattr(self._tracing, "windows", None)
        return (
            windows.window(cfg.model, cfg.context_size) if windows is not None else cfg.context_size
        )

    def _build(self, cfg: LLMSettings, profile: Profile) -> OpenAIChatModel:
        transport = self._transport
        if self._tracing is not None:
            transport = self._tracing.wrap_transport(transport, server=cfg.server or None)
        transport = WholeBody(EffortGuard(transport or httpx.AsyncHTTPTransport()))
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(cfg.timeout.total_seconds(), connect=10.0),
            transport=transport,
        )
        self._clients.append(client)
        openai_client = AsyncOpenAI(
            base_url=cfg.base_url.rstrip("/"),
            api_key=cfg.api_key.get_secret_value() or NO_KEY,
            http_client=client,
            max_retries=cfg.max_retries,
        )
        provider = OpenAICompatibleProvider(
            f"asm-{profile}", openai_client=openai_client, profile=model_profile(cfg)
        )
        model = HubModel(cfg.model, provider=provider, settings=model_settings(cfg))
        model.structured_output = cfg.structured_output
        model.token_rate = lambda: self.chars_per_token(profile)
        return model

    async def aclose(self) -> None:
        """Close the HTTP clients: now when nothing uses the hub, else when the last `use`
        ends."""
        self._retired = True
        if not self._users:
            await self._close()

    async def _close(self) -> None:
        clients, self._clients = self._clients, []
        self._models.clear()
        for client in clients:
            await client.aclose()


_held: ContextVar[ModelHub | None] = ContextVar("asm_held_hub", default=None)


def held_hub() -> ModelHub | None:
    """The hub the current work holds (`ModelHub.use`), while it still holds it."""
    hub = _held.get()
    return hub if hub is not None and hub._users else None
