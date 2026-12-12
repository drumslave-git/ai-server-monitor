"""What the machine did while a model played, and what a run knows of its model: the readings
kept per thinking level (with peak and average), the facts kept per model (the sampling values
really used and where each comes from, the GPUs, the typed context size), the chart endpoint, and
the migration that left old runs without them. GPU names and numbers are invented."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from ai_server_monitor.agent.shell import HostShell, ShellResult
from ai_server_monitor.benchmarks.facts import effective_sampling, sampling_facts
from ai_server_monitor.benchmarks.hardware import HardwareSampler, stats
from ai_server_monitor.benchmarks.store import BenchmarkStore
from ai_server_monitor.config import Bootstrap, LLMSettings
from ai_server_monitor.db import Database, load_migrations

from .conftest import CTX
from .test_benchmark_runner import _scenarios
from .test_benchmark_service import BASE, Backends, _answers, _app, _client, _finished, _pick
from .test_chat import FakeLLM

LLAMA = "http://llama.test:8080/v1"
GPU_LINE = "Demo Accelerator 9000, 61, 4096, 16384, 150.5\n"


def _gpu_shell(monkeypatch: pytest.MonkeyPatch, output: str = GPU_LINE) -> list[str]:
    commands: list[str] = []

    async def run(self: HostShell, command: str, *, timeout_s: float, max_chars: int) -> Any:
        commands.append(command)
        return ShellResult(exit_code=0, output=output, duration_s=0.01)

    monkeypatch.setattr(HostShell, "run", run)
    return commands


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


def test_sampling_says_where_each_value_comes_from() -> None:
    got = effective_sampling(_llm(temperature=0.2, top_p="auto", top_k=40))
    assert got["temperature"] == {
        "setting": 0.2,
        "value": 0.2,
        "source": "set",
        "text": "0.2 (set)",
    }
    assert got["top_k"]["text"] == "40 (set)" and got["top_k"]["source"] == "set"
    # "auto" is not sent and the app does not ask the server what it then uses: no value is made up
    assert got["top_p"] == {
        "setting": "auto",
        "value": None,
        "source": "server",
        "text": "server default (not reported)",
    }


def test_the_facts_of_a_run_are_its_sampling_and_the_gpus_still_to_fill() -> None:
    facts = sampling_facts(_llm(temperature="auto", top_p=0.5, top_k="auto"))
    assert set(facts) == {"sampling", "gpus"} and facts["gpus"] == []
    assert facts["sampling"]["top_p"]["text"] == "0.5 (set)"
    assert facts["sampling"]["temperature"]["source"] == "server"


# --------------------------------------------------------------------------- a run


def test_a_run_keeps_the_readings_and_the_facts_of_each_level(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    _gpu_shell(monkeypatch)
    backends = Backends(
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
        assert set(facts) >= {"sampling", "gpus"} and facts["gpus"] == ["Demo Accelerator 9000"]
        assert facts["sampling"]["top_k"]["text"] == "server default (not reported)"
        assert model["context_size"] == CTX  # typed on the page, not asked of the server
        assert backends.native == []

        series = client.get(f"/api/benchmarks/models/{model['id']}/hardware").json()
        assert [s["level"] for s in series["levels"]] == ["none", "high"]
        for one, level in zip(series["levels"], model["levels"], strict=True):
            assert len(one["points"]) == level["hardware"]["n"]
            assert one["points"][0]["t"] == 0 and one["vram_total"] == 16384 * 1024**2
            assert [p["t"] for p in one["points"]] == sorted(p["t"] for p in one["points"])
            assert one["points"][0]["gpu_util"] == 61.0


def test_a_run_that_does_not_pause_the_app_samples_no_hardware(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The app keeps working beside such a run, so the machine's readings would not be the
    model's alone: none are taken."""
    shell = _gpu_shell(monkeypatch)
    backends = Backends(**{"bench-a": FakeLLM(*_answers().script), "judge": FakeLLM()})
    with _client(bootstrap, backends, pause=False) as client:
        service = _app(client).benchmarks
        service._scenarios = [s for s in _scenarios() if s.category == "tools"]
        service._sample_s = 0.01
        run = _finished(
            client, client.post("/api/benchmarks/runs", json=_pick("bench-a")).json()["id"]
        )
        assert run["status"] == "done"
        [model] = run["models"]
        assert [level["hardware"] for level in model["levels"]] == [None]
        series = client.get(f"/api/benchmarks/models/{model['id']}/hardware").json()
        assert all(one["points"] == [] for one in series["levels"])
        assert shell == []  # nvidia-smi was never asked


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
        "VALUES (2, 'done', 1.0, 'j', 70)"  # run 1 of before levels is deleted (test_db)
    )
    old.execute(
        "INSERT INTO benchmark_models "
        "(id, run_id, position, base_url, model, status, phase) "
        "VALUES (1, 2, 1, 'u', 'm1', 'done', '')"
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
        shown = await store.run(2)
        assert shown is not None
        [model] = shown["models"]
        assert model["facts"] is None and model["levels"][0]["hardware"] is None
        assert await store.samples(1) == []
    finally:
        await db.close()
