"""Discovery for the Settings page ("Test" button): connect, list the tools.

`check_mcp_server` takes the *unsaved* settings of one server and returns what a person can act
on: server name and version, the transport, and every tool with its whole description, whether
the server calls it read-only, its effective kind and whether it is chosen. It never raises and
never includes secrets. The result has the shape of `conntest.ConnResult` (ok, message, details).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

from .. import progress
from .settings import McpServerSettings
from .toolsets import HttpSeen, failure_text, kind_of, server_toolset, transport_label

if TYPE_CHECKING:
    from .oauth import McpOAuth


@dataclass
class McpCheck:
    ok: bool
    message: str
    details: dict[str, Any] = field(default_factory=dict)


async def check_mcp_server(
    cfg: McpServerSettings,
    oauth: McpOAuth | None = None,
    saved: McpServerSettings | None = None,
) -> McpCheck:
    """`saved`: the saved server of the same name, if any (a test of an OAuth server whose URL
    is not the saved one says that the login and Connect belong to the saved URL). Only a test
    of the saved URL uses the provider the app's runs share: a test of another one gets its own,
    so it does not replace the shared one."""
    seen = HttpSeen()
    shared = saved is not None and saved.auth == "oauth" and str(saved.url) == str(cfg.url)
    auth = oauth.auth_for(cfg, shared=shared) if oauth else None
    toolset = server_toolset(cfg, seen=seen, auth=auth)
    url = urlsplit(str(cfg.url))
    where = f"{url.hostname}:{url.port}" if url.port else url.hostname
    progress.note(f"Connecting to {where} over {transport_label(cfg)}")
    try:
        async with toolset:
            progress.note("Connected: asking for its tools")
            tools = await toolset.list_tools()
            info = toolset.server_info
    except Exception as exc:
        # the words of another URL say why on their own (and are the card's own sentence)
        why = await oauth.other_url(exc, cfg, saved) if oauth else None
        if why:
            return McpCheck(False, why)
        return McpCheck(False, f"The server could not be used: {failure_text(exc, cfg, seen)}")
    progress.note(f"It listed {len(tools)} tool{'s' if len(tools) != 1 else ''}")
    rows = []
    for tool in tools:
        annotations = tool.annotations.model_dump(by_alias=True) if tool.annotations else {}
        rows.append(
            {
                "name": tool.name,
                "title": tool.title,
                "description": (tool.description or "").strip(),
                "read_only": annotations.get("readOnlyHint"),
                "destructive": annotations.get("destructiveHint"),
                "kind": kind_of(cfg, tool.name, annotations),
                "selected": tool.name in cfg.tool_filter,
                "input_schema": tool.input_schema,
            }
        )
    transport = transport_label(cfg)
    name = info.name if info else "the server"
    version = info.version if info else ""
    reads = sum(1 for r in rows if r["read_only"] is True)
    message = (
        f"Connected to {name} {version} over {transport}: "
        f"{len(rows)} tool{'s' if len(rows) != 1 else ''} ({reads} read-only)."
    ).replace("  ", " ")
    return McpCheck(
        True,
        message,
        {
            "server": {"name": name, "version": version},
            "transport": transport,
            "tools": rows,
        },
    )
