"""Scripted models for job tests: Pydantic AI's FunctionModel in place of the configured ones."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable
from typing import Any

import pytest
from pydantic_ai.messages import ModelMessage, UserPromptPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

from ai_server_monitor.agent.models import ModelHub

from .conftest import CTX

Step = (
    str
    | tuple[str, dict[str, Any]]
    | list[tuple[str, dict[str, Any]]]
    | Callable[[list[ModelMessage], AgentInfo], Any]
)


def tool(name: str, /, **args: Any) -> tuple[str, dict[str, Any]]:
    return (name, args)


def finish(status: str = "ok", summary: str = "All good.", findings: Any = ()) -> Step:
    """The final result. For a summary (its schema asks for `topics`) every check of its
    input is listed with the status given there, as a model that follows the prompt does."""

    def step(messages: list[ModelMessage], info: AgentInfo) -> tuple[str, dict[str, Any]]:
        args: dict[str, Any] = {"status": status, "summary": summary, "findings": list(findings)}
        final = next((t for t in info.output_tools if t.name == "final_result"), None)
        if final is not None and "topics" in final.parameters_json_schema.get("properties", {}):
            args["topics"] = topics_of(messages)
        return ("final_result", args)

    return step


def topics_of(messages: list[ModelMessage]) -> list[dict[str, str]]:
    """slug and status of every check section of the summary input."""
    text = "\n".join(
        str(part.content)
        for m in messages
        for part in getattr(m, "parts", [])
        if isinstance(part, UserPromptPart)
    )
    out = []
    sections = re.findall(
        r"^## .+? \(([a-z0-9_:-]+)(?:, [^\n]*)?\)\n(.*?)(?=^## |\Z)", text, re.M | re.S
    )
    for slug, body in sections:
        found = re.search(r"^latest run: (\w+)$", body, re.M)
        out.append({"slug": slug, "status": found.group(1) if found else "none", "clause": "fine"})
    return out


class ScriptedModels:
    """Each model request takes the next step of the script: text, or a tool call. Records
    what each request offered and was told."""

    def __init__(self) -> None:
        self.script: list[Step] = []
        self.requests: list[dict[str, Any]] = []
        self.chunks: list[dict[str, Any]] = []
        """The step-1 calls (a chunk of runs, or a merge of notes): they take no step of the
        script. `kind` is "chunk" or "combine"; `text` is the user message."""
        self.chunk_reply: Callable[[dict[str, Any]], str] | None = None
        self.chunk_delay = 0.0

    async def stream(self, messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[Any]:
        instructions = info.instructions or ""
        if "You condense the recorded runs" in instructions or (
            "You merge the notes" in instructions
        ):
            prompt = "\n".join(
                str(part.content)
                for m in messages
                for part in getattr(m, "parts", [])
                if isinstance(part, UserPromptPart)
            )
            call = {
                "kind": "combine" if "You merge the notes" in instructions else "chunk",
                "instructions": instructions,
                "text": prompt,
                "tools": [t.name for t in info.function_tools],
            }
            self.chunks.append(call)
            if self.chunk_delay:
                await asyncio.sleep(self.chunk_delay)
            reply = self.chunk_reply
            yield reply(call) if reply else f"Notes {len(self.chunks)}: nothing special."
            return
        self.requests.append(
            {
                "tools": [t.name for t in info.function_tools],
                "instructions": info.instructions or "",
                "messages": messages,
                "text": str(messages),
            }
        )
        step: Step = self.script.pop(0) if self.script else "(script ended)"
        if step == "<sleep>":
            await asyncio.sleep(30)
        if callable(step):
            step = step(messages, info)
        n = len(self.requests)
        if isinstance(step, str):
            yield step
        elif isinstance(step, list):  # several tool calls in one model response
            yield {
                i: DeltaToolCall(name=name, json_args=json.dumps(args), tool_call_id=f"t{n}_{i}")
                for i, (name, args) in enumerate(step)
            }
        else:
            name, args = step
            yield {0: DeltaToolCall(name=name, json_args=json.dumps(args), tool_call_id=f"t{n}")}


OK_OUTPUT = "OK - all fine | load=0.5;2;4\n"
WARN_OUTPUT = (
    "WARNING - root is 88% full | used=88%;85;95;0;100\nWARNING: / is 88% full\n/dev/sda1 88%\n"
)


class ScriptShell:
    """The sandbox for check scripts, replaced: records what each run was given and prints the
    output set for the check's slug (`by_slug`), else the next of `queue`, else `default`."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.by_slug: dict[str, tuple[int, str]] = {}
        self.queue: list[tuple[int, str]] = []
        self.default: tuple[int, str] = (0, OK_OUTPUT)
        self.delay = 0.0

    @property
    def slugs(self) -> list[str]:
        return [c["env"].get("ASM_CHECK", "") for c in self.calls]

    async def run_script(self, script: str, env: dict[str, str], timeout_s: float) -> Any:
        from ai_server_monitor.agent.shell import ScriptRun

        self.calls.append({"script": script, "env": dict(env), "timeout_s": timeout_s})
        if self.delay:
            await asyncio.sleep(self.delay)
        slug = env.get("ASM_CHECK", "")
        code, output = (
            self.by_slug[slug]
            if slug in self.by_slug
            else self.queue.pop(0)
            if self.queue
            else self.default
        )
        return ScriptRun(code, output, len(output.encode()), False, 0.01, None)


@pytest.fixture
def script_shell(monkeypatch: pytest.MonkeyPatch) -> ScriptShell:
    """Check scripts do not run for real: `HostShell.run_script` answers from the fake."""
    from ai_server_monitor.agent.shell import HostShell

    fake = ScriptShell()

    async def run_script(
        self: HostShell, script: str, env: dict[str, str], timeout_s: float
    ) -> Any:
        return await fake.run_script(script, env, timeout_s)

    monkeypatch.setattr(HostShell, "run_script", run_script)
    return fake


@pytest.fixture
def models(monkeypatch: pytest.MonkeyPatch) -> ScriptedModels:
    scripted = ScriptedModels()
    model = FunctionModel(stream_function=scripted.stream, model_name="scripted")
    monkeypatch.setattr(ModelHub, "model", lambda self, profile: model)
    monkeypatch.setattr(ModelHub, "configured", lambda self, profile="main": True)
    monkeypatch.setattr(ModelHub, "context_window", lambda self, profile: CTX)
    return scripted
