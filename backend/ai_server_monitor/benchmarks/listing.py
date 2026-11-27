"""Listing the models of an OpenAI-compatible endpoint (`GET {base_url}/models`), for the
benchmark's pickers. The app does not unload models between runs: the server's own memory
settings decide what stays loaded."""

from __future__ import annotations

import httpx

from ..agent.models import NO_KEY


def _headers(api_key: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {api_key or NO_KEY}"}


async def list_models(client: httpx.AsyncClient, base_url: str, api_key: str = "") -> list[str]:
    """The model ids of an OpenAI-compatible endpoint (`GET {base_url}/models`)."""
    response = await client.get(base_url.rstrip("/") + "/models", headers=_headers(api_key))
    response.raise_for_status()
    data = response.json().get("data")
    return sorted({str(m["id"]) for m in data or [] if isinstance(m, dict) and m.get("id")})
