"""The Decision model (Settings → Decision model): an optional third model for the short internal
yes/no and pick-one calls (domain selection, read/write marks, tool sorting). Empty = the worker
model makes them with its own configuration; it never runs chat turns, `ask_owner` or filing."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent.models import ModelHub, decision_config, worker_config
from ai_server_monitor.config import (
    Bootstrap,
    DecisionLLMSettings,
    LLMSettings,
    ServerModel,
    Settings,
)
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .mcp_fake import FakeMcp
from .test_chat import FakeLLM, final, make_app, say
from .test_check_model import run_test
from .test_mcp_chat import start_app
from .test_mcp_jobs import JOB, client, sorted_app
from .test_mcp_turns import mcp_llm, settings

WORKER_URL = "http://worker.test/v1"


def _llm(**over: Any) -> dict[str, Any]:
    return {
        "base_url": LLM_URL,
        "context_size": CTX,
        "model": "fake",
        "api_key": "main-key",
        "max_retries": 0,
        **over,
    }


# --------------------------------------------------------------------------- the settings


def test_an_empty_decision_model_is_the_workers_configuration() -> None:
    plain = Settings(llm=_llm())
    assert decision_config(plain) == worker_config(plain) == plain.llm_config(plain.llm)
    with_worker = Settings(
        llm=_llm(), worker={"enabled": True, "model": "small", "temperature": 0.1}
    )
    assert decision_config(with_worker) == worker_config(with_worker)
    assert decision_config(with_worker).model == "small"
    assert decision_config(with_worker).base_url == LLM_URL


def test_a_decision_model_takes_the_workers_server_when_it_names_none() -> None:
    settings = Settings(
        llm=_llm(),
        worker={
            "enabled": True,
            "model": "small",
            "base_url": WORKER_URL,
            "api_key": "worker-key",
            "context_size": CTX,
        },
        decision={"enabled": True, "model": "tiny", "temperature": 0.0, "context_size": 2048},
    )
    cfg = decision_config(settings)
    assert (cfg.model, cfg.base_url, cfg.temperature, cfg.context_size) == (
        "tiny",
        WORKER_URL,
        0.0,
        2048,
    )
    assert cfg.api_key.get_secret_value() == "worker-key"
    # a worker without a model of its own passes the main model's server on
    no_worker = Settings(llm=_llm(), decision={"enabled": True, "model": "tiny"})
    cfg = decision_config(no_worker)
    assert (cfg.base_url, cfg.api_key.get_secret_value()) == (LLM_URL, "main-key")


def test_a_decision_model_with_its_own_server_keeps_it() -> None:
    settings = Settings(
        llm=_llm(),
        worker={
            "enabled": True,
            "model": "small",
            "base_url": WORKER_URL,
            "api_key": "worker-key",
            "context_size": CTX,
        },
        decision={
            "enabled": True,
            "model": "tiny",
            "base_url": "http://own.test/v1",
            "api_key": "own-key",
        },
    )
    cfg = decision_config(settings)
    assert (cfg.base_url, cfg.api_key.get_secret_value()) == ("http://own.test/v1", "own-key")


def test_settings_without_the_decision_section_still_load() -> None:
    old = {"llm": _llm(), "worker": {"enabled": True, "model": "small", "context_size": CTX}}
    settings = Settings.model_validate(old)
    assert isinstance(settings.decision, DecisionLLMSettings)
    assert settings.decision.model == "" and settings.decision.server == ""


def test_the_settings_document_has_the_section_and_old_rows_save_back(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        doc = client.get("/api/settings").json()
        assert doc["sections"]["decision"] == "Decision model"
        assert doc["values"]["decision"]["model"] == ""
        values = doc["values"]
        del values["decision"]  # a client that predates the section
        assert client.put("/api/settings", json=values).status_code == 200
        assert client.get("/api/settings").json()["values"]["decision"]["model"] == ""
        values["decision"] = {"enabled": True, "model": "tiny"}
        # a pick names one of its server's models (here the main model's server, inherited)
        refused = client.put("/api/settings", json=values)
        assert refused.status_code == 422
        assert refused.json()["detail"][0]["loc"] == ["decision", "model"]
        values["servers"]["servers"][0]["models"].append({"name": "tiny"})
        assert client.put("/api/settings", json=values).status_code == 200
        assert client.get("/api/settings").json()["values"]["decision"]["model"] == "tiny"


# --------------------------------------------------------------------------- the hub


async def test_the_hub_gives_an_empty_decision_profile_the_workers_objects() -> None:
    for worker in ({}, {"model": "small", "context_size": CTX}):
        hub = ModelHub(Settings(llm=_llm(), worker=worker))
        try:
            assert hub.model("decision") is hub.model("worker")
            assert hub.config("decision") is hub.config("worker")
            assert hub.name("decision") == hub.name("worker")
            assert hub.configured("decision") == hub.configured("worker")
            assert hub.settings("decision") == hub.settings("worker")
            assert hub.context_window("decision") == hub.context_window("worker")
        finally:
            await hub.aclose()


async def test_a_decision_model_is_its_own_model_with_its_own_settings() -> None:
    hub = ModelHub(
        Settings(
            llm=_llm(),
            worker={"enabled": True, "model": "small", "context_size": CTX},
            decision={"enabled": True, "model": "tiny", "temperature": 0.0, "context_size": 2048},
        )
    )
    try:
        assert hub.model("decision") is not hub.model("worker")
        assert hub.model("decision").model_name == "tiny"
        assert [hub.name(p) for p in ("main", "worker", "decision")] == ["fake", "small", "tiny"]
        assert hub.config("decision").context_size == 2048
        assert hub.settings("decision")["temperature"] == 0.0
        assert hub.settings("worker").get("temperature") != 0.0
        assert hub.context_window("decision") == 2048
    finally:
        await hub.aclose()


# --------------------------------------------------------------------------- the switches


def test_the_switches_are_off_by_default_and_a_stored_file_without_them_loads_off() -> None:
    fresh = Settings(llm=_llm())
    assert fresh.worker.enabled is False and fresh.decision.enabled is False
    old = Settings.model_validate(
        {
            "llm": _llm(),
            "worker": {"model": "small", "context_size": CTX},
            "decision": {"model": "t"},
        }
    )
    assert old.worker.enabled is False and old.decision.enabled is False
    main = old.llm_config(old.llm)
    assert worker_config(old) == main and decision_config(old) == main


def test_a_switch_that_is_off_hands_the_work_to_the_fallback_even_with_a_model_set() -> None:
    worker = {"model": "small", "context_size": CTX}
    decision = {"model": "tiny"}
    both_off = Settings(llm=_llm(), worker=worker, decision=decision)
    main = both_off.llm_config(both_off.llm)
    assert worker_config(both_off) == main
    assert decision_config(both_off) == main
    worker_on = Settings(llm=_llm(), worker={**worker, "enabled": True}, decision=decision)
    assert worker_config(worker_on).model == "small"
    assert decision_config(worker_on) == worker_config(worker_on)  # decision off: the worker's
    decision_on = Settings(llm=_llm(), worker=worker, decision={**decision, "enabled": True})
    assert worker_config(decision_on) == decision_on.llm_config(decision_on.llm)
    cfg = decision_config(decision_on)  # worker off: the decision model falls through to main
    assert (cfg.model, cfg.base_url) == ("tiny", LLM_URL)
    # a switch that is on with no model is no model
    empty = Settings(llm=_llm(), worker={"enabled": True}, decision={"enabled": True})
    main = empty.llm_config(empty.llm)
    assert worker_config(empty) == main and decision_config(empty) == main


async def test_the_hub_follows_the_switches() -> None:
    off = ModelHub(
        Settings(
            llm=_llm(),
            worker={"model": "small", "context_size": CTX},
            decision={"model": "tiny", "context_size": 2048},
        )
    )
    on = ModelHub(
        Settings(
            llm=_llm(),
            worker={"enabled": True, "model": "small", "context_size": CTX},
            decision={"model": "tiny", "context_size": 2048},
        )
    )
    try:
        assert [off.name(p) for p in ("main", "worker", "decision")] == ["fake"] * 3
        assert off.model("decision") is off.model("worker")
        assert [on.name(p) for p in ("main", "worker", "decision")] == ["fake", "small", "small"]
        assert on.model("decision") is on.model("worker")
    finally:
        await off.aclose()
        await on.aclose()


def test_the_settings_api_round_trips_the_switches(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        values = client.get("/api/settings").json()["values"]
        assert values["worker"]["enabled"] is False and values["decision"]["enabled"] is False
        assert _save(client, worker={"enabled": True}).status_code == 200
        values = client.get("/api/settings").json()["values"]
        assert values["worker"]["enabled"] is True and values["decision"]["enabled"] is False
        assert (
            _save(client, decision={"enabled": True}, worker={"enabled": False}).status_code == 200
        )
        values = client.get("/api/settings").json()["values"]
        assert values["worker"]["enabled"] is False and values["decision"]["enabled"] is True


# --------------------------------------------------------------------------- the context size


def _save(client: TestClient, **sections: dict[str, Any]) -> Any:
    values = client.get("/api/settings").json()["values"]
    for name, update in sections.items():
        values[name].update(update)
    return client.put("/api/settings", json=values)


def _sized(client: TestClient, **sizes: int | None) -> dict[str, Any]:
    """The saved settings with the server's models as `sizes` says ({model: context size})."""
    values = client.get("/api/settings").json()["values"]
    server = values["servers"]["servers"][0]
    server["models"] = [{"name": n, "context_size": size} for n, size in sizes.items()]
    return values


def _problems(response: Any) -> list[list[str]]:
    return [p["loc"] for p in response.json()["detail"]]


def test_a_save_asks_a_size_of_the_main_model_and_of_an_own_worker_not_of_the_decision_model(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        values = _sized(client, fake=CTX, m=None, small=None, tiny=None)
        values["llm"]["model"] = "m"
        refused = client.put("/api/settings", json=values)
        assert refused.status_code == 422 and _problems(refused) == [["llm", "model"]]
        # a worker with a model of its own needs its own size; one without a model does not
        values["llm"]["model"] = "fake"
        values["worker"].update(enabled=True, model="small")
        own = client.put("/api/settings", json=values)
        assert own.status_code == 422 and _problems(own) == [["worker", "model"]]
        values["llm"]["model"] = "m"
        both = client.put("/api/settings", json=values)
        assert _problems(both) == [["llm", "model"], ["worker", "model"]]
        values["llm"]["model"] = "fake"
        values["worker"]["model"] = ""
        assert client.put("/api/settings", json=values).status_code == 200
        values = _sized(client, fake=CTX, small=4096, tiny=None)
        values["worker"].update(enabled=True, model="small")
        assert client.put("/api/settings", json=values).status_code == 200
        # the decision model needs none, with a model of its own or without
        values["decision"].update(enabled=True, model="tiny")
        decision = client.put("/api/settings", json=values)
        assert decision.status_code == 200, decision.text
        values["decision"]["model"] = ""
        assert client.put("/api/settings", json=values).status_code == 200


def test_a_worker_that_is_off_needs_no_size(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        values = _sized(client, fake=CTX, small=None)
        values["worker"].update(enabled=False, model="small")
        off = client.put("/api/settings", json=values)
        assert off.status_code == 200, off.text
        values["worker"]["enabled"] = True
        on = client.put("/api/settings", json=values)
        assert on.status_code == 422 and _problems(on) == [["worker", "model"]]


def test_the_decision_model_is_configured_without_a_size_and_the_others_are_not() -> None:
    hub = ModelHub(
        Settings(
            llm=_llm(context_size=None),
            worker={"enabled": True, "model": "small"},
            decision={"enabled": True, "model": "tiny"},
        )
    )
    assert hub.configured("decision") and not hub.configured("main")
    assert not hub.configured("worker")


# --------------------------------------------------------------------------- the endpoints


class Spy(FakeLLM):
    """FakeLLM that records where each request went (host and key)."""

    def __init__(self, *script: Any):
        super().__init__(*script)
        self.targets: list[tuple[str, str]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.targets.append((request.url.host, request.headers.get("authorization", "")))
        return super().handler(request)


def decision_word(body: dict[str, Any]) -> str:
    match = re.search(r"The word is (check-[0-9a-f]+)", json.dumps(body["messages"]))
    assert match, body
    return match[1]


def test_the_test_of_an_empty_decision_model_says_the_worker_makes_the_calls(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap, FakeLLM())) as client:
        got = client.post("/api/settings/test-llm?profile=decision", json={"model": ""}).json()
    assert got == {
        "ok": False,
        "error": "No decision model set: the worker model makes these calls.",
    }


def test_the_decision_test_is_one_structured_answer_from_the_inherited_endpoint(
    bootstrap: Bootstrap,
) -> None:
    llm = Spy(lambda body: final(body, {"word": decision_word(body)}))
    app = make_app(
        bootstrap,
        llm,
        worker={
            "enabled": True,
            "model": "small",
            "base_url": WORKER_URL,
            "api_key": "wk",
            "context_size": CTX,
        },
    )
    with TestClient(app) as client:
        result = client.post(
            "/api/settings/test-llm?profile=decision", json={"model": "tiny"}
        ).json()
    assert result["ok"] is True and result["tool_call"] is False, result
    assert result["reply"].startswith("check-")
    assert result["structured_output"] == {"ok": True, "text": "structured output OK (JSON schema)"}
    [request] = llm.requests  # no bash round trip, nothing else
    assert request["model"] == "tiny" and "tools" not in request
    assert request["response_format"]["type"] == "json_schema"
    assert ("worker.test", "Bearer wk") in llm.targets
    assert all(host == "worker.test" for host, _ in llm.targets)


def test_test_connection_tests_the_forms_model_while_its_switch_is_off(
    bootstrap: Bootstrap,
) -> None:
    # nothing is stored as on: both switches are off, and the form's model is still the one tried
    llm = Spy(
        lambda body: final(body, {"word": decision_word(body)}),
    )
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        result = client.post(
            "/api/settings/test-llm?profile=decision", json={"enabled": False, "model": "tiny"}
        ).json()
        assert result["ok"] is True, result
        assert llm.requests[0]["model"] == "tiny"
        # no model typed: still the same refusal as before
        assert client.post(
            "/api/settings/test-llm?profile=worker", json={"enabled": False, "model": ""}
        ).json() == {"ok": False, "error": "No worker model set: sub-tasks use the main model."}


def test_the_decision_test_honours_structured_output_tool_call(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(lambda body: final(body, {"word": decision_word(body)}))
    with TestClient(make_app(bootstrap, llm)) as client:
        result = run_test(client, "decision", model="tiny", structured_output="tool_call")
    assert result["ok"] is True
    assert [t["function"]["name"] for t in llm.requests[0]["tools"]] == ["final_result"]
    assert "(tool call)" in result["structured_output"]["text"]


def test_the_decision_test_fails_when_the_structured_answer_does(bootstrap: Bootstrap) -> None:
    class Rejecting(FakeLLM):
        def handler(self, request: httpx.Request) -> httpx.Response:
            if request.method == "POST":
                return httpx.Response(400, json={"error": {"message": "no response_format"}})
            return super().handler(request)

    with TestClient(make_app(bootstrap, Rejecting())) as client:
        result = run_test(client, "decision", model="tiny")
    assert result["ok"] is False and "structured output failed (JSON schema)" in result["error"]
    assert '"Structured output" to tool_call' in result["error"]


def test_the_decision_test_reports_a_model_the_endpoint_lacks(bootstrap: Bootstrap) -> None:
    class Lists(FakeLLM):
        def handler(self, request: httpx.Request) -> httpx.Response:
            if request.method == "GET":
                return httpx.Response(
                    200, json={"object": "list", "data": [{"id": "other", "object": "model"}]}
                )
            return super().handler(request)

    with TestClient(make_app(bootstrap, Lists())) as client:
        result = run_test(client, "decision", model="tiny")
    assert result["ok"] is False and "no model named 'tiny'" in result["error"]


# --------------------------------------------------------------------------- the call sites


ANSWER = "Check it:\n\n```bash\nuptime\n```"


def _turn(client: TestClient) -> dict[str, Any]:
    response = client.post("/api/chat", json={"message": "load?"})
    assert response.status_code == 200
    session_id = next(
        json.loads(line[5:])["session_id"]
        for line in response.text.splitlines()
        if line.startswith("data:") and '"session_id"' in line
    )
    return client.get(f"/api/chat/sessions/{session_id}").json()["messages"][-1]


@pytest.mark.parametrize(
    ("worker", "decision", "marked_by"),
    [
        ({}, {}, "fake"),  # nothing set: as before, one model does everything
        (
            {"enabled": True, "model": "small", "context_size": CTX},
            {},
            "small",
        ),  # the worker makes the calls the main model made
        (
            {"enabled": True, "model": "small", "context_size": CTX},
            {"enabled": True, "model": "tiny"},
            "tiny",
        ),
        # switches off: the models are set and unused
        ({"model": "small", "context_size": CTX}, {"model": "tiny"}, "fake"),
        (
            {"enabled": True, "model": "small", "context_size": CTX},
            {"model": "tiny"},
            "small",
        ),
    ],
)
def test_the_command_marks_are_made_by_the_decision_model(
    bootstrap: Bootstrap, worker: dict[str, Any], decision: dict[str, Any], marked_by: str
) -> None:
    llm = FakeLLM(say(ANSWER), lambda body: final(body, {"kinds": ["read-only"]}))
    settings = Settings.model_validate({"llm": _llm(), "worker": worker, "decision": decision})
    app = create_app(
        bootstrap, llm_transport=httpx.MockTransport(llm.handler), seed_settings=settings
    )
    with TestClient(app) as client:
        stored = _turn(client)
    chat, marks = llm.requests
    assert chat["model"] == "fake"  # the answer itself stays with the main model
    assert marks["model"] == marked_by
    assert "# [read-only]\nuptime" in stored["content"]


def test_the_chat_title_stays_with_the_main_model(bootstrap: Bootstrap) -> None:
    llm = FakeLLM(say("Hello."))
    llm.title_reply = "A title"
    settings = Settings.model_validate(
        {
            "llm": _llm(),
            "worker": {"enabled": True, "model": "small", "context_size": CTX},
            "decision": {"enabled": True, "model": "tiny"},
        }
    )
    app = create_app(
        bootstrap, llm_transport=httpx.MockTransport(llm.handler), seed_settings=settings
    )
    with TestClient(app) as client:
        client.post("/api/chat", json={"message": "hi"})
    assert [r["model"] for r in llm.title_requests] == ["fake"]


@pytest.fixture
async def fake46() -> AsyncIterator[FakeMcp]:
    server = FakeMcp("streamable_http", extra_tools=40)
    await server.start()
    yield server
    await server.stop()


def with_models(url: str, worker: dict[str, Any], decision: dict[str, Any]) -> Settings:
    """`settings(url)` with the worker and decision roles as given; a role's model is added to
    the one server (with its `context_size`, if any)."""
    out = settings(url)
    server = out.servers.servers[0]
    for section, role in (("worker", dict(worker)), ("decision", dict(decision))):
        size = role.pop("context_size", None)
        if role.get("model"):
            server.models.append(ServerModel(name=role["model"], context_size=size))
            role["server"] = server.name
        setattr(out, section, type(getattr(out, section)).model_validate(role))
    return out


ON = {"enabled": True}
MODELS = [
    ({}, {}, "fake"),
    ({**ON, "model": "small", "context_size": CTX}, {}, "small"),
    ({**ON, "model": "small", "context_size": CTX}, {**ON, "model": "tiny"}, "tiny"),
    # switches off: the models are set and unused
    ({"model": "small", "context_size": CTX}, {"model": "tiny"}, "fake"),
    ({**ON, "model": "small", "context_size": CTX}, {"model": "tiny"}, "small"),
]


@pytest.mark.parametrize(("worker", "decision", "decided_by"), MODELS)
async def test_tool_sorting_and_domain_selection_use_the_decision_model(
    tmp_path: Path,
    fake46: FakeMcp,
    worker: dict[str, Any],
    decision: dict[str, Any],
    decided_by: str,
) -> None:
    llm = mcp_llm(say("It is warm."), picks=["climate"])
    async for app in start_app(tmp_path, llm, with_models(fake46.url, worker, decision)):
        events = [e async for e in app.chat.run("how warm is the kitchen?")]
        assert events[-1]["type"] == "done"
        assert llm.sort_requests and {r["model"] for r in llm.sort_requests} == {decided_by}
        assert [r["model"] for r in llm.classify_requests] == [decided_by]
        assert llm.requests[0]["model"] == "fake"  # the turn itself: the main model


async def test_the_sort_endpoint_and_the_job_form_classify_use_the_decision_model(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    llm = mcp_llm(picks=["climate"])
    async for app in start_app(
        tmp_path,
        llm,
        with_models(
            fake46.url, {**ON, "model": "small", "context_size": CTX}, {**ON, "model": "tiny"}
        ),
    ):
        async with client(app) as http:
            r = await http.post("/api/mcp/sort", json={})
            assert r.status_code == 200 and r.json()["error"] is None
            assert llm.sort_requests and {q["model"] for q in llm.sort_requests} == {"tiny"}
            r = await http.post("/api/jobs/classify-domains", json={"prompt": JOB["prompt"]})
            assert r.json() == {"domains": ["climate"]}
            assert [q["model"] for q in llm.classify_requests] == ["tiny"]


async def test_the_form_classify_falls_back_to_the_worker_model(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    llm = mcp_llm(picks=["climate"])
    async for app in start_app(
        tmp_path, llm, with_models(fake46.url, {**ON, "model": "small", "context_size": CTX}, {})
    ):
        await sorted_app(app)
        async with client(app) as http:
            r = await http.post("/api/jobs/classify-domains", json={"prompt": JOB["prompt"]})
            assert r.json() == {"domains": ["climate"]}
        assert llm.sort_requests and {q["model"] for q in llm.sort_requests} == {"small"}
        assert [q["model"] for q in llm.classify_requests] == ["small"]


async def test_no_model_configured_gives_no_sort_model() -> None:
    from ai_server_monitor.context import AppContext

    app = AppContext.__new__(AppContext)
    app.models = ModelHub(Settings())
    try:
        assert app.sort_model() is None
    finally:
        await app.models.aclose()
    app.models = ModelHub(
        Settings.for_model(LLMSettings(base_url=LLM_URL, model="m", context_size=CTX))
    )
    try:
        assert app.sort_model() is app.models.model("worker")
    finally:
        await app.models.aclose()
