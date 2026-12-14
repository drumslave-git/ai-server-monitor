"""Files attached to a chat message (web upload and Telegram): checked, stored, shown to the model.

Kinds, by content (never by the client's content type): an image (PNG, JPEG, WebP or GIF, found
by Pillow) or text (strict UTF-8, a BOM allowed; SVG is text). Nothing else is taken.

Stored as `<data dir>/attachments/<session id>/<attachment id>/<file name>`, readable by the
shell's sandbox user. The message keeps the owner's own text as `content` and the files in
`meta.attachments`; what the model reads is built from both whenever a turn (or a later turn's
history) is built:
- text that fits the share one tool result may take of the window: the whole text, in a fence
  (delivery `inline`);
- longer text: its path as the shell sees it (delivery `path`; see `agent/hostpath.py`);
- an image: a text line and the image itself (delivery `image`), main model only.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import mimetypes
import os
import re
import shutil
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from PIL import Image
from pydantic import BaseModel
from pydantic_ai.messages import BinaryContent, UserContent

from ..agent.hostpath import shell_path
from ..agent.tools import app_shell
from ..llm.window import result_chars

if TYPE_CHECKING:
    from ..context import AppContext

DIR = "attachments"
IMAGE_FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp", "GIF": "image/gif"}
NOT_CONFIGURED = (
    "The LLM is not configured (Settings → Main model: pick a server and a model; "
    "Settings → LLM servers: type the model's context size)."
)


class Refused(Exception):
    """The attachments cannot be taken; the message says why (shown to the owner)."""


class Capability(BaseModel):
    images: bool
    """Whether the main model reads images."""
    reason: str
    """Where the answer comes from."""


@dataclass
class Upload:
    """One checked file."""

    name: str
    data: bytes
    kind: str
    """text | image"""
    mime: str
    lines: int | None
    text: str | None
    """The decoded text of a text file (without a BOM)."""
    sha256: str
    delivery: str
    """inline | path | image"""


@dataclass
class Checked:
    files: list[Upload]
    visible: str | None = None
    """The attachments directory as the shell sees it (set when a file is delivered by path)."""


def base_name(name: str) -> str:
    """The last component of an uploaded name (split on `/` and `\\`); `file` when empty."""
    last = re.split(r"[\\/]", name)[-1].strip()
    return last if last not in ("", ".", "..") else "file"


def count_lines(text: str) -> int:
    return text.count("\n") + (1 if text and not text.endswith("\n") else 0)


def sniff_image(data: bytes) -> str | None:
    """The mime type of a PNG, JPEG, WebP or GIF; None for anything else."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            return IMAGE_FORMATS.get(image.format or "")
    except (OSError, ValueError, Image.DecompressionBombError):
        return None


def classify(name: str, data: bytes) -> Upload:
    name = base_name(name)
    digest = hashlib.sha256(data).hexdigest()
    if (mime := sniff_image(data)) is not None:
        return Upload(name, data, "image", mime, None, None, digest, "image")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise Refused(
            f"{name}: not taken. It is neither text (UTF-8) nor an image (PNG, JPEG, WebP, GIF)."
        ) from None
    mime = mimetypes.guess_type(name)[0] or "text/plain"
    return Upload(name, data, "text", mime, count_lines(text), text, digest, "inline")


# ---------------------------------------------------------------------- the checks


def image_capability(app: AppContext) -> Capability:
    """Whether the main model reads images: the owner's setting (Reads images of the model in
    Settings → LLM servers). The app does not ask the server."""
    cfg = app.models.config("main")
    if not app.models.configured("main"):
        return Capability(images=False, reason=NOT_CONFIGURED)
    where = f"{cfg.model} of {cfg.server} in Settings → LLM servers"
    if cfg.reads_images:
        return Capability(images=True, reason=f"Reads images is ticked for {where}.")
    return Capability(
        images=False,
        reason=f"Tick Reads images for {where} if the model reads images.",
    )


def attachments_root(app: AppContext) -> Path:
    return app.bootstrap.data_dir / DIR


def _ensure_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    path.chmod(0o755)


async def check(app: AppContext, files: Sequence[tuple[str, bytes]]) -> Checked:
    """Classify the files and decide how the model gets each; raises `Refused` with the reason."""
    if not files:
        raise Refused("No files were attached.")
    if not app.models.configured("main"):
        raise Refused(NOT_CONFIGURED)
    uploads = [classify(name, data) for name, data in files]
    if any(u.kind == "image" for u in uploads):
        capability = image_capability(app)
        if not capability.images:
            raise Refused(f"The main model cannot read images. {capability.reason}")
    limit = result_chars(app.models.context_window("main"), app.models.chars_per_token("main"))
    long = [u for u in uploads if u.text is not None and len(u.text) > limit]
    visible: str | None = None
    if long:
        root = attachments_root(app)
        await asyncio.to_thread(_ensure_dir, root)
        visible = shell_path(app_shell(app), root)
        if visible is None:
            names = ", ".join(u.name for u in long)
            raise Refused(
                f"{names}: too long to put into the message ({limit:,} characters at most), and "
                "the model's shell cannot see the stored files, so it could not read them "
                "either. The data folder must be a bind mount of the host (see the README)."
            )
        for upload in long:
            upload.delivery = "path"
    return Checked(uploads, visible)


# ---------------------------------------------------------------------- storage


def _write(root: Path, session_id: str, upload: Upload, attachment_id: str) -> None:
    directory = root / session_id / attachment_id
    for part in (root, root / session_id, directory):
        _ensure_dir(part)
    target = directory / upload.name
    target.write_bytes(upload.data)
    target.chmod(0o644)


async def save(app: AppContext, session_id: str, checked: Checked) -> list[dict[str, Any]]:
    """Store the files; returns the `meta.attachments` entries."""
    root = attachments_root(app)
    metas = []
    for upload in checked.files:
        attachment_id = uuid.uuid4().hex[:12]
        await asyncio.to_thread(_write, root, session_id, upload, attachment_id)
        path = None
        if upload.delivery == "path" and checked.visible is not None:
            path = f"{checked.visible.rstrip('/')}/{session_id}/{attachment_id}/{upload.name}"
        metas.append(
            {
                "id": attachment_id,
                "name": upload.name,
                "size": len(upload.data),
                "kind": upload.kind,
                "mime": upload.mime,
                "lines": upload.lines,
                "sha256": upload.sha256,
                "delivery": upload.delivery,
                "path": path,
            }
        )
    return metas


def stored_file(data_dir: Path, session_id: str, attachment: dict[str, Any]) -> Path:
    return data_dir / DIR / session_id / str(attachment["id"]) / str(attachment["name"])


def remove_session(data_dir: Path, session_id: str) -> None:
    shutil.rmtree(data_dir / DIR / session_id, ignore_errors=True)


def moved(meta: dict[str, Any], source: str, target: str) -> dict[str, Any]:
    """A question's meta with its attachments in session `target` instead of `source` (the path
    a long file is read from names the session)."""
    items = []
    for item in meta.get("attachments") or []:
        path = item.get("path")
        tail = f"/{source}/{item['id']}/{item['name']}"
        if path and path.endswith(tail):
            path = f"{path[: -len(tail)]}/{target}/{item['id']}/{item['name']}"
        items.append({**item, "path": path})
    return {**meta, "attachments": items}


def copy_files(data_dir: Path, source: str, target: str, metas: Sequence[dict[str, Any]]) -> None:
    """Copy the stored files of these attachments from one session to another (a branch)."""
    for item in metas:
        old = data_dir / DIR / source / str(item["id"])
        if old.is_dir():
            _ensure_dir(data_dir / DIR / target)  # (copied files keep their modes)
            shutil.copytree(old, data_dir / DIR / target / str(item["id"]), dirs_exist_ok=True)
            (data_dir / DIR / target / str(item["id"])).chmod(0o755)


def remove_orphans(data_dir: Path, live: set[str]) -> int:
    """Delete the directories of sessions that no longer exist; returns how many."""
    root = data_dir / DIR
    if not root.is_dir():
        return 0
    gone = [d for d in root.iterdir() if d.name not in live]
    for directory in gone:
        shutil.rmtree(directory, ignore_errors=True) if directory.is_dir() else os.remove(directory)
    return len(gone)


def title_of(metas: Sequence[dict[str, Any]]) -> str:
    return ", ".join(str(m["name"]) for m in metas)


# ---------------------------------------------------------------------- what the model reads


def fence_for(text: str) -> str:
    """A code fence longer than any run of backticks in `text`."""
    longest = max((len(run) for run in re.findall("`+", text)), default=0)
    return "`" * max(3, longest + 1)


def _read(path: Path) -> bytes | None:
    try:
        return path.read_bytes()
    except OSError:
        return None


@dataclass
class _Parts:
    items: list[UserContent] = field(default_factory=list)
    texts: list[str] = field(default_factory=list)

    def text(self, value: str) -> None:
        self.texts.append(value)

    def binary(self, value: BinaryContent) -> None:
        self.flush()
        self.items.append(value)

    def flush(self) -> None:
        if self.texts:
            self.items.append("\n\n".join(self.texts))
            self.texts = []


async def model_content(
    content: str | None, meta: dict[str, Any] | None, data_dir: Path, session_id: str
) -> str | list[UserContent]:
    """What the model reads for a user message: the owner's text, then each attachment."""
    attachments = (meta or {}).get("attachments") or []
    if not attachments:
        return content or ""
    parts = _Parts()
    if content:
        parts.text(content)
    for att in attachments:
        name, size = att["name"], att["size"]
        if att["delivery"] == "path":
            parts.text(
                f"Attached file {name} ({size} bytes, {att['lines']} lines) is saved at "
                f"{att['path']}; it is too long to put here, so read the parts you need with "
                "the shell (for example tail, grep, wc, sed -n)."
            )
            continue
        data = await asyncio.to_thread(_read, stored_file(data_dir, session_id, att))
        if data is None:
            parts.text(f"Attached file {name} ({size} bytes) is no longer stored.")
        elif att["delivery"] == "image":
            parts.text(f"Attached image {name} ({att['mime']}, {size} bytes):")
            parts.binary(BinaryContent(data=data, media_type=att["mime"]))
        else:
            text = data.decode("utf-8-sig", errors="replace")
            fence = fence_for(text)
            body = text if text.endswith("\n") or not text else text + "\n"
            parts.text(
                f"Attached file {name} ({size} bytes, {att['lines']} lines):\n"
                f"{fence}\n{body}{fence}"
            )
    if not any(isinstance(item, BinaryContent) for item in parts.items):
        return "\n\n".join(parts.texts)  # no image: one plain string, as every server takes it
    parts.flush()
    return parts.items
