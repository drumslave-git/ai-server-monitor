"""A model's context size and draft tokens on Ollama, applied through a model variant.

Ollama's `/v1` API takes neither `num_ctx` nor `draft_num_predict`; a model created with them as
`parameters` carries them into every request. So when a model profile sets a context size or
draft tokens (Settings → Main / Worker / Decision model) and the endpoint is Ollama, the app creates
the variant `<model>-asm` (`POST /api/create`, the base model's layers are reused) and sends its
requests to that name. Everything users see keeps the base model's name.

`/api/create` is idempotent and cheap, so it is simply sent every time: when the settings are
saved and once at start-up. Nothing asks per request; a model that is not Ollama is never
touched (on llama-server both values are launch parameters).
"""

from __future__ import annotations

import logging
from typing import Literal

import httpx

from ..agent.models import _is_ollama, decision_config, worker_config
from ..config import LLMSettings, Settings
from .modelinfo import ollama_root

log = logging.getLogger(__name__)

SUFFIX = "-asm"
CREATE_TIMEOUT_S = 30.0

Section = Literal["llm", "worker", "decision"]


class VariantError(Exception):
    """The variant could not be created; the message is what to show."""

    def __init__(self, message: str, section: Section = "llm"):
        super().__init__(message)
        self.section: Section = section


def variant_name(model: str) -> str:
    """`gemma4:e4b` -> `gemma4:e4b-asm`."""
    return f"{model}{SUFFIX}"


def wants_variant(cfg: LLMSettings) -> bool:
    """Whether the profile's context size or draft tokens are applied through a variant."""
    return bool(
        cfg.configured and _is_ollama(cfg.base_url) and (cfg.context_size or cfg.draft_tokens)
    )


def served_model(cfg: LLMSettings) -> str:
    """The model name sent to the endpoint: the variant when there is one, else the model."""
    return variant_name(cfg.model) if wants_variant(cfg) else cfg.model


def wanted(settings: Settings) -> list[tuple[Section, LLMSettings]]:
    """The profiles that need a variant, as the agents use them (the worker with the main
    model's endpoint and key where its own are empty, the decision model with the worker's; none
    for a profile that has no model of its own)."""
    out: list[tuple[Section, LLMSettings]] = []
    if wants_variant(settings.llm):
        out.append(("llm", settings.llm))
    if settings.worker.model.strip():
        worker = worker_config(settings)
        if wants_variant(worker):
            out.append(("worker", worker))
    if settings.decision.model.strip():
        decision = decision_config(settings)
        if wants_variant(decision):
            out.append(("decision", decision))
    return out


def _message(response: httpx.Response) -> str:
    try:
        data = response.json()
    except ValueError:
        data = None
    if isinstance(data, dict) and data.get("error"):
        return str(data["error"])
    return response.text.strip()[:300] or f"HTTP {response.status_code}"


async def ensure_variant(
    cfg: LLMSettings, *, transport: httpx.AsyncBaseTransport | None = None
) -> None:
    """Create (or refresh) the variant of `cfg.model` with the profile's values. Raises
    `VariantError` with the server's message when Ollama refuses or cannot be reached."""
    variant = variant_name(cfg.model)
    parameters: dict[str, int] = {}
    if cfg.context_size:
        parameters["num_ctx"] = cfg.context_size
    if cfg.draft_tokens:
        parameters["draft_num_predict"] = cfg.draft_tokens
    headers = {}
    api_key = cfg.api_key.get_secret_value()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    body = {"model": variant, "from": cfg.model, "parameters": parameters, "stream": False}
    try:
        async with httpx.AsyncClient(
            timeout=CREATE_TIMEOUT_S, transport=transport, headers=headers
        ) as http:
            response = await http.post(ollama_root(cfg.base_url) + "/api/create", json=body)
    except httpx.HTTPError as exc:
        raise VariantError(
            f"Could not create {variant} on {cfg.base_url}: {exc or type(exc).__name__}"
        ) from exc
    if response.status_code >= 400:
        raise VariantError(f"Ollama could not create {variant}: {_message(response)}")
    try:
        status = response.json().get("status")
    except (ValueError, AttributeError):
        status = None
    if status != "success":
        raise VariantError(f"Ollama could not create {variant}: {_message(response)}")
    log.info("model variant %s is ready (%s)", variant, parameters)


async def ensure_wanted(
    settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None, strict: bool
) -> None:
    """Create the variants the settings need. strict (a save): the first failure is raised as
    a `VariantError` naming the section. Not strict (start-up): each failure is a warning."""
    for section, cfg in wanted(settings):
        try:
            await ensure_variant(cfg, transport=transport)
        except VariantError as exc:
            if strict:
                exc.section = section
                raise
            log.warning("%s model: %s", section, exc)
