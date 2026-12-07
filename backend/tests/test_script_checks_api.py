"""The script-check endpoints: the test run, performance series and tiles, the gallery."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.config import Bootstrap
from ai_server_monitor.jobs.examples import BY_SLUG, EXAMPLES

from .jobfakes import OK_OUTPUT, WARN_OUTPUT, ScriptShell
from .test_jobs import SCRIPT, make_app, run
from .test_script_checks_migration import rows

DECLARING = (
    "#!/bin/sh\n# param LIMIT=5 how many\n# secret TOKEN the api token\necho 'OK - fine | n=1'\n"
)


def test_a_draft_script_is_run_once_and_nothing_is_stored(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script_shell.queue = [(1, WARN_OUTPUT)]
    with TestClient(make_app(bootstrap)) as client:
        before = rows(client, "SELECT COUNT(*) AS n FROM job_runs")[0]["n"]
        got = client.post(
            "/api/checks/test", json={"script": DECLARING, "params": {"LIMIT": "9"}, "timeout_s": 7}
        )
        assert got.status_code == 200, got.text
        body = got.json()
        assert body["status"] == "warn" and body["exit_code"] == 1
        assert body["summary"].startswith("WARNING - root is 88% full")
        assert body["findings"][0]["title"] == "/ is 88% full"
        assert [p["label"] for p in body["perf"]] == ["used"]
        assert body["output"] == WARN_OUTPUT and body["output_bytes"] == len(WARN_OUTPUT)
        assert [(p["name"], p["value"]) for p in body["params"]] == [("LIMIT", "9")]
        assert [(s["name"], s["configured"]) for s in body["secrets"]] == [("TOKEN", False)]
        call = script_shell.calls[-1]
        assert call["env"]["LIMIT"] == "9" and call["timeout_s"] == 7
        assert call["env"]["ASM_SINCE"] == "" and call["env"]["ASM_CHECK"] == ""
        assert "TOKEN" not in call["env"]  # not set in Settings: left unset
        assert rows(client, "SELECT COUNT(*) AS n FROM job_runs")[0]["n"] == before

        bad = client.post("/api/checks/test", json={"script": "echo no shebang"})
        assert bad.status_code == 422
        assert (
            client.post("/api/checks/test", json={"script": SCRIPT, "timeout_s": 0}).status_code
            == 422
        )


def test_a_checks_perf_series_and_the_tiles(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script_shell.queue = [(0, OK_OUTPUT), (1, WARN_OUTPUT)]
    with TestClient(make_app(bootstrap)) as client:
        assert client.get("/api/jobs/nope/perf").status_code == 404
        assert client.get("/api/jobs/resources:load/perf", params={"hours": 0}).status_code == 422
        assert client.get("/api/jobs/resources:load/perf").json() == {"series": []}
        assert client.get("/api/checks/tiles").json() == []

        run(client, "resources:load")
        run(client, "resources:load")
        series = client.get("/api/jobs/resources:load/perf", params={"hours": 1}).json()["series"]
        by_label: dict[str, Any] = {s["label"]: s for s in series}
        assert set(by_label) == {"load", "used"}
        load = by_label["load"]
        assert load["value"] == 0.5 and (load["warn"], load["crit"]) == ("2", "4")
        assert len(load["points"]) == 1 and len(by_label["used"]["points"]) == 1
        assert by_label["used"]["uom"] == "%" and by_label["used"]["max"] == 100

        [tile] = client.get("/api/checks/tiles").json()
        assert tile["slug"] == "resources:load" and tile["status"] == "warn"
        assert {m["label"] for m in tile["metrics"]} == {"load", "used"}
        # a disabled check has no tile
        client.patch("/api/jobs/resources:load", json={"enabled": False})
        assert client.get("/api/checks/tiles").json() == []


def test_the_gallery_lists_examples_and_adds_copies(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        listed = client.get("/api/examples").json()
        assert [e["slug"] for e in listed] == [e.slug for e in EXAMPLES]
        storage = next(e for e in listed if e["slug"] == "storage:usage")
        assert storage["kind"] == "check" and storage["copies"] == ["storage:usage"]
        assert storage["hash"] == BY_SLUG["storage:usage"].content_hash
        assert storage["text"].startswith("#!")

        # the example's own slug is taken: 409, then a copy under another slug
        assert client.post("/api/examples/storage:usage/add").status_code == 409
        added = client.post("/api/examples/storage:usage/add", json={"slug": "storage:mine"})
        assert added.status_code == 201, added.text
        copy = added.json()
        assert copy["example"] == "storage:usage" and copy["script"] == storage["text"]
        assert copy["interval_s"] == storage["interval_s"] and copy["example_update"] is False
        assert (
            client.post(
                "/api/examples/storage:usage/add", json={"slug": "storage:mine"}
            ).status_code
            == 409
        )
        again = next(e for e in client.get("/api/examples").json() if e["slug"] == "storage:usage")
        assert set(again["copies"]) == {"storage:usage", "storage:mine"}
        assert client.post("/api/examples/nope/add").status_code == 404
        assert (
            client.post("/api/examples/storage:usage/add", json={"slug": "Bad Slug"}).status_code
            == 422
        )

        # a deleted summary comes back with the members that exist
        client.delete("/api/jobs/summary:daily")
        client.delete("/api/jobs/storage:usage")
        back = client.post("/api/examples/summary:daily/add")
        assert back.status_code == 201
        assert "storage:usage" not in back.json()["members"]
        assert back.json()["members"] == [
            m for m in BY_SLUG["summary:daily"].members if m != "storage:usage"
        ]


def test_a_copy_can_be_updated_from_its_example_and_keeps_its_own_settings(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        example = BY_SLUG["resources:load"]
        client.patch(
            "/api/jobs/resources:load",
            json={"script": SCRIPT, "note": "mine", "interval_s": 777, "notify": "always"},
        )
        # the gallery's text changed since the copy was made (its remembered hash differs)
        db = client.app.state.ctx.db  # type: ignore[attr-defined]
        client.portal.call(  # type: ignore[union-attr]
            db.execute, "UPDATE jobs SET example_hash = 'old' WHERE slug = 'resources:load'"
        )
        job = client.get("/api/jobs/resources:load").json()
        assert job["example_update"] is True and job["script"] == SCRIPT

        updated = client.post("/api/jobs/resources:load/update-from-example")
        assert updated.status_code == 200, updated.text
        got = updated.json()
        assert got["script"] == example.text and got["note"] == example.note
        assert got["example_update"] is False
        assert (got["interval_s"], got["notify"]) == (777, "always")  # the owner's stay

        # not a copy of an example: 409; no such job: 404
        client.post("/api/jobs", json={"slug": "own", "name": "Own", "script": SCRIPT})
        assert client.post("/api/jobs/own/update-from-example").status_code == 409
        assert client.post("/api/jobs/nope/update-from-example").status_code == 404

        # a summary's prompt is updated the same way
        client.patch("/api/jobs/summary:health", json={"prompt": "My own text."})
        client.portal.call(  # type: ignore[union-attr]
            db.execute, "UPDATE jobs SET example_hash = 'old' WHERE slug = 'summary:health'"
        )
        health = client.post("/api/jobs/summary:health/update-from-example").json()
        assert health["prompt"] == BY_SLUG["summary:health"].text
