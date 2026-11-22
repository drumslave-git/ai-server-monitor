"""What the selected model says about itself, read from Ollama's `/api/show`: its own sampling
defaults (the `parameters` of its template), its capabilities and its context length.

Only Ollama answers this; any other endpoint (OpenAI, llama.cpp, vLLM, OpenRouter...) gives
None, quietly. The answer is cached per (base URL, model), so a changed model is read again and
the same one is not asked about on every page view.

`read_loaded` asks what the backend has loaded right now (Ollama `/api/ps`, llama-server
`/props`): the context actually in use. It is never cached."""

from __future__ import annotations

import logging
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Literal

import httpx

from ..agent.models import _is_ollama
from ..config import LLMSettings

log = logging.getLogger(__name__)

CACHE_SECONDS = 600
MISS_SECONDS = 60
"""A model that could not be read (not Ollama, unreachable) is not asked again for this long."""
SHOW_TIMEOUT_S = 8.0


@dataclass
class ModelInfo:
    parameters: dict[str, float] = field(default_factory=dict)
    """The model's own sampling defaults, e.g. {"temperature": 1, "top_k": 64, "top_p": 0.95}."""
    capabilities: list[str] = field(default_factory=list)
    context_length: int | None = None
    quantization: str | None = None
    """How the weights are stored, e.g. "Q4_K_M" (Ollama's `details.quantization_level`)."""
    parameter_size: str | None = None
    """e.g. "8.0B" (Ollama's `details.parameter_size`)."""

    @property
    def thinks(self) -> bool:
        return "thinking" in self.capabilities

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


_cache: dict[tuple[str, str], tuple[float, ModelInfo | None]] = {}


def ollama_root(base_url: str) -> str:
    """`http://host:11434/v1` -> `http://host:11434`."""
    root = base_url.strip().rstrip("/")
    return root[: -len("/v1")] if root.endswith("/v1") else root


def parse_show(data: Any) -> ModelInfo | None:
    """A `/api/show` reply as a ModelInfo; None when it is not one."""
    if not isinstance(data, dict) or not (
        "parameters" in data or "capabilities" in data or "model_info" in data
    ):
        return None
    params: dict[str, float] = {}
    for line in str(data.get("parameters") or "").splitlines():
        parts = line.split(None, 1)
        if len(parts) != 2 or parts[0] == "stop":
            continue
        try:
            params[parts[0]] = float(parts[1])
        except ValueError:
            continue
    caps = data.get("capabilities")
    context = None
    info = data.get("model_info")
    if isinstance(info, dict):
        for key, value in info.items():
            if key.endswith(".context_length") and isinstance(value, int):
                context = value
                break
    details = data.get("details")
    details = details if isinstance(details, dict) else {}
    quantization, size = details.get("quantization_level"), details.get("parameter_size")
    return ModelInfo(
        parameters={k: int(v) if v == int(v) else v for k, v in params.items()},
        capabilities=[c for c in caps if isinstance(c, str)] if isinstance(caps, list) else [],
        context_length=context,
        quantization=quantization if isinstance(quantization, str) and quantization else None,
        parameter_size=size if isinstance(size, str) and size else None,
    )


async def read_model_info(
    cfg: LLMSettings, *, transport: httpx.AsyncBaseTransport | None = None, force: bool = False
) -> ModelInfo | None:
    """The model's info, or None when the endpoint is not Ollama or cannot be reached."""
    if not cfg.configured:
        return None
    key = (cfg.base_url.strip().rstrip("/"), cfg.model.strip())
    hit = _cache.get(key)
    if hit and not force and time.monotonic() < hit[0]:
        return hit[1]
    info: ModelInfo | None = None
    headers = {}
    api_key = cfg.api_key.get_secret_value()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(
            timeout=SHOW_TIMEOUT_S, transport=transport, headers=headers
        ) as http:
            response = await http.post(
                ollama_root(cfg.base_url) + "/api/show", json={"model": cfg.model.strip()}
            )
        if response.status_code < 400:
            info = parse_show(response.json())
    except (httpx.HTTPError, ValueError) as exc:
        log.debug("no model info for %s: %s", key, exc)
    _cache[key] = (time.monotonic() + (CACHE_SECONDS if info else MISS_SECONDS), info)
    return info


def clear_cache() -> None:
    _cache.clear()


def same_model(name: Any, model: str) -> bool:
    """Whether an Ollama name is `model` (a name without a tag is `<name>:latest`)."""
    name = str(name or "")
    return name == model or name == f"{model}:latest" or f"{name}:latest" == model


def _loaded_ollama(data: Any, model: str) -> tuple[bool, int | None] | None:
    """(listed, context) of `model` in an `/api/ps` reply; None when it is not one."""
    if not isinstance(data, dict) or not isinstance(data.get("models"), list):
        return None
    for entry in data["models"]:
        if isinstance(entry, dict) and (
            same_model(entry.get("name"), model) or same_model(entry.get("model"), model)
        ):
            context = entry.get("context_length")
            return True, context if isinstance(context, int) and context > 0 else None
    return False, None


def _props_context(data: Any) -> int | None:
    """`default_generation_settings.n_ctx` of a llama-server `/props` reply."""
    settings = data.get("default_generation_settings") if isinstance(data, dict) else None
    n_ctx = settings.get("n_ctx") if isinstance(settings, dict) else None
    return n_ctx if isinstance(n_ctx, int) and not isinstance(n_ctx, bool) and n_ctx > 0 else None


async def read_loaded(
    cfg: LLMSettings, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[Literal["ollama", "llama-server"] | None, int | None]:
    """(backend, context) the endpoint has loaded for the profile's served model right now.

    Ollama: the `/api/ps` entry of the served model (`<model>-asm` when a variant is in use);
    its `context_length`, None while the model is not loaded. llama-server: `/props`
    `default_generation_settings.n_ctx` (`?model=` for a router, ignored by a single server).
    Anything else, or an endpoint that does not answer, gives (None, None), quietly."""
    from .variant import served_model

    if not cfg.configured:
        return None, None
    served = served_model(cfg).strip()
    root = ollama_root(cfg.base_url)
    headers = {}
    api_key = cfg.api_key.get_secret_value()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(
            timeout=SHOW_TIMEOUT_S, transport=transport, headers=headers
        ) as http:
            if _is_ollama(cfg.base_url):
                response = await http.get(f"{root}/api/ps")
                found = (
                    _loaded_ollama(response.json(), served) if response.status_code < 400 else None
                )
                return ("ollama", found[1] if found else None) if found else (None, None)
            response = await http.get(f"{root}/props", params={"model": served})
            n_ctx = _props_context(response.json()) if response.status_code < 400 else None
            return ("llama-server", n_ctx) if n_ctx else (None, None)
    except (httpx.HTTPError, ValueError) as exc:
        log.debug("nothing loaded read for %s: %s", served, exc)
        return None, None


async def read_backend(
    cfg: LLMSettings, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[Literal["ollama", "llama-server"] | None, str | None]:
    """(backend, version) of the endpoint, whether or not the model is loaded: Ollama (by its
    address, as everywhere in the app) answers `/api/version`; any other endpoint is asked for
    llama-server's `/props` and is a llama-server when that answers with its generation
    settings (`build_info` is its version). Anything else, or an endpoint that does not answer,
    gives (None, None), quietly; a version that cannot be read is None."""
    if not cfg.configured:
        return None, None
    root = ollama_root(cfg.base_url)
    headers = {}
    api_key = cfg.api_key.get_secret_value()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(
            timeout=SHOW_TIMEOUT_S, transport=transport, headers=headers
        ) as http:
            if _is_ollama(cfg.base_url):
                response = await http.get(f"{root}/api/version")
                data = response.json() if response.status_code < 400 else None
                version = data.get("version") if isinstance(data, dict) else None
                return "ollama", version if isinstance(version, str) and version else None
            response = await http.get(f"{root}/props")
            data = response.json() if response.status_code < 400 else None
            if not isinstance(data, dict) or "default_generation_settings" not in data:
                return None, None
            build = data.get("build_info")
            return "llama-server", build if isinstance(build, str) and build else None
    except (httpx.HTTPError, ValueError) as exc:
        log.debug("no backend read for %s: %s", cfg.base_url, exc)
        return None, None
