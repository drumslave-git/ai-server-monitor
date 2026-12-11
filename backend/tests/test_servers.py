"""0.22.0: the LLM server list. The main, worker and decision models and the benchmark judge pick
a server and one of its models; settings of the old shape (each model with its own URL and key)
move into the list on load."""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from ai_server_monitor.config import (
    Bootstrap,
    LLMServer,
    LLMSettings,
    ServersSettings,
    Settings,
    _server_name,
    has_old_llm_fields,
    llm_roles_to_servers,
)
from ai_server_monitor.conntest import check_llm_server
from ai_server_monitor.db import Database
from ai_server_monitor.main import create_app
from ai_server_monitor.settings_store import KV_KEY, SettingsStore, upgrade_stored

STRATA = "https://strata.example.test/v1"
OLLAMA = "http://ollama.example.test:11434/v1"

# the shape of the live settings before 0.22.0, with fake keys
OLD: dict[str, Any] = {
    "llm": {
        "base_url": STRATA,
        "api_key": "sk-fake-strata",
        "model": "qwen4-35b-a3b-balanced",
        "context_size": 200000,
        "reads_images": True,
        "structured_output": "json_schema",
        "timeout": "5m",
        "max_retries": 3,
        "temperature": 0.6,
    },
    "worker": {
        "enabled": False,
        "base_url": OLLAMA,
        "api_key": "",
        "model": "deepseek-v4-pro-qwen3.5-9b-mtp:Q4_K_M-fixed",
        "context_size": 200000,
    },
    "decision": {"enabled": False, "base_url": "", "api_key": "", "model": ""},
    "benchmark": {
        "judge_base_url": OLLAMA,
        "judge_api_key": "",
        "judge_model": "qwen3.8:27b",
        "pass_score": 70,
    },
}


def test_the_old_shape_is_recognised_and_the_new_one_is_not() -> None:
    assert has_old_llm_fields(OLD)
    assert has_old_llm_fields({"benchmark": {"judge_base_url": ""}})
    assert not has_old_llm_fields({"llm": {"server": "a", "model": "m"}})
    assert not has_old_llm_fields(Settings().storage_dict())


def test_every_url_becomes_one_server_named_after_its_host_and_the_roles_pick_it() -> None:
    data = copy.deepcopy(OLD)
    moved = llm_roles_to_servers(data)
    assert moved == [
        "llm: strata / qwen4-35b-a3b-balanced",
        "worker: ollama / deepseek-v4-pro-qwen3.5-9b-mtp:Q4_K_M-fixed",
        "benchmark judge: ollama / qwen3.8:27b",
    ]
    settings = Settings.model_validate(data)
    strata, ollama = settings.servers.servers
    assert (strata.name, str(strata.base_url), strata.api_key.get_secret_value()) == (
        "strata",
        STRATA,
        "sk-fake-strata",
    )
    assert strata.timeout.total_seconds() == 300 and strata.max_retries == 3
    assert strata.pause_during_benchmarks and ollama.pause_during_benchmarks
    main = strata.model("qwen4-35b-a3b-balanced")
    assert main is not None
    assert (main.context_size, main.reads_images, main.structured_output) == (
        200000,
        True,
        "json_schema",
    )
    assert [m.name for m in ollama.models] == [
        "deepseek-v4-pro-qwen3.5-9b-mtp:Q4_K_M-fixed",
        "qwen3.8:27b",
    ]
    assert ollama.models[0].context_size == 200000
    # the judge was called with the main model's structured-output setting
    assert ollama.models[1].structured_output == "json_schema"
    assert (settings.llm.server, settings.llm.model) == ("strata", "qwen4-35b-a3b-balanced")
    assert settings.llm.temperature == 0.6
    assert (settings.worker.server, settings.worker.enabled) == ("ollama", False)
    # the decision model had nothing of its own: it stays empty, its fallback decides
    assert (settings.decision.server, settings.decision.model) == ("", "")
    assert (settings.benchmark.judge_server, settings.benchmark.judge_model) == (
        "ollama",
        "qwen3.8:27b",
    )
    assert settings.benchmark.pass_score == 70


def test_settings_of_the_old_shape_load_as_the_new_one_without_touching_the_input() -> None:
    raw = copy.deepcopy(OLD)
    settings = Settings.model_validate(raw)
    assert raw == OLD
    assert [s.name for s in settings.servers.servers] == ["strata", "ollama"]


def test_an_empty_url_is_the_one_it_fell_back_to() -> None:
    data = {
        "llm": {"base_url": STRATA, "model": "big", "context_size": 1000},
        "worker": {"enabled": True, "base_url": "", "model": "small", "context_size": 500},
        "decision": {"enabled": True, "base_url": "", "model": "tiny"},
        "benchmark": {"judge_base_url": "", "judge_model": "judge"},
    }
    settings = Settings.model_validate(data)
    (server,) = settings.servers.servers
    assert [m.name for m in server.models] == ["big", "small", "tiny", "judge"]
    assert {settings.worker.server, settings.decision.server} == {"strata"}
    assert settings.benchmark.judge_server == "strata"


@pytest.mark.parametrize(
    ("url", "taken", "name"),
    [
        ("https://strata.example.test/v1", set(), "strata"),
        ("http://ollama:11434/v1", set(), "ollama"),
        ("http://192.168.1.5:8080/v1", set(), "192.168.1.5"),
        ("https://api.example.test/v1", {"api"}, "api-2"),
        ("https://api.example.test/v1", {"api", "api-2"}, "api-3"),
    ],
)
def test_a_migrated_server_is_named_after_the_first_label_of_its_host(
    url: str, taken: set[str], name: str
) -> None:
    assert _server_name(url, taken) == name


def test_the_upgrade_says_what_moved_and_a_store_keeps_a_backup(tmp_path: Path) -> None:
    upgraded, dropped = upgrade_stored(OLD)
    assert "llm: strata / qwen4-35b-a3b-balanced (moved to the server list)" in dropped
    assert "base_url" not in upgraded["llm"]

    async def run() -> tuple[Settings, Any, list[str]]:
        db = Database(tmp_path / "s.db")
        await db.connect()
        try:
            await db.kv_set(KV_KEY, OLD)
            settings = await SettingsStore(db).load()
            saved = await db.kv_get(KV_KEY)
            rows = await db.fetchall(
                "SELECT key, value FROM kv WHERE key LIKE ?", (f"{KV_KEY}.backup.%",)
            )
            return settings, saved, [json.loads(r["value"]) for r in rows]
        finally:
            await db.close()

    settings, saved, backups = asyncio.run(run())
    assert settings.llm.server == "strata"
    assert not has_old_llm_fields(saved)
    # the backup is the settings as they were, keys and all
    assert backups == [OLD]


def test_resolve_joins_the_role_with_its_server_and_model() -> None:
    settings = Settings.model_validate(OLD)
    main = settings.llm_config(settings.llm)
    assert isinstance(main, LLMSettings)
    assert (main.server, main.base_url, main.model) == (
        "strata",
        STRATA,
        "qwen4-35b-a3b-balanced",
    )
    assert main.api_key.get_secret_value() == "sk-fake-strata"
    assert (main.context_size, main.reads_images, main.max_retries) == (200000, True, 3)
    assert main.temperature == 0.6
    # a server not in the list is not configured; a model not on the server has no size
    assert not settings.resolve(settings.llm, "nowhere", "m").configured
    unknown = settings.resolve(settings.llm, "strata", "other")
    assert unknown.base_url == STRATA and unknown.context_size is None


def test_server_by_url_ignores_a_trailing_slash() -> None:
    settings = Settings.model_validate(OLD)
    found = settings.server_by_url(OLLAMA + "/")
    assert found is not None and found.name == "ollama"
    assert settings.server_by_url("http://elsewhere.test/v1") is None


def test_for_model_puts_the_model_alone_on_its_server() -> None:
    settings = Settings.model_validate(OLD)
    cfg = settings.llm_config(settings.llm)
    alone = Settings.for_model(cfg)
    assert [s.name for s in alone.servers.servers] == ["strata"]
    again = alone.llm_config(alone.llm)
    assert again.model_dump() == cfg.model_dump()
    assert not alone.worker.enabled and not alone.decision.model


def test_server_names_and_model_names_are_unique() -> None:
    with pytest.raises(ValidationError, match="duplicate server names: a"):
        ServersSettings.model_validate(
            {
                "servers": [
                    {"name": "a", "base_url": STRATA},
                    {"name": "A", "base_url": OLLAMA},
                ]
            }
        )
    with pytest.raises(ValidationError, match="duplicate models: m"):
        LLMServer.model_validate(
            {"name": "a", "base_url": STRATA, "models": [{"name": "m"}, {"name": "m"}]}
        )


# --------------------------------------------------------------------------- the API


def app_with(bootstrap: Bootstrap, settings: Settings) -> Any:
    return create_app(
        bootstrap,
        llm_transport=httpx.MockTransport(lambda r: httpx.Response(500)),
        seed_settings=settings,
    )


def test_a_save_that_picks_what_is_not_there_is_refused_at_the_pick(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap, Settings.model_validate(OLD))) as client:
        values = client.get("/api/settings").json()["values"]
        assert [s["name"] for s in values["servers"]["servers"]] == ["strata", "ollama"]
        assert values["servers"]["servers"][0]["api_key"] == "********"
        values["worker"]["server"] = "gone"
        values["decision"].update(enabled=True, server="strata", model="nope")
        values["benchmark"]["judge_server"] = ""
        refused = client.put("/api/settings", json=values)
        assert refused.status_code == 422
        assert [(d["loc"], d["msg"]) for d in refused.json()["detail"]] == [
            (["worker", "server"], "No server 'gone' in LLM servers."),
            (["decision", "model"], "Add nope to the models of strata first."),
            (["benchmark", "judge_server"], "Pick the server of this model."),
        ]


def test_a_save_keeps_the_masked_key_of_a_server(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap, Settings.model_validate(OLD))) as client:
        values = client.get("/api/settings").json()["values"]
        values["servers"]["servers"][0]["max_retries"] = 4
        assert client.put("/api/settings", json=values).status_code == 200
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        strata = ctx.settings.servers.server("strata")
        assert strata.max_retries == 4
        assert strata.api_key.get_secret_value() == "sk-fake-strata"


async def test_the_server_test_lists_its_models_with_the_key() -> None:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": [{"id": "a"}, {"id": "b"}]})

    server = LLMServer(name="s", base_url=STRATA, api_key="sk-x")
    result = await check_llm_server(server, httpx.MockTransport(answer))
    assert result.ok and result.details == {"models": ["a", "b"]}
    assert str(seen[0].url) == f"{STRATA}/models"
    assert seen[0].headers["authorization"] == "Bearer sk-x"


@pytest.mark.parametrize(
    ("status", "words"),
    [(401, "HTTP 401 to GET /models. Check the API key."), (500, "HTTP 500 to GET /models.")],
)
async def test_the_server_test_says_why_it_failed(status: int, words: str) -> None:
    server = LLMServer(name="s", base_url=STRATA)
    result = await check_llm_server(server, httpx.MockTransport(lambda r: httpx.Response(status)))
    assert not result.ok and words in result.message


async def test_the_server_test_fails_when_nothing_is_listed() -> None:
    server = LLMServer(name="s", base_url=STRATA)
    result = await check_llm_server(
        server, httpx.MockTransport(lambda r: httpx.Response(200, json={"data": []}))
    )
    assert not result.ok and result.details == {"models": []}
