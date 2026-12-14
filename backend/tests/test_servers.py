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

from ai_server_monitor.agent.models import NO_KEY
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
        values["worker"].update(enabled=True, server="gone")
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


# --------------------------------------------------------------------------- 0.22.0 review fixes

TWO = {
    "servers": {
        "servers": [
            {"name": "a", "base_url": STRATA, "api_key": "key-a"},
            {"name": "b", "base_url": OLLAMA, "api_key": "key-b"},
        ]
    }
}


def test_a_renamed_server_never_takes_the_key_of_the_one_at_its_place() -> None:
    current = Settings.model_validate(TWO)
    # a is deleted and b renamed to c: the form sends one entry, c, with the mask
    incoming = {"servers": {"servers": [{"name": "c", "base_url": OLLAMA, "api_key": "********"}]}}
    renamed = SettingsStore.apply_update(current, incoming)
    assert renamed.servers.server("c").api_key.get_secret_value() == ""  # type: ignore[union-attr]
    # a new name keeps only what the form sent
    sent = {"servers": {"servers": [{"name": "c", "base_url": OLLAMA, "api_key": "typed"}]}}
    kept = SettingsStore.apply_update(current, sent)
    assert kept.servers.server("c").api_key.get_secret_value() == "typed"  # type: ignore[union-attr]


def test_a_put_with_a_renamed_server_does_not_give_it_another_servers_key(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(app_with(bootstrap, Settings.model_validate(TWO))) as client:
        values = client.get("/api/settings").json()["values"]
        values["servers"]["servers"] = [{**values["servers"]["servers"][1], "name": "c"}]
        assert client.put("/api/settings", json=values).status_code == 200
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        assert ctx.settings.servers.server("c").api_key.get_secret_value() == ""


def llm_server_test(
    bootstrap: Bootstrap, settings: Settings, body: dict[str, Any], query: str = ""
) -> tuple[Any, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": [{"id": "m1"}, {"id": "m2"}]})

    app = create_app(bootstrap, llm_transport=httpx.MockTransport(answer), seed_settings=settings)
    with TestClient(app) as client:
        return client.post(f"/api/settings/test/llm_server{query}", json=body), seen


def test_the_server_test_route_uses_the_stored_key_for_a_masked_one_by_name(
    bootstrap: Bootstrap,
) -> None:
    body = {"name": "b", "base_url": OLLAMA, "api_key": "********"}
    response, seen = llm_server_test(bootstrap, Settings.model_validate(TWO), body)
    assert response.status_code == 200
    assert response.json()["ok"] and response.json()["details"] == {"models": ["m1", "m2"]}
    assert seen[0].headers["authorization"] == "Bearer key-b"


def test_the_server_test_route_does_not_borrow_a_key_by_index_for_a_new_name(
    bootstrap: Bootstrap,
) -> None:
    body = {"name": "renamed", "base_url": OLLAMA, "api_key": "********"}
    # `index` is what the form sent before 0.22.0 (the place of the row): a client that still
    # sends it gets no key of the server at that place
    response, seen = llm_server_test(bootstrap, Settings.model_validate(TWO), body, "?index=0")
    assert response.status_code == 200 and response.json()["ok"]
    assert seen[0].headers["authorization"] == f"Bearer {NO_KEY}"


def test_the_server_test_route_sends_no_key_for_an_unsaved_server(bootstrap: Bootstrap) -> None:
    body = {"name": "new", "base_url": OLLAMA, "api_key": "********"}
    response, seen = llm_server_test(bootstrap, Settings(), body)
    assert response.status_code == 200 and response.json()["ok"]
    assert seen[0].headers["authorization"] == f"Bearer {NO_KEY}"


def test_the_server_test_route_says_what_is_wrong_with_the_form(bootstrap: Bootstrap) -> None:
    response, seen = llm_server_test(bootstrap, Settings(), {"name": "x", "base_url": "nope"})
    assert response.status_code == 200 and not response.json()["ok"]
    assert response.json()["message"].startswith("Fix this first:") and not seen


def test_a_switched_off_worker_or_decision_model_does_not_block_a_save(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(app_with(bootstrap, Settings.model_validate(OLD))) as client:
        values = client.get("/api/settings").json()["values"]
        values["worker"].update(enabled=False, server="gone", model="x")
        values["decision"].update(enabled=False, server="strata", model="nope")
        assert client.put("/api/settings", json=values).status_code == 200
        values["worker"]["enabled"] = True
        refused = client.put("/api/settings", json=values)
        assert refused.status_code == 422
        assert [d["loc"] for d in refused.json()["detail"]] == [["worker", "server"]]


def test_a_database_from_before_0038_keeps_its_calls_without_a_server(
    bootstrap: Bootstrap,
) -> None:
    import sqlite3

    from ai_server_monitor.db import load_migrations

    bootstrap.data_dir.mkdir(parents=True)
    conn = sqlite3.connect(bootstrap.db_path)
    for version, _name, sql in load_migrations():
        if version < 38:  # the database as 0037 left it
            conn.executescript(sql)
    conn.execute("PRAGMA user_version = 37")
    conn.execute(
        "INSERT INTO llm_calls (ts, purpose, status, model) VALUES (1.0, 'chat', 'ok', 'old-m')"
    )
    conn.commit()
    conn.close()

    with TestClient(app_with(bootstrap, Settings())) as client:
        everything = client.get("/api/logs/llm").json()
        assert [(c["model"], c["server"]) for c in everything["items"]] == [("old-m", None)]
        assert client.get("/api/logs/llm", params={"server": "x"}).json()["items"] == []


# the migration's edge cases: what each does is the rule, and `moved` says what happened


def test_two_servers_on_one_url_with_different_keys_become_one_with_the_first_key() -> None:
    data = {
        "llm": {"base_url": STRATA, "api_key": "key-1", "model": "big", "context_size": 100},
        "worker": {
            "enabled": True,
            "base_url": STRATA,
            "api_key": "key-2",
            "model": "small",
            "context_size": 50,
        },
    }
    moved = llm_roles_to_servers(data)
    (server,) = data["servers"]["servers"]
    assert server["api_key"] == "key-1"  # the first model's key; the second is not kept
    assert [m["name"] for m in server["models"]] == ["big", "small"]
    assert moved == ["llm: strata / big", "worker: strata / small"]


def test_a_role_with_a_model_but_no_url_to_fall_back_to_keeps_its_model_without_a_server() -> None:
    data = {"llm": {"model": "x"}, "worker": {"enabled": True, "model": "small"}}
    moved = llm_roles_to_servers(data)
    assert data["servers"]["servers"] == []
    assert moved == []  # no server to name
    # the model stays where it was typed; the empty server is what a save then asks for
    assert "server" not in data["worker"] and data["worker"]["model"] == "small"
    assert Settings.model_validate(data).worker.model == "small"


def test_a_judge_on_the_url_of_a_server_with_another_key_uses_that_server() -> None:
    data = {
        "worker": {"enabled": True, "base_url": OLLAMA, "api_key": "key-w", "model": "w"},
        "benchmark": {
            "judge_base_url": OLLAMA,
            "judge_api_key": "key-j",
            "judge_model": "j",
        },
    }
    moved = llm_roles_to_servers(data)
    (server,) = data["servers"]["servers"]
    assert server["api_key"] == "key-w"  # the judge's own key is dropped
    assert data["benchmark"]["judge_server"] == server["name"]
    assert moved == ["worker: ollama / w", "benchmark judge: ollama / j"]
