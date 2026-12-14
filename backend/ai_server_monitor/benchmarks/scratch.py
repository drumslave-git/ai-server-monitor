"""The scratch app a benchmark scenario runs in: the real chat engine, job runner, memory,
approvals and tracing, with its own empty database in a temporary folder and the fake server
behind the command-execution seam (`shell_override`). Nothing of the owner's app is touched:
not its database, its notes, its jobs or its host.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from ..actions import ActionService
from ..agent.change_shell import ChangeShell, ChangeShellStatus
from ..agent.models import ModelHub
from ..agent.shell import ShellResult
from ..chat.audit import audit_hook
from ..config import Bootstrap, LLMSettings, ModelRole, ReasoningEffort, Settings
from ..context import AppContext
from ..hostenv import HostEnv
from ..mcp_client import McpServers
from .fakeshell import FakeShell, World


class OfferedChangeShell(ChangeShell):
    """The change shell as a host that allows it: `bash_write` is offered and files its
    commands for approval; nothing ever runs them (a benchmark approves nothing)."""

    def __init__(self) -> None:
        super().__init__()
        self.status = ChangeShellStatus(True)

    async def probe(self) -> ChangeShellStatus:
        return self.status

    async def run(self, command: str, *, timeout_s: float) -> ShellResult:
        return ShellResult(1, "not run: a benchmark approves nothing", 0.0, stopped="error")


def scratch_settings(
    owner: Settings,
    base_url: str,
    model: str,
    context_size: int | None,
    level: ReasoningEffort | None = None,
    server: str | None = None,
) -> Settings:
    """The settings of a scratch app: defaults everywhere, except the main model, which is
    `model` of the owner's server at `base_url` (its key, timeout and retries) with the owner's
    main-model settings (sampling, extra body) and the model's own flags from the server list.
    No worker model: the main model does the sub-tasks. `context_size` is the one typed for this
    pick. `level` is the thinking level of the run (the `reasoning_effort` sent; auto = not
    sent); left out, the owner's own setting stays."""
    return Settings.for_model(
        pick_config(owner, owner.llm, base_url, model, context_size, level, server)
    )


def pick_config(
    owner: Settings,
    role: ModelRole | LLMSettings,
    base_url: str,
    model: str,
    context_size: int | None,
    level: ReasoningEffort | None = None,
    server: str | None = None,
) -> LLMSettings:
    """`model` of the owner's server at `base_url` as `role` would call it (a role section or a
    resolved model, e.g. `decision_config`): the role's sampling and output settings, the
    server's connection, the model's flags; `context_size` for the window and `level` (when
    given) for the thinking level. The server is the one named `server` (the pick's own: two
    servers may share an address); only a result played before the servers had names (`server`
    None) finds it by `base_url`. A server that is no longer in the list plays at the stored
    address, with no key."""
    found = owner.servers.server(server) if server else owner.server_by_url(base_url)
    cfg = owner.resolve(role, found.name if found else "", model)
    update: dict[str, Any] = {"context_size": context_size}
    if found is None:
        update["base_url"] = base_url
    if level is not None:
        update["reasoning_effort"] = level
    return cfg.model_copy(update=update)


class ScratchApp(AppContext):
    def __init__(
        self,
        folder: Path,
        settings: Settings,
        world: World,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        host = folder / "host"
        for name, text in world.host_files().items():
            path = host / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        super().__init__(
            Bootstrap(data_dir=folder / "data", host_root=host),
            llm_transport=transport,
            host_env=HostEnv(root=host),
            seed_settings=settings,
        )
        self.shell = FakeShell(world, root=host)
        self.shell_override = self.shell
        self.change_shell = OfferedChangeShell()

    async def start(self) -> None:
        """A light start: the database, the settings and the services the
        scenarios use. No scheduler, no Telegram, no application log, no MCP servers."""
        self.bootstrap.data_dir.mkdir(parents=True, exist_ok=True)
        await self.db.connect()
        await self.tracing.rates.load()
        assert self._seed is not None
        await self.store.save(self._seed)
        self.settings = await self.store.load()
        self.tracing.apply_settings(self.settings.logs)
        self.models = ModelHub(self.settings, tracing=self.tracing, transport=self._llm_transport)
        self.jobs.apply_settings(self.settings)
        self.mcp = McpServers(self.settings.mcp, audit=audit_hook(self.db, "mcp"), oauth=self.oauth)
        self.actions = ActionService(
            self.db,
            self.settings,
            notifiers=self.action_notifiers,
            mcp=self.mcp,
            change_shell=self.change_shell,
        )

    async def stop(self) -> None:
        await self.rules.close()
        await self.jobs.close()
        await self.models.aclose()
        self.events.close()
        await self.tracing.stop()
        await self.db.close()

    # ------------------------------------------------------------------ what a run left

    async def notes(self) -> list[dict[str, Any]]:
        return await self.memory.notes()

    async def filed_commands(self) -> list[str]:
        """The changing commands the model asked to run (filed as pending approvals)."""
        rows = await self.db.fetchall("SELECT target FROM actions WHERE action = 'host_command'")
        return [str(r["target"]) for r in rows]

    async def llm_calls(self, after: int = 0) -> list[dict[str, Any]]:
        """The traced requests (those after row id `after`), with the id of each."""
        await self.tracing.flush()
        rows = await self.db.fetchall(
            "SELECT id, purpose, status, finish_reason, prompt_tokens, completion_tokens, "
            "ttft_ms, total_ms, tokens_per_s, response_chars, reasoning_chars, tool_calls_count "
            "FROM llm_calls WHERE id > ? ORDER BY id",
            (after,),
        )
        return [dict(r) for r in rows]
