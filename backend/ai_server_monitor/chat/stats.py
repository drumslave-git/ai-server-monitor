"""The numbers shown under a chat answer and in the Chat page's side panel, made from the calls
of the answer's run (`tracing.scope.call_stats`). Only the run's own calls of purpose "chat"
count: a delegated task or a compaction summary is another model's work.

- reply tokens and thinking tokens: summed over the run's calls;
- tok/s: those reply tokens over the time they took to come (first token to the end), over the
  calls that finished and had a first token;
- time to first token: the first call's;
- prompt and cached tokens: the last call's, which is the context the answer was made in, and
  that call's reply tokens, which it added to that context;
- the split of that prompt into system prompt / tools / history is an estimate: the server
  reports one number, so it is shared out by each part's characters."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class PromptSplit(BaseModel):
    """The last call's prompt tokens shared out by characters (an estimate)."""

    system: int
    tools: int
    history: int


class AnswerStats(BaseModel):
    """The numbers of an answer: the stored answer's `meta.stats` and the `done` event's
    `stats`."""

    calls: int
    """The run's calls of purpose "chat": its steps."""
    tools: int
    server: str | None
    model: str | None
    context_size: int | None
    reply_tokens: int
    reasoning_tokens: int | None
    tokens_per_s: float | None
    ttft_ms: int | None
    total_ms: int
    prompt_tokens: int | None
    last_reply_tokens: int | None
    """The last call's reply tokens: what it added to the context its prompt filled."""
    cached_tokens: int | None
    split: PromptSplit | None
    finish_reason: str | None
    status: str | None
    estimated: bool
    """The server sent no usage for a call: its tokens were counted by the app."""


def answer_stats(
    calls: list[dict[str, Any]],
    *,
    server: str | None,
    context_size: int | None,
    tools: int,
) -> AnswerStats | None:
    own = [c for c in calls if c.get("purpose") == "chat"]
    if not own:
        return None
    first, last = own[0], own[-1]
    reply = sum(c.get("completion_tokens") or 0 for c in own)
    reasoning = [c["reasoning_tokens"] for c in own if c.get("reasoning_tokens") is not None]
    gen_tokens = gen_ms = 0
    for c in own:
        took = (c.get("total_ms") or 0) - (c.get("ttft_ms") or 0)
        # (a call whose tokens the app counted has no speed: as in the hourly totals)
        if (
            c.get("status") == "ok"
            and not c.get("usage_estimated")
            and c.get("ttft_ms") is not None
            and took > 0
        ):
            gen_tokens += c.get("completion_tokens") or 0
            gen_ms += took
    prompt = last.get("prompt_tokens")
    values: dict[str, Any] = {
        "calls": len(own),
        "tools": tools,
        "server": last.get("server") or server,
        "model": last.get("model"),
        "context_size": context_size,
        "reply_tokens": reply,
        "reasoning_tokens": sum(reasoning) if reasoning else None,
        "tokens_per_s": round(gen_tokens / (gen_ms / 1000), 1) if gen_tokens and gen_ms else None,
        "ttft_ms": first.get("ttft_ms"),
        "total_ms": sum(c.get("total_ms") or 0 for c in own),
        "prompt_tokens": prompt,
        # what the last call added to that context: the reply segment of the side panel's bar
        "last_reply_tokens": last.get("completion_tokens"),
        "cached_tokens": last.get("cached_tokens"),
        "split": _split(last, prompt),
        "finish_reason": last.get("finish_reason"),
        "status": last.get("status"),
        "estimated": any(c.get("usage_estimated") for c in own),
    }
    return AnswerStats.model_validate(values)


def _split(call: dict[str, Any], prompt: int | None) -> dict[str, int] | None:
    """The prompt's tokens shared out by characters: system prompt, tool definitions, history."""
    parts = {
        "system": call.get("system_chars") or 0,
        "tools": call.get("tools_chars") or 0,
        "history": call.get("history_chars") or 0,
    }
    chars = sum(parts.values())
    if not prompt or not chars:
        return None
    out = {k: round(prompt * v / chars) for k, v in parts.items()}
    out["history"] = max(0, prompt - out["system"] - out["tools"])  # rounding lands here
    return out
