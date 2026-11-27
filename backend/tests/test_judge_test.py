"""The Test connection button of the benchmark judge (`POST /api/settings/test-llm?profile=judge`,
Settings > Benchmarks): one structured answer, with the judge's own endpoint and key or the main
model's where they are empty (`benchmarks.runner.judge_config`)."""

from __future__ import annotations

from typing import Any

import httpx
from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .test_chat import FakeLLM, final
from .test_decision_model import Spy, decision_word

JUDGE_URL = "http://judge.test/v1"


def judge_app(bootstrap: Bootstrap, llm: Any, **benchmark: Any) -> Any:
    settings = Settings.model_validate(
        {
            "llm": {
                "base_url": LLM_URL,
                "context_size": CTX,
                "model": "fake",
                "api_key": "main-key",
                "max_retries": 0,
            },
            "benchmark": benchmark,
        }
    )
    return create_app(
        bootstrap, llm_transport=httpx.MockTransport(llm.handler), seed_settings=settings
    )


def test_the_judge_test_runs_one_structured_answer_with_its_own_endpoint_and_key(
    bootstrap: Bootstrap,
) -> None:
    llm = Spy(lambda body: final(body, {"word": decision_word(body)}))
    stored = {"judge_base_url": JUDGE_URL, "judge_api_key": "judge-key", "judge_model": "old"}
    with TestClient(judge_app(bootstrap, llm, **stored)) as client:
        # unsaved values; the masked key means the stored one
        result = client.post(
            "/api/settings/test-llm?profile=judge",
            json={"judge_base_url": JUDGE_URL, "judge_api_key": "********", "judge_model": "big"},
        ).json()
    assert result["ok"] is True and result["tool_call"] is False, result
    assert result["structured_output"] == {"ok": True, "text": "structured output OK (JSON schema)"}
    [request] = llm.requests  # no bash round trip
    assert request["model"] == "big" and "tools" not in request
    assert ("judge.test", "Bearer judge-key") in llm.targets
    assert all(host == "judge.test" for host, _ in llm.targets)


def test_the_judge_test_uses_the_main_models_endpoint_and_key_where_empty(
    bootstrap: Bootstrap,
) -> None:
    llm = Spy(lambda body: final(body, {"word": decision_word(body)}))
    with TestClient(judge_app(bootstrap, llm)) as client:
        result = client.post(
            "/api/settings/test-llm?profile=judge",
            json={"judge_base_url": "", "judge_api_key": "", "judge_model": " big "},
        ).json()
    assert result["ok"] is True, result
    assert llm.requests[0]["model"] == "big"
    assert ("llm.test", "Bearer main-key") in llm.targets
    assert all(host == "llm.test" for host, _ in llm.targets)


def test_the_judge_test_lists_the_endpoints_models_and_says_when_the_judge_is_not_one(
    bootstrap: Bootstrap,
) -> None:
    class Lists(FakeLLM):
        def handler(self, request: httpx.Request) -> httpx.Response:
            if request.method == "GET":
                data = [{"id": m, "object": "model"} for m in ("a", "b")]
                return httpx.Response(200, json={"object": "list", "data": data})
            return super().handler(request)

    with TestClient(judge_app(bootstrap, Lists())) as client:
        result = client.post(
            "/api/settings/test-llm?profile=judge", json={"judge_model": "gone"}
        ).json()
    assert result["ok"] is False and "no model named 'gone'" in result["error"]
    assert result["models"] == ["a", "b"] and result["model_listed"] is False


def test_the_judge_test_without_a_judge_model_says_so(bootstrap: Bootstrap) -> None:
    llm = FakeLLM()
    with TestClient(judge_app(bootstrap, llm)) as client:
        got = client.post("/api/settings/test-llm?profile=judge", json={"judge_model": ""}).json()
    assert got == {"ok": False, "error": "No judge model set: a benchmark cannot start."}
    assert llm.requests == []
