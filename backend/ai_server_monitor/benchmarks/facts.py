"""What a run keeps about its model: the sampling values the run really used, each with where it
comes from, and the GPUs (added by the hardware sampler).

A run's setting for temperature, top P and top K is a number or "auto". A number is sent (top K in
the request body), so it is "set". "auto" leaves the field out of the request, so the server uses
the model's own default, which the app does not ask for (it talks to the server only through
`/v1`): no value is invented for it.

Each parameter is kept as `{"setting", "value", "source", "text"}`; `text` is what the pages show:
"0.2 (set)" or "server default (not reported)". Runs from before 0.16.0 also have "model default"
and "Ollama default" values, and the backend, its version, the quantization, the size and the
context of the model.
"""

from __future__ import annotations

from typing import Any

from ..config import LLMSettings

KEYS = ("temperature", "top_p", "top_k")


def effective_sampling(llm: LLMSettings) -> dict[str, dict[str, Any]]:
    """What each of temperature / top_p / top_k applied: the run's number, else the server's own."""
    out: dict[str, dict[str, Any]] = {}
    for key in KEYS:
        setting = getattr(llm, key)
        value: float | None
        if setting != "auto":
            value, source, text = float(setting), "set", f"{float(setting):g} (set)"
        else:
            value, source, text = None, "server", "server default (not reported)"
        out[key] = {"setting": setting, "value": value, "source": source, "text": text}
    return out


def sampling_facts(llm: LLMSettings) -> dict[str, Any]:
    """The facts of a run's model: its sampling and (to be filled) the GPUs."""
    return {"sampling": effective_sampling(llm), "gpus": []}
