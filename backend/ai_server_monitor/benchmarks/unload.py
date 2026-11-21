"""Listing a backend's models and unloading one, so each model of a benchmark is measured alone
on a free GPU.

Two backends know how to unload:

- Ollama: `POST /api/generate {"model", "keep_alive": 0}`, then `GET /api/ps` until the model
  is no longer listed. The model's variant (`<model>-asm`, see llm/variant.py) is unloaded too
  when `/api/ps` lists it, and waited for;
- llama-server in router mode: `POST /models/unload {"model"}`, then `GET /models` until the
  model's `status.value` is no longer loaded or loading.

Any other OpenAI-compatible endpoint (hosted APIs, a llama-server with one fixed model) has no
unload call; there is nothing to wait for and `unload` says so.

Waiting has no time limit: it ends when the backend reports the model gone, or when the run is
stopped (the task is cancelled).
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx

from ..agent.models import NO_KEY, _is_ollama
from ..llm.modelinfo import ollama_root, same_model
from ..llm.variant import variant_name

POLL_S = 1.0
_LOADED = {"loaded", "loading"}


@dataclass(frozen=True)
class Unloaded:
    kind: str
    """ollama | llama-server | none"""
    note: str


def _headers(api_key: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {api_key or NO_KEY}"}


async def list_models(client: httpx.AsyncClient, base_url: str, api_key: str = "") -> list[str]:
    """The model ids of an OpenAI-compatible endpoint (`GET {base_url}/models`)."""
    response = await client.get(base_url.rstrip("/") + "/models", headers=_headers(api_key))
    response.raise_for_status()
    data = response.json().get("data")
    return sorted({str(m["id"]) for m in data or [] if isinstance(m, dict) and m.get("id")})


async def _ollama_loaded(
    client: httpx.AsyncClient, root: str, models: tuple[str, ...], key: str
) -> set[str]:
    """Which of `models` `/api/ps` lists."""
    response = await client.get(f"{root}/api/ps", headers=_headers(key))
    response.raise_for_status()
    listed = [m for m in response.json().get("models") or [] if isinstance(m, dict)]
    return {
        model
        for model in models
        if any(
            same_model(m.get("name"), model) or same_model(m.get("model"), model) for m in listed
        )
    }


async def _ollama_evict(client: httpx.AsyncClient, root: str, model: str, key: str) -> None:
    response = await client.post(
        f"{root}/api/generate", json={"model": model, "keep_alive": 0}, headers=_headers(key)
    )
    response.raise_for_status()


async def _router_status(client: httpx.AsyncClient, root: str, model: str, key: str) -> str | None:
    """The model's status in a llama-server router (`loaded`, `unloaded`, ...); None when the
    endpoint is no router (no `status` on its entries) or does not list the model."""
    try:
        response = await client.get(f"{root}/models", headers=_headers(key))
        response.raise_for_status()
        data = response.json().get("data") or []
    except (httpx.HTTPError, ValueError, AttributeError):
        return None
    for entry in data:
        if isinstance(entry, dict) and entry.get("id") == model:
            status = entry.get("status")
            if isinstance(status, dict) and status.get("value"):
                return str(status["value"])
    return None


async def unload(
    client: httpx.AsyncClient,
    base_url: str,
    model: str,
    api_key: str = "",
    *,
    waiting: Callable[[str], Awaitable[None]] | None = None,
    poll_s: float = POLL_S,
) -> Unloaded:
    """Unload `model` and return once the backend no longer holds it. `waiting(text)` is told
    what is being waited for, once per poll."""
    root = ollama_root(base_url)
    if _is_ollama(base_url):
        variant = variant_name(model)
        await _ollama_evict(client, root, model, api_key)
        variant_sent = False
        while loaded := await _ollama_loaded(client, root, (model, variant), api_key):
            if variant in loaded and not variant_sent:
                await _ollama_evict(client, root, variant, api_key)
                variant_sent = True
            if waiting:
                await waiting(f"waiting for Ollama to unload {model}")
            await asyncio.sleep(poll_s)
        return Unloaded("ollama", f"{model} unloaded (Ollama /api/ps no longer lists it)")
    status = await _router_status(client, root, model, api_key)
    if status is None:
        return Unloaded("none", "this endpoint has no unload call; nothing to wait for")
    if status in _LOADED:
        response = await client.post(
            f"{root}/models/unload", json={"model": model}, headers=_headers(api_key)
        )
        response.raise_for_status()
    while status in _LOADED:
        if waiting:
            await waiting(f"waiting for llama-server to unload {model}")
        await asyncio.sleep(poll_s)
        status = await _router_status(client, root, model, api_key)
    return Unloaded("llama-server", f"{model} unloaded (llama-server status: {status or 'gone'})")
