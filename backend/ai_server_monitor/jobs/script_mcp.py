"""The `mcp` command of check scripts: `mcp <server> <tool> ['{json}']` prints the result of an
MCP tool as JSON.

A script runs in the read-only sandbox without any MCP client, so the monitor offers its MCP
tools over HTTP on its own port: `POST /api/script-mcp/{server}/{tool}` with the arguments as
the JSON body. The sandbox shares the container's network, hence `127.0.0.1`. The caller proves
itself with the token of its run (`Authorization: Bearer ...`): created when a run starts,
revoked when it ends, never valid again. Only tools the owner enabled and that count as read
(the MCP tools page's rules) are served; anything else is refused with a 403 and a short
message, which the script prints.

In the script `mcp` is a bash function exported through the environment
(`BASH_FUNC_mcp%%`), so scripts in other languages call `bash -c 'mcp ...'` or post to
`$ASM_MCP_URL` themselves.
"""

from __future__ import annotations

import json
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import Response

from ..mcp_client.actions import McpCallArgs, check
from ..mcp_client.toolsets import kind_of

router = APIRouter()

SOURCE = "script"
"""What the MCP audit log says made the call."""
PATH = "/api/script-mcp"
ENV_FUNCTION = "BASH_FUNC_mcp%%"

BASH_FUNCTION = "\n".join(
    [
        r'() {  if [ "$#" -lt 2 ]; then',
        r"    echo 'usage: mcp <server> <tool> [json arguments]' >&2; return 2; fi",
        r"  if ! command -v curl >/dev/null 2>&1; then",
        r"    echo 'mcp: the host has no curl' >&2; return 3; fi",
        r"""  local body=${3-}; [ -n "$body" ] || body='{}'""",
        r"  local opts=(-sS -X POST -H @- -H 'Content-Type: application/json' -w '\n%{http_code}')",
        r"  local out code",
        r"""  out=$(printf 'Authorization: Bearer %s\n' "$ASM_MCP_TOKEN" |""",
        r"""    curl "${opts[@]}" --data-binary "$body" "$ASM_MCP_URL/$1/$2") || return""",
        r"""  printf '%s\n' "${out%$'\n'*}"; code=${out##*$'\n'}""",
        r"""  [ "$code" -lt 400 ] || return 22""",
        r"}",
    ]
)
"""`mcp <server> <tool> ['{json}']`: prints the answer; returns 0, 22 (as curl does) when the
monitor refused with an HTTP error, curl's own code when it could not ask (e.g. 7: no
connection). The token goes to curl on its stdin (`-H @-`: printf is a builtin), so it is in no
command line and no file is written (the sandbox may not write). The host's curl runs it:
`-H @-` needs curl 7.55 (2017); the status is read with `-w`, not `--fail-with-body` (7.76,
2021), so hosts with an older curl (Ubuntu 20.04, Debian 11) work too."""


@dataclass(frozen=True)
class McpAccess:
    """What a run's script is given: the endpoint and its token."""

    url: str
    token: str

    def environment(self) -> dict[str, str]:
        return {"ASM_MCP_URL": self.url, "ASM_MCP_TOKEN": self.token, ENV_FUNCTION: BASH_FUNCTION}


def endpoint(port: int) -> str:
    """`ASM_MCP_URL`: this app, on its own port."""
    return f"http://127.0.0.1:{port}{PATH}"


class RunTokens:
    """The tokens of the runs that are running now (in memory: a restart ends every run)."""

    def __init__(self) -> None:
        self._live: set[str] = set()

    @contextmanager
    def grant(self, port: int) -> Iterator[McpAccess]:
        """A token that is valid while the `with` block runs."""
        token = secrets.token_urlsafe(32)
        self._live.add(token)
        try:
            yield McpAccess(endpoint(port), token)
        finally:
            self._live.discard(token)

    def valid(self, token: str) -> bool:
        return token in self._live


tokens = RunTokens()
"""The app's one registry."""


def refusal(status: int, text: str) -> Response:
    return Response(content=text + "\n", status_code=status, media_type="text/plain")


async def why_refused(ctx: Any, server: str, tool: str) -> str | None:
    """Why a script may not call this tool (None = it may): the same rules the MCP tools page
    and the action checks use: the server is on, the tool is chosen, and it counts as read."""
    reason = check(ctx.settings.mcp, McpCallArgs(server=server, tool=tool))
    if reason is not None:
        return f"mcp: {reason}"
    cfg = ctx.settings.mcp.server(server)
    listed = next((t for t in await ctx.domains.tools([server]) if t["tool"] == tool), None)
    hint = None if listed is None or listed["read_only"] is None else bool(listed["read_only"])
    if kind_of(cfg, tool, {"readOnlyHint": hint}) != "read":
        return f"mcp: {server}/{tool} changes things; scripts may only call read tools"
    return None


@router.post(PATH + "/{server}/{tool}", include_in_schema=False)
async def script_mcp(server: str, tool: str, request: Request) -> Response:
    auth = request.headers.get("authorization", "")
    scheme, _, token = auth.partition(" ")
    if scheme.lower() != "bearer" or not tokens.valid(token.strip()):
        return refusal(403, "mcp: this token is not valid (it only works while its run runs)")
    ctx = request.app.state.ctx
    if (reason := await why_refused(ctx, server, tool)) is not None:
        return refusal(403, reason)
    raw = await request.body()
    try:
        arguments = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return refusal(400, "mcp: the arguments are not JSON")
    if not isinstance(arguments, dict):
        return refusal(400, "mcp: the arguments must be a JSON object")
    try:
        result = await ctx.mcp.call(server, tool, arguments, source=SOURCE)
    except RuntimeError as exc:  # its text is safe to show (McpServers.call)
        return refusal(502, f"mcp: {exc}")
    return Response(
        content=json.dumps(result, ensure_ascii=False, default=str),
        media_type="application/json",
    )
