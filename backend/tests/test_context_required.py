"""The context size is typed by the owner and required: what a model without one cannot do, what
the settings save and the Test button say, and the filters of the job runs and the chat list."""

from __future__ import annotations

import io
from functools import partial
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.main import CONTEXT_REQUIRED, create_app

from .conftest import CTX, LLM_URL, model_body


def app_with(bootstrap: Bootstrap, **sections: Any) -> Any:
    """An app whose models are given by `sections`; no request leaves it."""
    seed = Settings.model_validate(sections)
    return create_app(
        bootstrap,
        llm_transport=httpx.MockTransport(lambda r: httpx.Response(500)),
        seed_settings=seed,
    )


NO_SIZE = {"llm": {"base_url": LLM_URL, "model": "m"}}
WITH_SIZE = {"llm": {"base_url": LLM_URL, "model": "m", "context_size": CTX}}


def test_a_model_without_a_size_is_not_configured_and_one_with_it_is(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap, **NO_SIZE)) as client:
        hub: ModelHub = client.app.state.ctx.models  # type: ignore[union-attr]
        assert not hub.configured("main")
        assert client.get("/api/status").json()["llm_configured"] is False
        with pytest.raises(
            ValueError, match="type the context size of m in Settings → LLM servers → llm"
        ):
            hub.context_window("main")
    with TestClient(app_with(bootstrap, **WITH_SIZE)) as client:
        hub = client.app.state.ctx.models  # type: ignore[union-attr]
        assert hub.configured("main") and hub.context_window("main") == CTX
        assert client.get("/api/status").json()["llm_configured"] is True


def test_the_decision_model_is_configured_without_a_size(bootstrap: Bootstrap) -> None:
    sections = {**WITH_SIZE, "decision": {"model": "tiny"}}
    with TestClient(app_with(bootstrap, **sections)) as client:
        assert client.app.state.ctx.models.configured("decision")  # type: ignore[union-attr]


def test_chat_and_upload_are_refused_without_a_size(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap, **NO_SIZE)) as client:
        chat = client.post("/api/chat", json={"message": "hello"})
        assert chat.status_code == 409 and "context size" in chat.json()["detail"]
        files = [("files", ("a.txt", io.BytesIO(b"hi"), "text/plain"))]
        upload = client.post("/api/chat/upload", data={"message": "see"}, files=files)
        assert upload.status_code == 409 and "context size" in upload.json()["detail"]


def test_a_summary_run_without_a_size_ends_in_an_error_that_names_the_field(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(app_with(bootstrap, **NO_SIZE)) as client:
        ctx = client.app.state.ctx  # type: ignore[union-attr]
        done = client.portal.call(ctx.jobs.run, "summary:daily", "manual")  # type: ignore[union-attr]
        assert done["status"] == "error" and "not configured" in done["error"]


def test_explain_is_refused_without_a_size(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap, **NO_SIZE)) as client:
        store = client.app.state.ctx.jobs.store  # type: ignore[union-attr]
        run_id = client.portal.call(store.start_run, "storage:usage", "manual", "m")  # type: ignore[union-attr]
        client.portal.call(partial(store.finish_run, run_id, status="ok", summary="Fine."))  # type: ignore[union-attr]
        refused = client.post("/api/chat/explain", json={"run_id": run_id})
        assert refused.status_code == 409 and "context size" in refused.json()["detail"]


# --------------------------------------------------------------------------- settings


def settings_body(client: TestClient) -> dict[str, Any]:
    return client.get("/api/settings").json()["values"]


def test_a_save_without_a_size_is_refused_at_the_field_of_the_model_that_lacks_it(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(app_with(bootstrap, **WITH_SIZE)) as client:
        values = settings_body(client)
        models = values["servers"]["servers"][0]["models"]
        assert [m["name"] for m in models] == ["m"]
        models[0]["context_size"] = None
        models += [{"name": "own"}, {"name": "tiny"}]
        values["worker"]["model"] = "own"
        values["worker"]["enabled"] = True
        refused = client.put("/api/settings", json=values)
        assert refused.status_code == 422
        assert [(d["loc"], d["msg"]) for d in refused.json()["detail"]] == [
            (["llm", "model"], CONTEXT_REQUIRED),
            (["worker", "model"], CONTEXT_REQUIRED),
        ]
        # a worker that is off needs none, nor one with no model of its own, nor a decision model
        models[0]["context_size"] = CTX
        values["worker"]["enabled"] = False
        assert client.put("/api/settings", json=values).status_code == 200
        values["worker"]["enabled"] = True
        values["worker"]["model"] = ""
        values["decision"]["model"] = "tiny"
        assert client.put("/api/settings", json=values).status_code == 200


def test_a_save_with_no_model_needs_no_size(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap)) as client:
        assert client.put("/api/settings", json=settings_body(client)).status_code == 200


@pytest.mark.parametrize("profile", ["main", "worker"])
def test_the_test_button_asks_for_the_size_before_any_request(
    bootstrap: Bootstrap, profile: str
) -> None:
    with TestClient(app_with(bootstrap)) as client:
        body = model_body("m", context_size=None)
        result = client.post(f"/api/settings/test-llm?profile={profile}", json=body).json()
        assert result == {"ok": False, "error": CONTEXT_REQUIRED}


def test_the_decision_test_needs_no_size(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap)) as client:
        body = model_body("m", context_size=None)
        decision = client.post("/api/settings/test-llm?profile=decision", json=body).json()
        assert "context size" not in decision.get("error", "")


# --------------------------------------------------------------------------- filters


def test_job_runs_can_be_filtered_by_status_and_trigger_in_the_query(bootstrap: Bootstrap) -> None:
    with TestClient(app_with(bootstrap, **WITH_SIZE)) as client:
        store = client.app.state.ctx.jobs.store  # type: ignore[union-attr]
        for trigger, status in [
            ("schedule", "ok"),
            ("manual", "ok"),
            ("manual", "warn"),
            ("llm", "error"),
            ("manual", "ok"),
        ]:
            run_id = client.portal.call(store.start_run, "storage:usage", trigger, "m")  # type: ignore[union-attr]
            client.portal.call(partial(store.finish_run, run_id, status=status, summary="s"))  # type: ignore[union-attr]

        def seen(query: str) -> list[tuple[str, str]]:
            items = client.get(f"/api/jobs/storage:usage/runs?{query}").json()["items"]
            return [(r["trigger"], r["status"]) for r in items]

        assert len(seen("")) == 5
        assert seen("status=ok") == [("manual", "ok"), ("manual", "ok"), ("schedule", "ok")]
        assert seen("trigger=llm") == [("llm", "error")]
        assert seen("status=ok&trigger=manual&limit=1") == [("manual", "ok")]  # limit after filter
        assert seen("status=crit") == []
        assert client.get("/api/jobs/storage:usage/runs?status=weird").status_code == 422
        assert client.get("/api/jobs/storage:usage/runs?trigger=weird").status_code == 422


def test_chat_sessions_can_be_filtered_by_channel_with_the_total_of_that_channel(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(app_with(bootstrap, **WITH_SIZE)) as client:
        store = client.app.state.ctx.chat.store  # type: ignore[union-attr]
        for title, channel in [("a", "web"), ("b", "telegram"), ("c", "web"), ("d", "telegram")]:
            client.portal.call(store.create_session, title, channel)  # type: ignore[union-attr]
        everything = client.get("/api/chat/sessions").json()
        assert everything["total"] == 4
        telegram = client.get("/api/chat/sessions?channel=telegram").json()
        assert telegram["total"] == 2 and {s["channel"] for s in telegram["items"]} == {"telegram"}
        page = client.get("/api/chat/sessions?channel=web&limit=1&offset=1").json()
        assert page["total"] == 2 and len(page["items"]) == 1
        assert client.get("/api/chat/sessions?channel=fax").status_code == 422
