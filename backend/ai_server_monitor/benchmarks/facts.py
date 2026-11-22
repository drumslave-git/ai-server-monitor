"""What the backend says about a model of a run, kept with it: the backend and its version, the
quantization and size, the context (the model's largest and the one loaded), and the sampling
values the run really used, each with where it comes from.

A run's setting for temperature, top P and top K is a number or "auto". "auto" leaves the field out
of the request, so the server uses the model's own default (Ollama reads it from the model's
template, `/api/show`) and, for a parameter the model does not list, its built-in one. Ollama's
built-ins are fixed in its source (`api.DefaultOptions`: temperature 0.8, top_k 40, top_p 0.9); any
other server is not asked, so no value is invented for it.

Each parameter is kept as `{"setting", "value", "source", "text"}`; `text` is what the pages show:
"0.2 (set)", "1 (model default)", "0.8 (Ollama default)" or "server default (not reported)".
"""

from __future__ import annotations

from typing import Any

import httpx

from ..config import LLMSettings
from ..llm.modelinfo import ModelInfo, read_backend, read_model_info

KEYS = ("temperature", "top_p", "top_k")
OLLAMA_DEFAULTS: dict[str, float] = {"temperature": 0.8, "top_k": 40, "top_p": 0.9}
"""What Ollama uses when a request and the model leave a parameter out (api/types.go)."""

SOURCE_WORDS = {"set": "set", "model": "model default", "ollama": "Ollama default"}


def _text(value: float | None, source: str) -> str:
    if value is None:
        return "server default (not reported)"
    return f"{value:g} ({SOURCE_WORDS[source]})"


def effective_sampling(
    llm: LLMSettings, info: ModelInfo | None, backend: str | None
) -> dict[str, dict[str, Any]]:
    """The value each of temperature / top_p / top_k applied, from the run's settings, the model's
    own info and the backend."""
    out: dict[str, dict[str, Any]] = {}
    for key in KEYS:
        setting = getattr(llm, key)
        value: float | None
        if setting != "auto":
            value, source = float(setting), "set"
        elif info is not None and key in info.parameters:
            value, source = float(info.parameters[key]), "model"
        elif backend == "ollama":
            value, source = OLLAMA_DEFAULTS[key], "ollama"
        else:
            value, source = None, "server"
        out[key] = {
            "setting": setting,
            "value": value,
            "source": source,
            "text": _text(value, source),
        }
    return out


async def read_facts(
    cfg: LLMSettings, *, transport: httpx.AsyncBaseTransport | None = None
) -> dict[str, Any]:
    """The facts about the model `cfg` points at, before it is loaded. What the backend does not
    say is None."""
    info = await read_model_info(cfg, transport=transport, force=True)
    backend, version = await read_backend(cfg, transport=transport)
    if info is not None and backend is None:
        backend = "ollama"  # only Ollama answers `/api/show`
    return {
        "backend": backend,
        "version": version,
        "quantization": info.quantization if info else None,
        "parameter_size": info.parameter_size if info else None,
        "context_max": info.context_length if info else None,
        "context_loaded": None,
        "sampling": effective_sampling(cfg, info, backend),
        "gpus": [],
    }
