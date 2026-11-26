"""Images in recorded requests: only their hash is kept.

A chat message with an image goes to the model as a `data:` URL in an `image_url` part. The log
must never hold the bytes (they would fill the database and be shown in the Logs page), so each
such URL is replaced by `sha256:<hex of the decoded bytes>`, which the Logs page matches with the
chat's stored attachments (`tracing/api.get_llm_call`)."""

from __future__ import annotations

import base64
import binascii
import hashlib
from typing import Any

PREFIX = "sha256:"


def _digest(url: str) -> str | None:
    """The hash of the bytes in a base64 `data:` URL; None for any other URL."""
    if not url.startswith("data:"):
        return None
    head, sep, body = url.partition(",")
    if not sep or not head.endswith(";base64"):
        return None
    try:
        return hashlib.sha256(base64.b64decode(body, validate=False)).hexdigest()
    except (binascii.Error, ValueError):
        return None


def redact_images(messages: list[Any]) -> list[Any]:
    """`messages` with every image `data:` URL replaced by `sha256:<hex>` (a copy where it
    changes; the argument is not modified)."""
    out = []
    for message in messages:
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list):
            parts = []
            for part in content:
                image = part.get("image_url") if isinstance(part, dict) else None
                url = image.get("url") if isinstance(image, dict) else None
                digest = _digest(url) if isinstance(url, str) else None
                if digest is not None:
                    part = {**part, "image_url": {**image, "url": PREFIX + digest}}
                parts.append(part)
            message = {**message, "content": parts}
        out.append(message)
    return out


def hashes_in(messages: list[Any]) -> set[str]:
    """The hashes `redact_images` left in `messages`."""
    found: set[str] = set()
    for message in messages:
        content = message.get("content") if isinstance(message, dict) else None
        for part in content if isinstance(content, list) else []:
            image = part.get("image_url") if isinstance(part, dict) else None
            url = image.get("url") if isinstance(image, dict) else None
            if isinstance(url, str) and url.startswith(PREFIX):
                found.add(url[len(PREFIX) :])
    return found
