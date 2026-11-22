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
from ai_server_monitor.config import Bootstrap, DecisionLLMSettings, LLMSettings, Settings
from ai_server_monitor.llm.variant import served_model, wanted
from ai_server_monitor.main import create_app

from .conftest import LLM_URL
from .mcp_fake import FakeMcp
from .test_chat import FakeLLM, final, make_app, say
from .test_check_model import run_test
from .test_mcp_chat import start_app
from .test_mcp_jobs import JOB, client, sorted_app
from .test_mcp_turns import mcp_llm, settings
from .test_variant import OLLAMA, Recorder, _client, _ollama

WORKER_URL = "http://worker.test/v1"


def _llm(**over: Any) -> dict[str, Any]:
    return {"base_url": LLM_URL, "model": "fake", "api_key": "main-key", "max_retries": 0, **over}


# --------------------------------------------------------------------------- the settings


def test_an_empty_decision_model_is_the_workers_configuration() -> None:
    plain = Settings(llm=_llm())
    assert decision_config(plain) == worker_config(plain) == plain.llm
    with_worker = Settings(llm=_llm(), worker={"model": "small", "temperature": 0.1})
    assert decision_config(with_worker) == worker_config(with_worker)
    assert decision_config(with_worker).model == "small"
    assert decision_config(with_worker).base_url == LLM_URL


def test_a_decision_model_takes_the_workers_endpoint_and_key_when_it_has_none() -> None:
    settings = Settings(
        llm=_llm(),
        worker={"model": "small", "base_url": WORKER_URL, "api_key": "worker-key"},
        decision={"model": "tiny", "temperature": 0.0, "context_size": 2048},
    )
    cfg = decision_config(settings)
    assert (cfg.model, cfg.base_url, cfg.temperature, cfg.context_size) == (
        "tiny",
        WORKER_URL,
        0.0,
        2048,
    )
    assert cfg.api_key.get_secret_value() == "worker-key"
    # a worker without a model of its own passes the main model's endpoint on
    no_worker = Settings(llm=_llm(), decision={"model": "tiny"})
    cfg = decision_config(no_worker)
    assert (cfg.base_url, cfg.api_key.get_secret_value()) == (LLM_URL, "main-key")


def test_a_decision_model_with_its_own_endpoint_keeps_it() -> None:
    settings = Settings(
        llm=_llm(),
        worker={"model": "small", "base_url": WORKER_URL, "api_key": "worker-key"},
        decision={"model": "tiny", "base_url": "http://own.test/v1", "api_key": "own-key"},
    )
    cfg = decision_config(settings)
    assert (cfg.base_url, cfg.api_key.get_secret_value()) == ("http://own.test/v1", "own-key")


def test_settings_without_the_decision_section_still_load() -> None:
    old = {"llm": _llm(), "worker": {"model": "small"}}
    settings = Settings.model_validate(old)
    assert isinstance(settings.decision, DecisionLLMSettings)
    assert settings.decision.model == "" and settings.decision.base_url == ""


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
        values["decision"] = {"model": "tiny"}
        assert client.put("/api/settings", json=values).status_code == 200
        assert client.get("/api/settings").json()["values"]["decision"]["model"] == "tiny"


# --------------------------------------------------------------------------- the hub


async def test_the_hub_gives_an_empty_decision_profile_the_workers_objects() -> None:
    for worker in ({}, {"model": "small"}):
        hub = ModelHub(Settings(llm=_llm(), worker=worker))
        try:
            assert hub.model("decision") is hub.model("worker")
            assert hub.config("decision") is hub.config("worker")
            assert hub.name("decision") == hub.name("worker")
            assert hub.configured("decision") == hub.configured("worker")
            assert hub.settings("decision") == hub.settings("worker")
            assert hub.window("decision")._cfg == hub.config("worker")  # type: ignore[attr-defined]
        finally:
            await hub.aclose()


async def test_a_decision_model_is_its_own_model_with_its_own_settings() -> None:
    hub = ModelHub(
        Settings(
            llm=_llm(),
            worker={"model": "small"},
            decision={"model": "tiny", "temperature": 0.0, "context_size": 2048},
        )
    )
    try:
        assert hub.model("decision") is not hub.model("worker")
        assert hub.model("decision").model_name == "tiny"
        assert [hub.name(p) for p in ("main", "worker", "decision")] == ["fake", "small", "tiny"]
        assert hub.config("decision").context_size == 2048
        assert hub.settings("decision")["temperature"] == 0.0
        assert hub.settings("worker").get("temperature") != 0.0
        assert hub.window("decision")._cfg.model == "tiny"  # type: ignore[attr-defined]
    finally:
        await hub.aclose()


# --------------------------------------------------------------------------- the variant


def test_the_decision_variant_is_wanted_only_with_a_model_and_a_value_of_its_own() -> None:
    base = {"llm": _ollama(), "worker": {"model": "small"}}
    assert wanted(Settings(**base)) == []
    assert wanted(Settings(**base, decision={"context_size": 2048})) == []  # no model: the worker's
    assert wanted(Settings(**base, decision={"model": "tiny"})) == []  # no value
    [(section, cfg)] = wanted(Settings(**base, decision={"model": "tiny", "context_size": 2048}))
    assert section == "decision" and cfg.base_url == OLLAMA  # the endpoint it inherits
    assert served_model(cfg) == "tiny-asm"


def test_a_save_creates_the_decision_variant_and_a_failure_names_the_section(
    bootstrap: Bootstrap,
) -> None:
    rec = Recorder()
    with _client(bootstrap, rec) as client:
        values = client.get("/api/settings").json()["values"]
        values["decision"].update(model="tiny", draft_tokens=4, context_size=2048)
        assert client.put("/api/settings", json=values).status_code == 200
        assert rec.creates == [
            {
                "model": "tiny-asm",
                "from": "tiny",
                "parameters": {"num_ctx": 2048, "draft_num_predict": 4},
                "stream": False,
            }
        ]
    failing = Recorder(create=httpx.Response(500, json={"error": "no such model"}))
    with _client(bootstrap, failing) as client:
        values = client.get("/api/settings").json()["values"]
        values["decision"].update(model="tiny", context_size=2048)
        got = client.put("/api/settings", json=values)
        assert got.status_code == 422
        [problem] = got.json()["detail"]
        assert problem["loc"] == ["decision", "model"] and "no such model" in problem["msg"]


def test_start_up_creates_the_decision_variant(bootstrap: Bootstrap) -> None:
    rec = Recorder()
    with _client(bootstrap, rec, decision={"model": "tiny", "context_size": 2048}) as client:
        client.get("/healthz")
    assert [c["model"] for c in rec.creates] == ["tiny-asm"]


async def test_the_hub_sends_the_decision_variant_and_the_workers_name_when_empty() -> None:
    sent: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content)["model"])
        return httpx.Response(
            200,
            json={
                "id": "1",
                "object": "chat.completion",
                "created": 0,
                "model": sent[-1],
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "hi"},
                        "finish_reason": "stop",
                    }
                ],
            },
        )

    for decision, expected in (({"model": "tiny", "draft_tokens": 3}, "tiny-asm"), ({}, "small")):
        sent.clear()
        settings = Settings(
            llm=_ollama(), worker={"model": "small"}, decision=decision
        )  # ollama endpoint: variants apply
        hub = ModelHub(settings, transport=httpx.MockTransport(answer))
        try:
            model = hub.model("decision")
            await model.client.chat.completions.create(
                model=model.model_name, messages=[{"role": "user", "content": "x"}]
            )
            assert sent == [expected]
        finally:
            await hub.aclose()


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
        bootstrap, llm, worker={"model": "small", "base_url": WORKER_URL, "api_key": "wk"}
    )
    with TestClient(app) as client:
        result = client.post(
            "/api/settings/test-llm?profile=decision", json={"model": "tiny", "base_url": ""}
        ).json()
    assert result["ok"] is True and result["tool_call"] is False, result
    assert result["reply"].startswith("check-")
    assert result["structured_output"] == {"ok": True, "text": "structured output OK (JSON schema)"}
    [request] = llm.requests  # no bash round trip, nothing else
    assert request["model"] == "tiny" and "tools" not in request
    assert request["response_format"]["type"] == "json_schema"
    assert ("worker.test", "Bearer wk") in llm.targets
    assert all(host == "worker.test" for host, _ in llm.targets)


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


def test_the_model_info_of_the_decision_model_reads_the_inherited_endpoint(
    bootstrap: Bootstrap,
) -> None:
    rec = Recorder(ps={"models": [{"name": "tiny-asm", "context_length": 2048}]})
    with _client(
        bootstrap, rec, worker={"model": "small", "base_url": OLLAMA.replace("ollama", "w")}
    ) as client:
        got = client.post(
            "/api/settings/llm-model-info?profile=decision",
            json={"base_url": "", "model": "tiny", "context_size": 2048},
        ).json()
    assert got["backend"] == "ollama" and got["served_model"] == "tiny-asm"
    assert got["loaded_context"] == 2048 and got["variant"] is True
    assert got["context_window"] == 2048 and got["context_source"] == "typed"
    assert {r.url.host for r in rec.seen} == {"w.test"}  # the worker's endpoint, not the main's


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
        ({"model": "small"}, {}, "small"),  # the worker makes the calls the main model made
        ({"model": "small"}, {"model": "tiny"}, "tiny"),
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
        {"llm": _llm(), "worker": {"model": "small"}, "decision": {"model": "tiny"}}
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
    out = settings(url)
    out.worker = out.worker.model_copy(update={"max_retries": 0, **worker})
    out.decision = out.decision.model_copy(update={"max_retries": 0, **decision})
    return out


MODELS = [
    ({}, {}, "fake"),
    ({"model": "small"}, {}, "small"),
    ({"model": "small"}, {"model": "tiny"}, "tiny"),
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
        tmp_path, llm, with_models(fake46.url, {"model": "small"}, {"model": "tiny"})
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
    async for app in start_app(tmp_path, llm, with_models(fake46.url, {"model": "small"}, {})):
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
    app.models = ModelHub(Settings(llm=LLMSettings(base_url=LLM_URL, model="m")))
    try:
        assert app.sort_model() is app.models.model("worker")
    finally:
        await app.models.aclose()
