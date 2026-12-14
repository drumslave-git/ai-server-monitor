from __future__ import annotations

from datetime import timedelta
from pathlib import Path

import pytest
from pydantic import ValidationError

from ai_server_monitor import settings_store
from ai_server_monitor.config import (
    SECRET_MASK,
    Bootstrap,
    ChatSettings,
    JobsSettings,
    Settings,
    format_duration,
    parse_duration,
    settings_json_schema,
)
from ai_server_monitor.db import Database
from ai_server_monitor.settings_store import (
    KV_KEY,
    UPGRADES_KEY,
    SettingsStore,
    lenient_validate,
    merge_secrets,
)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("15s", timedelta(seconds=15)),
        ("5m", timedelta(minutes=5)),
        ("1h30m", timedelta(hours=1, minutes=30)),
        ("30d", timedelta(days=30)),
        ("500ms", timedelta(milliseconds=500)),
        ("2w", timedelta(weeks=2)),
        ("90", timedelta(seconds=90)),
        (45, timedelta(seconds=45)),
        (1.5, timedelta(seconds=1.5)),
        (timedelta(minutes=2), timedelta(minutes=2)),
    ],
)
def test_parse_duration(value: object, expected: timedelta) -> None:
    assert parse_duration(value) == expected


@pytest.mark.parametrize("value", ["", "5x", "m5", "5m garbage", True, None, [1]])
def test_parse_duration_invalid(value: object) -> None:
    with pytest.raises(ValueError):
        parse_duration(value)


@pytest.mark.parametrize(
    ("seconds", "text"),
    [(300, "5m"), (5400, "1h30m"), (0.5, "500ms"), (86400 * 30, "30d"), (0, "0s"), (61, "1m1s")],
)
def test_format_duration_roundtrip(seconds: float, text: str) -> None:
    assert format_duration(timedelta(seconds=seconds)) == text
    assert parse_duration(text) == timedelta(seconds=seconds)


def test_bootstrap_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ASM_DATA_DIR", "/srv/asm")
    monkeypatch.setenv("ASM_PORT", "9000")
    b = Bootstrap()
    assert b.db_path == Path("/srv/asm/monitor.db") and b.port == 9000
    assert b.host_root == Path("/host")


def test_defaults_and_json_shape() -> None:
    s = Settings()
    assert s.servers.servers == []
    assert (
        s.llm_config(s.llm).configured is False
    )  # nothing configured until the user does it in the UI
    data = s.public_dict()
    assert data["storage"]["retention"] == "30d"  # human durations, not ISO 8601
    assert data["general"]["language"] == "en" and data["general"]["docker_url"] == ""
    assert not {"report", "collectors"} & data.keys()


def test_root_font_size_is_16_pixels_and_any_positive_number() -> None:
    assert Settings().general.root_font_size == 16
    assert Settings().public_dict()["general"]["root_font_size"] == 16
    for good in (20, 17.5):
        settings = Settings.model_validate({"general": {"root_font_size": good}})
        assert settings.general.root_font_size == good
    for bad in (0, -14):
        with pytest.raises(ValidationError):
            Settings.model_validate({"general": {"root_font_size": bad}})


def test_secrets_masked_publicly_but_stored_in_clear() -> None:
    server = {"name": "a", "base_url": "http://a/v1", "api_key": "sk-1"}
    s = Settings(servers={"servers": [server]}, outputs={"telegram": {"token": ""}})
    assert s.public_dict()["servers"]["servers"][0]["api_key"] == SECRET_MASK
    assert s.public_dict()["outputs"]["telegram"]["token"] == ""  # unset stays empty
    assert s.storage_dict()["servers"]["servers"][0]["api_key"] == "sk-1"
    assert Settings.model_validate(s.storage_dict()) == s  # storage round-trips


def test_every_settings_section_says_what_it_is() -> None:
    """The line over a Settings section's form is its schema's description (Outputs: the bot's)."""
    schema = settings_json_schema()
    for name, prop in schema["properties"].items():
        if name == "outputs":
            continue
        section = schema["$defs"][prop["$ref"].rsplit("/", 1)[-1]]
        assert section.get("description"), name


def test_schema_has_help_text_and_widgets() -> None:
    schema = settings_json_schema()
    server = schema["$defs"]["LLMServer"]["properties"]
    assert "OpenAI-compatible" in server["base_url"]["description"]  # from attribute docstrings
    assert server["api_key"]["format"] == "password"
    assert server["timeout"]["format"] == "duration" and server["timeout"]["default"] == "3m"
    assert server["pause_during_benchmarks"]["default"] is False
    model = schema["$defs"]["ServerModel"]["properties"]
    assert {"name", "context_size", "reads_images", "structured_output"} <= model.keys()
    for role in ("MainLLMSettings", "WorkerLLMSettings", "DecisionLLMSettings"):
        props = schema["$defs"][role]["properties"]
        assert {"server", "model"} <= props.keys()  # a role picks a server and a model
        assert not {"base_url", "api_key", "context_size", "reads_images"} & props.keys()


def test_unknown_keys_rejected() -> None:
    with pytest.raises(ValidationError):
        Settings.model_validate({"llm": {"modle": "typo"}})


def test_merge_secrets_matches_list_items_by_name() -> None:
    current = {"servers": [{"name": "a", "api_key": "KA"}, {"name": "b", "api_key": "KB"}]}
    incoming = {"servers": [{"name": "b", "api_key": SECRET_MASK}, {"name": "c", "api_key": "KC"}]}
    assert merge_secrets(incoming, current) == {
        "servers": [{"name": "b", "api_key": "KB"}, {"name": "c", "api_key": "KC"}]
    }
    assert merge_secrets({"k": SECRET_MASK}, {}) == {"k": ""}  # mask without stored value


def test_lenient_validate_keeps_valid_parts() -> None:
    raw = Settings(llm={"model": "m1", "base_url": "http://x/v1"}).storage_dict()
    raw["llm"]["removed_in_new_version"] = 1
    raw["storage"]["retention"] = "garbage"
    settings, problems = lenient_validate(raw)
    assert settings.llm.model == "m1"  # untouched
    assert settings.storage.retention == timedelta(days=30)  # reset to default
    assert len(problems) == 2


def test_lenient_validate_drops_incomplete_list_item_not_everything() -> None:
    raw = Settings(llm={"model": "keep-me"}).storage_dict()
    raw["mcp"]["servers"] = [
        {"name": "", "url": ""},
        {"name": "ok", "url": "http://ha:8123/mcp"},
    ]
    del raw["mcp"]["servers"][0]["name"]  # missing required field
    settings, _ = lenient_validate(raw)
    assert settings.llm.model == "keep-me"
    assert [r.name for r in settings.mcp.servers] == ["ok"]


def test_a_run_stops_after_ten_silent_minutes_by_default_for_both_models() -> None:
    settings = Settings()
    assert settings.llm.no_progress_minutes == 10
    assert settings.worker.no_progress_minutes == 10
    with pytest.raises(ValidationError):
        Settings.model_validate({"llm": {"no_progress_minutes": 0}})


def test_no_step_count_and_no_total_time_limit_is_left_but_the_jobs_step_guard() -> None:
    """A chat run ends when the model goes silent or the owner presses Stop; only an unattended
    job keeps its step guard (Settings → Jobs → max steps)."""
    assert not {"max_steps", "worker_max_steps", "tool_timeout"} & set(ChatSettings.model_fields)
    assert set(ChatSettings.model_fields) == {"command_timeout"}
    assert set(JobsSettings.model_fields) == {"max_concurrent_runs", "max_steps"}


async def test_settings_rows_with_the_removed_limits_still_load_and_are_repaired(
    db: Database,
) -> None:
    raw = Settings().storage_dict()
    raw["chat"].update(max_steps=60, worker_max_steps=60, tool_timeout="1h")  # removed in 0.13
    raw["jobs"]["timeout"] = "15m"
    raw["llm"]["model"] = "kept"
    await db.kv_set("settings", raw)
    store = SettingsStore(db)
    settings = await store.load()
    assert settings.llm.model == "kept"
    assert settings.llm.no_progress_minutes == 10
    saved = await db.kv_get("settings")
    assert not {"max_steps", "worker_max_steps", "tool_timeout"} & set(saved["chat"])
    assert "timeout" not in saved["jobs"]
    assert (await store.load()).llm.model == "kept"  # the repaired row loads quietly


async def test_store_roundtrip_and_repair(db: Database) -> None:
    store = SettingsStore(db)
    assert await store.load() == Settings()  # first run
    server = {"name": "a", "base_url": "http://a/v1", "api_key": "k", "models": [{"name": "m2"}]}
    await store.save(Settings(servers={"servers": [server]}, llm={"server": "a", "model": "m2"}))
    loaded = await store.load()
    key = loaded.llm_config(loaded.llm).api_key.get_secret_value()
    assert loaded.llm.model == "m2" and key == "k"

    raw = await db.kv_get(KV_KEY)
    raw["storage"]["retention"] = "nope"  # e.g. written by an older/newer version
    await db.kv_set(KV_KEY, raw)
    repaired = await store.load()
    assert repaired.llm.model == "m2"
    backups = await db.fetchall("SELECT key FROM kv WHERE key LIKE 'settings.backup.%'")
    assert len(backups) == 1


async def test_old_default_upgrades_apply_once(db: Database) -> None:
    store = SettingsStore(db)
    # fresh install: nothing to upgrade, and a later deliberate old value is kept
    assert await store.load() == Settings()
    await store.save(Settings(llm={"max_output_tokens": 4096, "temperature": 0.2}))
    s = await SettingsStore(db).load()
    assert s.llm.max_output_tokens == 4096 and s.llm.temperature == 0.2

    # an installation from before the marker: dropped once, kept after the user sets it again
    await db.execute("DELETE FROM kv WHERE key = ?", (UPGRADES_KEY,))
    s = await SettingsStore(db).load()
    assert s.llm.max_output_tokens == Settings().llm.max_output_tokens
    await store.save(
        s.model_copy(update={"llm": s.llm.model_copy(update={"max_output_tokens": 4096})})
    )
    assert (await SettingsStore(db).load()).llm.max_output_tokens == 4096


async def test_a_new_old_default_entry_applies_once(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = SettingsStore(db)
    await store.save(Settings())
    await store.load()  # marker written for the current entries
    monkeypatch.setitem(settings_store.OLD_DEFAULTS, ("llm", "model"), "old-model")
    await db.kv_set(KV_KEY, {**Settings().storage_dict(), "llm": {"model": "old-model"}})
    await db.kv_set(UPGRADES_KEY, ["llm.max_output_tokens", "llm.temperature"])
    assert (await SettingsStore(db).load()).llm.model == Settings().llm.model
    await store.save(Settings(llm={"model": "old-model"}))
    assert (await SettingsStore(db).load()).llm.model == "old-model"


def test_scripts_section_defaults_and_secret_map() -> None:
    assert Settings().scripts.run_retention == timedelta(days=7)
    assert Settings().scripts.secrets == [] and Settings().scripts.secret_map() == {}
    s = Settings(
        scripts={
            "run_retention": "3d",
            "secrets": [
                {"name": " GITHUB_TOKEN ", "value": "ghp-abcdef"},
                {"name": "EMPTY", "value": ""},
            ],
        }
    )
    assert s.scripts.run_retention == timedelta(days=3)
    assert s.scripts.secret_map() == {"GITHUB_TOKEN": "ghp-abcdef"}  # trimmed name, empty left out
    assert s.public_dict()["scripts"]["secrets"][0]["value"] == SECRET_MASK
    assert s.public_dict()["scripts"]["secrets"][1]["value"] == ""
    assert s.storage_dict()["scripts"]["secrets"][0]["value"] == "ghp-abcdef"
    assert Settings.model_validate(s.storage_dict()) == s


def test_script_secrets_are_scrubbed_like_every_other_secret() -> None:
    from ai_server_monitor.agent.safety import Scrubber, secret_values

    s = Settings(scripts={"secrets": [{"name": "API_KEY", "value": "zz-long-secret-9"}]})
    assert "zz-long-secret-9" in secret_values(s)
    assert Scrubber(s).text("got zz-long-secret-9 back") == "got [redacted] back"


@pytest.mark.parametrize(
    "name", ["lower", "1ST", "BAD-NAME", "", "ASM_TOKEN", "PATH", "HOME", "DOCKER_HOST"]
)
def test_script_secret_names_must_be_usable_variables(name: str) -> None:
    with pytest.raises(ValidationError):
        Settings.model_validate({"scripts": {"secrets": [{"name": name, "value": "x"}]}})


def test_duplicate_script_secret_names_are_refused() -> None:
    with pytest.raises(ValidationError, match="duplicate secret names: A"):
        Settings.model_validate(
            {"scripts": {"secrets": [{"name": "A", "value": "1"}, {"name": "A", "value": "2"}]}}
        )


def test_merge_secrets_keeps_script_secrets_by_name() -> None:
    current = {"secrets": [{"name": "A", "value": "va-123456"}, {"name": "B", "value": "vb-1234"}]}
    incoming = {"secrets": [{"name": "B", "value": SECRET_MASK}, {"name": "C", "value": "new"}]}
    assert merge_secrets(incoming, current) == {
        "secrets": [{"name": "B", "value": "vb-1234"}, {"name": "C", "value": "new"}]
    }


def test_schema_renders_script_secrets_as_a_list_of_password_objects() -> None:
    defs = settings_json_schema()["$defs"]
    assert defs["ScriptSecret"]["properties"]["value"]["format"] == "password"
    props = defs["ScriptsSettings"]["properties"]
    assert props["secrets"]["type"] == "array" and props["run_retention"]["format"] == "duration"
    assert "environment variable" in defs["ScriptSecret"]["properties"]["name"]["description"]


async def test_the_old_docker_hub_login_moves_into_script_secrets_once(db: Database) -> None:
    stored = Settings().storage_dict()
    stored["general"] = {
        **stored["general"],
        "docker_hub_user": "  shelf-keeper ",
        "docker_hub_token": "tok-123",
    }
    await db.kv_set(KV_KEY, stored)
    loaded = await SettingsStore(db).load()
    assert loaded.scripts.secret_map() == {
        "DOCKER_HUB_USER": "shelf-keeper",
        "DOCKER_HUB_TOKEN": "tok-123",
    }
    assert not hasattr(loaded.general, "docker_hub_user")
    # reported in what was dropped, and gone from the stored general section
    data, dropped = settings_store.upgrade_stored(stored)
    assert any("docker_hub_user" in d and "DOCKER_HUB_USER" in d for d in dropped)
    assert any("docker_hub_token" in d for d in dropped)
    assert "docker_hub_user" not in data["general"]

    # only the one that was set moves; an empty one is just dropped
    only_token = {**stored, "general": {**stored["general"], "docker_hub_user": ""}}
    data, _ = settings_store.upgrade_stored(only_token)
    assert [s["name"] for s in data["scripts"]["secrets"]] == ["DOCKER_HUB_TOKEN"]

    # a secret the owner already has is not overwritten; stored settings without the keys load
    own = {**stored, "scripts": {"secrets": [{"name": "DOCKER_HUB_USER", "value": "mine"}]}}
    data, _ = settings_store.upgrade_stored(own)
    assert {s["name"]: s["value"] for s in data["scripts"]["secrets"]}["DOCKER_HUB_USER"] == "mine"
    await db.kv_set(KV_KEY, Settings().storage_dict())
    assert (await SettingsStore(db).load()).scripts.secret_map() == {}


def test_the_worker_and_decision_picks_say_what_empty_means() -> None:
    defs = settings_json_schema()["$defs"]
    for role, parent in (("WorkerLLMSettings", "main"), ("DecisionLLMSettings", "worker")):
        for field in ("server", "model"):
            text = defs[role]["properties"][field]["description"]
            assert "Empty =" in text and parent in text, (role, field, text)
    assert "Empty" not in defs["MainLLMSettings"]["properties"]["model"]["description"]


def test_a_renamed_list_item_keeps_nothing_of_the_entry_at_its_place() -> None:
    current = {"servers": [{"name": "a", "api_key": "KA"}, {"name": "b", "api_key": "KB"}]}
    incoming = {"servers": [{"name": "c", "api_key": SECRET_MASK}]}
    assert merge_secrets(incoming, current) == {"servers": [{"name": "c", "api_key": ""}]}
    # an item without a name is still matched by its place
    assert merge_secrets([{"k": SECRET_MASK}], [{"k": "x"}]) == [{"k": "x"}]
