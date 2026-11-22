"""What the machine did while a model played, and what the backend says the model is: the readings
kept per thinking level (with peak and average), the facts kept per model (quantization, context,
backend and version, the sampling values really used and where each comes from), the chart
endpoint, and the migration that left old runs without them. GPU names and numbers are invented."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

from ai_server_monitor.agent.shell import HostShell, ShellResult
from ai_server_monitor.benchmarks.facts import OLLAMA_DEFAULTS, effective_sampling, read_facts
from ai_server_monitor.benchmarks.hardware import HardwareSampler, stats
from ai_server_monitor.benchmarks.store import BenchmarkStore
from ai_server_monitor.config import Bootstrap, LLMSettings
from ai_server_monitor.db import Database, load_migrations
from ai_server_monitor.llm.modelinfo import ModelInfo, parse_show, read_backend

from .test_benchmark_runner import _scenarios
from .test_benchmark_service import BASE, Backends, _answers, _app, _client, _finished, _pick
from .test_chat import FakeLLM

LLAMA = "http://llama.test:8080/v1"
GPU_LINE = "Demo Accelerator 9000, 61, 4096, 16384, 150.5\n"
SHOW = {
    "details": {"quantization_level": "Q4_K_M", "parameter_size": "8.0B"},
    "parameters": "temperature 0.6\ntop_k 20\nstop <end>",
    "capabilities": ["completion", "thinking"],
    "model_info": {"demo.context_length": 32768},
}


def _gpu_shell(monkeypatch: pytest.MonkeyPatch, output: str = GPU_LINE) -> list[str]:
    commands: list[str] = []

    async def run(self: HostShell, command: str, *, timeout_s: float, max_chars: int) -> Any:
        commands.append(command)
        return ShellResult(exit_code=0, output=output, duration_s=0.01)

    monkeypatch.setattr(HostShell, "run", run)
    return commands


class Ollama(Backends):
    """A mocked Ollama that tells what its model is, and has it loaded with a context."""

    async def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/api/show":
            return httpx.Response(200, json=SHOW)
        if path == "/api/version":
            return httpx.Response(200, json={"version": "0.99.1"})
        if path == "/api/ps":
            models = [{"name": m, "context_length": 8192} for m in self.loaded]
            return httpx.Response(200, json={"models": models})
        return await super().handler(request)


def _llm(**kw: Any) -> LLMSettings:
    return LLMSettings(base_url=BASE, model="m", **kw)


# --------------------------------------------------------------------------- the numbers


def test_stats_sum_up_each_reading_and_skip_the_ones_that_are_missing() -> None:
    assert stats([]) is None
    got = stats(
        [
            {"gpu_util": 10.0, "vram_used": 100, "vram_total": 400, "power_w": None, "cpu": None},
            {"gpu_util": 30.0, "vram_used": 300, "vram_total": 400, "power_w": None, "cpu": 50.0},
        ]
    )
    assert got is not None
    assert got["n"] == 2 and got["vram_total"] == 400 and got["ram_total"] is None
    assert got["gpu_util"] == {"avg": 20.0, "peak": 30.0}
    assert got["vram_used"] == {"avg": 200.0, "peak": 300}
    assert got["cpu"] == {"avg": 50.0, "peak": 50.0}
    assert got["power_w"] is None and got["ram_used"] is None


async def test_the_sampler_reads_at_the_start_every_interval_and_at_the_end(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    commands = _gpu_shell(monkeypatch)
    with _client(bootstrap, Backends()) as client:
        sampler = HardwareSampler(_app(client).ctx, 0.02)
        await sampler.start()
        await asyncio.sleep(0.15)
        await sampler.stop()
        count = len(sampler.samples)
        assert count >= 3 and len(commands) == count
        first, *_, last = sampler.samples
        assert first["gpu_util"] == 61.0 and first["power_w"] == 150.5
        assert first["vram_used"] == 4096 * 1024 * 1024
        assert first["cpu"] is None or first["cpu"] >= 0
        assert first["ram_total"] > 0 and last["ts"] >= first["ts"]
        assert sampler.gpus == ["Demo Accelerator 9000"]
        await sampler.stop()  # a second stop takes no more readings
        assert len(sampler.samples) == count


async def test_two_gpus_are_summed_and_the_busiest_counts(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    _gpu_shell(monkeypatch, "Card A, 10, 1000, 8000, 50\nCard B, 70, 2000, 8000, [N/A]\n")
    with _client(bootstrap, Backends()) as client:
        sampler = HardwareSampler(_app(client).ctx)
        await sampler.start()
        await sampler.stop()
        [first, _last] = sampler.samples
        assert first["gpu_util"] == 70.0
        assert first["vram_used"] == 3000 * 1024 * 1024 and first["vram_total"] == 16000 * 1024**2
        assert first["power_w"] == 50.0  # a card that does not report it adds nothing
        assert sampler.gpus == ["Card A", "Card B"]


async def test_a_host_without_a_gpu_still_gives_cpu_and_ram(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    _gpu_shell(monkeypatch, "")
    with _client(bootstrap, Backends()) as client:
        sampler = HardwareSampler(_app(client).ctx)
        await sampler.start()
        await sampler.stop()
        [first, _last] = sampler.samples
        assert first["gpu_util"] is None and first["vram_used"] is None
        assert first["power_w"] is None and first["ram_used"] > 0
        assert sampler.gpus == []


async def test_a_failing_reading_does_not_stop_the_sampler(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def broken(self: HostShell, command: str, *, timeout_s: float, max_chars: int) -> Any:
        raise OSError("no shell")

    monkeypatch.setattr(HostShell, "run", broken)
    with _client(bootstrap, Backends()) as client:
        sampler = HardwareSampler(_app(client).ctx)
        await sampler.start()
        await sampler.stop()
        assert len(sampler.samples) == 2 and sampler.samples[0]["gpu_util"] is None

        async def failing(*_a: Any, **_k: Any) -> Any:
            raise RuntimeError("psutil is gone")

        monkeypatch.setattr(sampler, "_read", failing)
        await sampler._sample()
        assert len(sampler.samples) == 2


# --------------------------------------------------------------------------- the model facts


def test_show_reads_quantization_and_size() -> None:
    info = parse_show(SHOW)
    assert info is not None
    assert (info.quantization, info.parameter_size) == ("Q4_K_M", "8.0B")
    assert info.parameters == {"temperature": 0.6, "top_k": 20} and info.context_length == 32768
    bare = parse_show({"capabilities": ["tools"], "details": {"quantization_level": ""}})
    assert bare is not None and bare.quantization is None and bare.parameter_size is None


def test_sampling_says_where_each_value_comes_from() -> None:
    info = ModelInfo(parameters={"temperature": 0.6, "top_k": 20})
    got = effective_sampling(_llm(temperature=0.2, top_p="auto", top_k="auto"), info, "ollama")
    assert got["temperature"] == {
        "setting": 0.2,
        "value": 0.2,
        "source": "set",
        "text": "0.2 (set)",
    }
    assert got["top_k"]["text"] == "20 (model default)" and got["top_k"]["source"] == "model"
    assert got["top_p"]["value"] == OLLAMA_DEFAULTS["top_p"]
    assert got["top_p"]["text"] == "0.9 (Ollama default)"
    other = effective_sampling(_llm(temperature="auto", top_p="auto", top_k="auto"), None, None)
    for key in ("temperature", "top_p", "top_k"):
        assert other[key]["value"] is None and other[key]["source"] == "server"
        assert other[key]["text"] == "server default (not reported)"


async def test_the_backend_and_its_version() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/version":
            return httpx.Response(200, json={"version": "0.5.2"})
        if request.url.path == "/props":
            if request.url.host == "llama.test":
                return httpx.Response(
                    200, json={"default_generation_settings": {}, "build_info": "b4567"}
                )
            return httpx.Response(404, json={})
        return httpx.Response(404, json={})

    transport = httpx.MockTransport(handler)
    ollama = await read_backend(_llm(), transport=transport)
    assert ollama == ("ollama", "0.5.2")
    llama = await read_backend(LLMSettings(base_url=LLAMA, model="m"), transport=transport)
    assert llama == ("llama-server", "b4567")
    other = await read_backend(
        LLMSettings(base_url="http://x.test/v1", model="m"), transport=transport
    )
    assert other == (None, None)
    assert await read_backend(LLMSettings(), transport=transport) == (None, None)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    assert await read_backend(_llm(), transport=httpx.MockTransport(down)) == (None, None)


async def test_facts_gather_what_the_backend_says() -> None:
    backends = Ollama()
    facts = await read_facts(
        _llm(temperature="auto", top_p=0.5, top_k="auto"),
        transport=httpx.MockTransport(backends.handler),
    )
    assert facts["backend"] == "ollama" and facts["version"] == "0.99.1"
    assert facts["quantization"] == "Q4_K_M" and facts["parameter_size"] == "8.0B"
    assert facts["context_max"] == 32768 and facts["context_loaded"] is None
    assert facts["sampling"]["temperature"]["text"] == "0.6 (model default)"
    assert facts["sampling"]["top_p"]["text"] == "0.5 (set)"
    assert facts["sampling"]["top_k"]["text"] == "20 (model default)"
    assert facts["gpus"] == []


async def test_facts_of_a_server_that_says_nothing_are_empty_not_invented() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={})

    facts = await read_facts(
        LLMSettings(base_url="http://x.test/v1", model="m", temperature="auto"),
        transport=httpx.MockTransport(down),
    )
    assert facts["backend"] is None and facts["version"] is None
    assert facts["quantization"] is None and facts["context_max"] is None
    assert facts["sampling"]["temperature"]["source"] == "server"


# --------------------------------------------------------------------------- a run


def test_a_run_keeps_the_readings_and_the_facts_of_each_level(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    _gpu_shell(monkeypatch)
    backends = Ollama(
        **{
            "bench-a": FakeLLM(*_answers().script * 2),
            "judge": FakeLLM(),
        }
    )
    with _client(bootstrap, backends) as client:
        service = _app(client).benchmarks
        service._scenarios = [s for s in _scenarios() if s.category == "tools"]
        service._sample_s = 0.01
        body = _pick("bench-a", levels=("none", "high"), attempts=1)
        run = _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])
        assert run["status"] == "done"
        [model] = run["models"]
        assert [level["level"] for level in model["levels"]] == ["none", "high"]
        for level in model["levels"]:
            hw = level["hardware"]
            assert hw["n"] >= 2 and hw["vram_total"] == 16384 * 1024**2
            assert hw["gpu_util"] == {"avg": 61.0, "peak": 61.0}
            assert hw["vram_used"]["peak"] == 4096 * 1024**2
            assert hw["power_w"]["peak"] == 150.5 and hw["ram_used"]["peak"] > 0
        facts = model["facts"]
        assert facts["backend"] == "ollama" and facts["version"] == "0.99.1"
        assert facts["quantization"] == "Q4_K_M" and facts["context_max"] == 32768
        assert facts["context_loaded"] == 8192  # what /api/ps said once it was loaded
        assert facts["gpus"] == ["Demo Accelerator 9000"]
        assert facts["sampling"]["temperature"]["source"] in ("set", "model")
        assert facts["sampling"]["top_k"]["text"] == "20 (model default)"

        series = client.get(f"/api/benchmarks/models/{model['id']}/hardware").json()
        assert [s["level"] for s in series["levels"]] == ["none", "high"]
        for one, level in zip(series["levels"], model["levels"], strict=True):
            assert len(one["points"]) == level["hardware"]["n"]
            assert one["points"][0]["t"] == 0 and one["vram_total"] == 16384 * 1024**2
            assert [p["t"] for p in one["points"]] == sorted(p["t"] for p in one["points"])
            assert one["points"][0]["gpu_util"] == 61.0


def test_the_readings_of_an_unknown_model_are_not_found(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, Backends()) as client:
        assert client.get("/api/benchmarks/models/999/hardware").status_code == 404


def test_deleting_a_run_deletes_its_readings(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    _gpu_shell(monkeypatch)
    backends = Backends(**{"bench-a": FakeLLM(*_answers().script), "judge": FakeLLM()})
    with _client(bootstrap, backends) as client:
        service = _app(client).benchmarks
        service._scenarios = [s for s in _scenarios() if s.category == "tools"]
        run = _finished(
            client, client.post("/api/benchmarks/runs", json=_pick("bench-a")).json()["id"]
        )
        model_id = run["models"][0]["id"]
        assert client.get(f"/api/benchmarks/models/{model_id}/hardware").json()["levels"][0][
            "points"
        ]
        assert client.delete(f"/api/benchmarks/runs/{run['id']}").status_code == 204
        assert client.get(f"/api/benchmarks/models/{model_id}/hardware").status_code == 404


# --------------------------------------------------------------------------- an old run


async def test_a_run_from_before_has_no_readings_and_no_facts(tmp_path: Path) -> None:
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    for _version, _name, sql in load_migrations()[:32]:
        old.executescript(sql)
    old.execute("PRAGMA user_version = 32")
    old.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score) "
        "VALUES (1, 'done', 1.0, 'j', 70)"
    )
    old.execute(
        "INSERT INTO benchmark_models "
        "(id, run_id, position, base_url, model, status, phase) "
        "VALUES (1, 1, 1, 'u', 'm1', 'done', '')"
    )
    old.execute(
        "INSERT INTO benchmark_levels (id, model_id, position, level, scores) "
        "VALUES (1, 1, 1, 'auto', ?)",
        (json.dumps({"tools": 50.0}),),
    )
    old.commit()
    old.close()
    db = Database(path)
    await db.connect()
    try:
        store = BenchmarkStore(db)
        shown = await store.run(1)
        assert shown is not None
        [model] = shown["models"]
        assert model["facts"] is None and model["levels"][0]["hardware"] is None
        assert await store.samples(1) == []
    finally:
        await db.close()
