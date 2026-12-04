"""Checks and summaries: the gallery seed, check runs, summary runs through the agent loop, the
API."""

from __future__ import annotations

import json
import time
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent import runtime
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.jobs.examples import BY_SLUG, CHECKS, DAILY, DAILY_ONLY, SUMMARIES
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .jobfakes import WARN_OUTPUT, ScriptedModels, ScriptShell, finish, tool, topics_of

FINDING = {
    "severity": "warn",
    "title": "/ is 40% full",
    "detail": "60G free",
    "evidence": ["/dev/sda1  100G  40G  60G  40% /"],
}
SUMMARY_PROMPT = "Sum up the checks below for the owner in two lines."
SCRIPT = "#!/bin/sh\necho 'OK - fine | load=1'\n"


def make_app(bootstrap: Bootstrap, **settings: Any) -> Any:
    seed = Settings.model_validate(
        {
            "llm": {"base_url": LLM_URL, "context_size": CTX, "model": "big"},
            "worker": {"model": "small", "context_size": CTX},
            **settings,
        }
    )
    return create_app(
        bootstrap,
        llm_transport=httpx.MockTransport(lambda r: httpx.Response(500)),
        seed_settings=seed,
    )


def run(client: TestClient, slug: str) -> dict[str, Any]:
    """Run a job to its end (as the scheduler and the chat do)."""
    return client.portal.call(client.app.state.ctx.jobs.run, slug, "manual")  # type: ignore[union-attr]


def make_summary(client: TestClient, slug: str, members: list[str], **fields: Any) -> dict:
    body = {"slug": slug, "kind": "summary", "name": slug.title(), "prompt": SUMMARY_PROMPT}
    created = client.post("/api/jobs", json={**body, "members": members, **fields})
    assert created.status_code == 201, created.text
    return created.json()


def make_check(client: TestClient, slug: str, script: str = SCRIPT, **fields: Any) -> dict:
    body = {"slug": slug, "kind": "check", "name": slug.title(), "script": script}
    created = client.post("/api/jobs", json={**body, **fields})
    assert created.status_code == 201, created.text
    return created.json()


# ---------------------------------------------------------------- the gallery seed


def test_the_gallery_is_seeded_on_a_fresh_install(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        jobs = client.get("/api/jobs").json()["jobs"]
    by_slug = {j["slug"]: j for j in jobs}
    assert [j["slug"] for j in jobs][:2] == ["summary:daily", "summary:health"]
    assert set(by_slug) == {e.slug for e in CHECKS + SUMMARIES} and len(CHECKS) == 14
    for example in CHECKS + SUMMARIES:
        job = by_slug[example.slug]
        assert (job["interval_s"], job["cron"]) == (example.interval_s, example.cron)
        assert job["example"] == example.slug and job["example_update"] is False
        assert job["notify"] == example.notify and job["enabled"] is True
        assert job["created_by"] == "user" and job["last_run"] is None
    load = by_slug["resources:load"]
    assert load["kind"] == "check" and load["script"].startswith("#!")
    assert load["next_run"] is not None and load["summaries"] == ["summary:health"]
    health, daily = by_slug["summary:health"], by_slug["summary:daily"]
    assert daily["members"] == list(DAILY)
    assert health["members"] == [c.slug for c in CHECKS if c.slug not in DAILY_ONLY]
    assert by_slug["docker:status"]["summaries"] == ["summary:daily", "summary:health"]
    assert by_slug["updates:packages"]["summaries"] == ["summary:daily"]
    assert health["prompt"] == BY_SLUG["summary:health"].text


def test_the_seed_runs_once_and_what_the_owner_deleted_stays_deleted(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        assert client.delete("/api/jobs/journal:auth").status_code == 204
        client.patch("/api/jobs/resources:load", json={"interval_s": 120})
    with TestClient(make_app(bootstrap)) as client:
        assert client.get("/api/jobs/journal:auth").status_code == 404
        assert client.get("/api/jobs/resources:load").json()["interval_s"] == 120
        assert "journal:auth" not in client.get("/api/jobs/summary:health").json()["members"]


# ---------------------------------------------------------------- a check run


def test_a_check_run_stores_the_scripts_result_without_the_model(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script_shell.by_slug["storage:usage"] = (1, WARN_OUTPUT)
    with TestClient(make_app(bootstrap)) as client:
        sub = client.app.state.ctx.events.subscribe("job")  # type: ignore[attr-defined]
        result = run(client, "storage:usage")
        assert result["status"] == "warn" and result["summary"] == "WARNING - root is 88% full"
        assert result["exit_code"] == 1 and result["output"] == WARN_OUTPUT
        assert result["output_bytes"] == len(WARN_OUTPUT) and result["error"] is None
        assert result["findings"] == [
            {
                "severity": "warn",
                "title": "/ is 88% full",
                "detail": "",
                "evidence": ["/dev/sda1 88%"],
                "verified": True,
            }
        ]
        assert result["perf"][0]["label"] == "used" and result["perf"][0]["value"] == 88
        assert result["trigger"] == "manual" and result["finished"] >= result["started"]
        assert result["duration_s"] is not None and result["model"] is None
        assert models.requests == []  # a check run does not use the model
        # the list leaves the output out, the detail has it
        listed = client.get("/api/jobs/storage:usage/runs").json()["items"]
        assert [r["id"] for r in listed] == [result["id"]] and listed[0]["output"] is None
        assert listed[0]["perf"][0]["label"] == "used"
        detail = client.get(f"/api/jobs/runs/{result['id']}").json()
        assert detail["output"] == WARN_OUTPUT and detail["exit_code"] == 1
        job = client.get("/api/jobs/storage:usage").json()
        assert job["last_run"]["id"] == result["id"] and job["last_run"]["output"] is None
        events = [client.portal.call(sub.__anext__) for _ in range(2)]  # type: ignore[union-attr]
        assert [e.type for e in events] == ["job.started", "job.finished"]
        assert events[1].data["status"] == "warn" and "queue_run_id" not in events[1].data


def test_a_check_gets_its_values_secrets_since_and_the_timeout(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script = (
        "#!/bin/sh\n# param LIMIT=80 Percent at which it warns\n# param OTHER=x Another\n"
        "# secret MY_KEY The key\n# secret NOT_SET Not in settings\necho 'OK - fine | a=1'\n"
    )
    secrets = [{"name": "MY_KEY", "value": "k-123456"}, {"name": "UNUSED", "value": "u-1"}]
    with TestClient(make_app(bootstrap, scripts={"secrets": secrets})) as client:
        created = make_check(client, "mine", script, params={"LIMIT": "90", "OTHER": "x"})
        assert created["params"] == [
            {"name": "LIMIT", "default": "80", "description": "Percent at which it warns",
             "value": "90"},
            {"name": "OTHER", "default": "x", "description": "Another", "value": "x"},
        ]  # fmt: skip
        assert created["secrets"] == [
            {"name": "MY_KEY", "description": "The key", "configured": True},
            {"name": "NOT_SET", "description": "Not in settings", "configured": False},
        ]
        first = run(client, "mine")
        env = script_shell.calls[0]["env"]
        assert env["LIMIT"] == "90" and env["OTHER"] == "x" and env["MY_KEY"] == "k-123456"
        assert "NOT_SET" not in env and "UNUSED" not in env
        assert env["ASM_CHECK"] == "mine" and env["ASM_SINCE"] == ""
        assert env["ASM_MCP_URL"] and env["ASM_MCP_TOKEN"]
        assert script_shell.calls[0]["timeout_s"] == 300  # Settings → Chat → command timeout
        # ASM_SINCE is when the previous run started, whatever its status
        script_shell.queue = [(2, "CRITICAL - bad | a=9\n")]
        second = run(client, "mine")
        assert script_shell.calls[1]["env"]["ASM_SINCE"] == str(int(first["started"]))
        assert second["status"] == "crit"
        run(client, "mine")
        assert script_shell.calls[2]["env"]["ASM_SINCE"] == str(int(second["started"]))
        # an own timeout beats the setting
        client.patch("/api/jobs/mine", json={"timeout_s": 7})
        run(client, "mine")
        assert script_shell.calls[3]["timeout_s"] == 7


def test_a_secret_never_appears_in_the_stored_run(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script_shell.default = (0, "OK - key is k-123456 | a=1\nINFO: k-123456 leaked\n")
    secrets = [{"name": "MY_KEY", "value": "k-123456"}]
    with TestClient(make_app(bootstrap, scripts={"secrets": secrets})) as client:
        make_check(client, "mine", "#!/bin/sh\n# secret MY_KEY x\necho hi\n")
        result = run(client, "mine")
    stored = json.dumps(result)
    assert "k-123456" not in stored and "[redacted]" in stored


def test_a_failing_script_is_an_error_run_with_its_output(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script_shell.queue = [(3, "UNKNOWN - no docker\n"), (0, "")]
    with TestClient(make_app(bootstrap)) as client:
        unknown = run(client, "docker:status")
        assert unknown["status"] == "error" and unknown["error"] == "UNKNOWN: UNKNOWN - no docker"
        assert unknown["exit_code"] == 3 and unknown["output"] == "UNKNOWN - no docker\n"
        silent = run(client, "docker:status")
        assert silent["status"] == "error" and silent["error"] == "no output"
        runs = client.get("/api/jobs/docker:status/runs", params={"status": "error"}).json()
        assert len(runs["items"]) == 2


def test_check_runs_are_not_gated_by_the_concurrency_limit(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    script_shell.delay = 0.3
    with TestClient(make_app(bootstrap, jobs={"max_concurrent_runs": 1})) as client:
        for slug in ("one", "two", "three"):
            make_check(client, slug)
        ids = [client.post(f"/api/jobs/{s}/run").json()["run_id"] for s in ("one", "two", "three")]
        time.sleep(0.15)
        running = [client.get(f"/api/jobs/runs/{i}").json()["status"] for i in ids]
        assert running == ["running"] * 3  # all three at once with a limit of one


def test_run_now_returns_at_once_and_the_run_finishes(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        started = client.post("/api/jobs/updates:packages/run")
        assert started.status_code == 202
        run_id = started.json()["run_id"]
        deadline = time.monotonic() + 10
        while client.get(f"/api/jobs/runs/{run_id}").json()["status"] == "running":
            assert time.monotonic() < deadline
            time.sleep(0.05)
        done = client.get(f"/api/jobs/runs/{run_id}").json()
        assert done["status"] == "ok" and done["trigger"] == "manual"
        assert client.get("/api/jobs/summary:daily").json()["last_run"] is None  # no summary
        assert client.post("/api/jobs/nope/run").status_code == 404
        assert client.get("/api/jobs/runs/999").status_code == 404
        assert client.get("/api/jobs/nope/runs").status_code == 404


def test_a_run_in_progress_is_shown_on_the_job_and_in_status(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        store = client.app.state.ctx.jobs.store  # type: ignore[attr-defined]
        assert client.get("/api/jobs/storage:usage").json()["running_run_id"] is None
        run_id = client.portal.call(store.start_run, "storage:usage", "manual")
        jobs = {j["slug"]: j for j in client.get("/api/jobs").json()["jobs"]}
        assert jobs["storage:usage"]["running_run_id"] == run_id
        assert jobs["docker:status"]["running_run_id"] is None
        status = {j["slug"]: j for j in client.get("/api/status").json()["jobs"]}
        assert status["storage:usage"]["running_run_id"] == run_id
        assert status["storage:usage"]["kind"] == "check"
        client.portal.call(lambda: store.finish_run(run_id, status="ok", finished=time.time()))
        assert client.get("/api/jobs/storage:usage").json()["running_run_id"] is None


def test_an_interrupted_run_is_rerun_soon_and_does_not_hide_the_last_result(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    from ai_server_monitor.jobs.store import INTERRUPTED

    script_shell.default = (1, WARN_OUTPUT)
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, "disk:srv", interval_s=14400)
        real = run(client, "disk:srv")
        store = client.app.state.ctx.jobs.store  # type: ignore[attr-defined]
        client.portal.call(store.start_run, "disk:srv", "schedule")  # in flight at the kill
    with TestClient(make_app(bootstrap)) as client:
        runs = client.get("/api/jobs/disk:srv/runs").json()["items"]
        assert [r["error"] for r in runs] == [INTERRUPTED, None]
        job = client.get("/api/jobs/disk:srv").json()
        assert job["last_run"]["id"] == real["id"]
        status = {j["slug"]: j for j in client.get("/api/status").json()["jobs"]}
        assert status["disk:srv"]["status"] == "warn" and status["disk:srv"]["run_id"] == real["id"]
        assert job["next_run"] - time.time() < 120  # rerun soon, not in 4 hours


def test_marking_interrupted_runs_counts_rows_not_ids(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        store = client.app.state.ctx.jobs.store  # type: ignore[attr-defined]
        assert client.portal.call(store.mark_interrupted) == 0  # type: ignore[union-attr]
        for slug in ("storage:usage", "docker:status"):
            client.portal.call(store.start_run, slug, "schedule")  # type: ignore[union-attr]
        assert client.portal.call(store.mark_interrupted) == 2  # type: ignore[union-attr]


def test_the_scheduler_has_a_job_for_every_enabled_scheduled_check(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        schedule = client.app.state.ctx.schedule  # type: ignore[attr-defined]
        for example in CHECKS + SUMMARIES:
            assert schedule.next_run(example.slug) is not None
        client.patch("/api/jobs/resources:load", json={"enabled": False})
        client.patch("/api/jobs/resources:gpu", json={"interval_s": None, "cron": None})
        assert schedule.next_run("resources:load") is None
        assert schedule.next_run("resources:gpu") is None
        assert schedule.next_run("resources:load") is None


# ---------------------------------------------------------------- the CRUD


def test_jobs_crud_through_the_api(bootstrap: Bootstrap) -> None:
    body = {"slug": "backups:restic", "name": "Backups", "script": SCRIPT, "cron": "30  7 * * *"}
    with TestClient(make_app(bootstrap)) as client:
        created = client.post("/api/jobs", json=body)
        assert created.status_code == 201, created.text
        job = created.json()
        assert (job["cron"], job["interval_s"], job["kind"]) == ("30 7 * * *", None, "check")
        assert job["created_by"] == "user" and job["example"] is None
        assert job["summaries"] == [] and job["notify"] == "never" and job["notice"] is None
        assert job["timeout_s"] is None and job["params"] == [] and job["next_run"] is not None
        assert client.post("/api/jobs", json=body).status_code == 409
        for bad in (
            {**body, "slug": "x2", "cron": "61 * * * *"},
            {**body, "slug": "x3", "cron": "* * *"},
            {**body, "slug": "x4", "interval_s": 600},
            {**body, "slug": "Bad Slug"},
            {**body, "slug": "x5:"},
            {**body, "slug": "x6", "notify": "sometimes"},
            {**body, "slug": "x7", "timeout_s": 0},
            {**body, "slug": "x8", "kind": "topic"},
            {**body, "slug": "x9", "model": "worker"},
        ):
            assert client.post("/api/jobs", json=bad).status_code == 422, bad
        for bad_script in ("echo no shebang", "", "   "):
            wrong = client.post("/api/jobs", json={**body, "slug": "x1", "script": bad_script})
            assert wrong.status_code in (409, 422), bad_script
        assert (
            client.post("/api/jobs", json={**body, "slug": "x1", "script": None}).status_code == 409
        )
        by_hand = client.post("/api/jobs", json={**body, "slug": "y7", "cron": None})
        assert by_hand.status_code == 201 and by_hand.json()["next_run"] is None
        moved = client.patch(
            "/api/jobs/backups:restic", json={"interval_s": 7200, "enabled": False}
        )
        assert (moved.json()["interval_s"], moved.json()["cron"]) == (7200, None)
        assert moved.json()["enabled"] is False and moved.json()["next_run"] is None
        assert client.put("/api/jobs/backups:restic", json={}).status_code == 405
        assert client.patch("/api/jobs/nope", json={"enabled": False}).status_code == 404
        assert client.patch("/api/jobs/backups:restic", json={"script": "x"}).status_code == 409
        assert client.delete("/api/jobs/backups:restic").status_code == 204
        assert client.get("/api/jobs/backups:restic").status_code == 404
        # the gallery's own jobs are the owner's: they can be deleted
        assert client.delete("/api/jobs/storage:usage").status_code == 204
        health = client.get("/api/jobs/summary:health").json()
        assert "storage:usage" not in health["members"]


def test_params_are_kept_for_declared_names_and_dropped_when_the_script_stops_declaring_them(
    bootstrap: Bootstrap,
) -> None:
    two = "#!/bin/sh\n# param A=1 first\n# param B=2 second\necho 'OK - x | v=1'\n"
    one = "#!/bin/sh\n# param A=1 first\necho 'OK - x | v=1'\n"
    with TestClient(make_app(bootstrap)) as client:
        made = make_check(client, "pp", two, params={"A": "5", "B": "2"})
        # B equals its default: only A is the owner's value
        assert [(p["name"], p["value"]) for p in made["params"]] == [("A", "5"), ("B", "2")]
        undeclared = client.post(
            "/api/jobs", json={"slug": "qq", "name": "Q", "script": two, "params": {"Z": "1"}}
        )
        assert undeclared.status_code == 409 and "Z" in undeclared.text
        changed = client.patch("/api/jobs/pp", json={"script": one}).json()
        assert [(p["name"], p["value"]) for p in changed["params"]] == [("A", "5")]
        assert changed["notice"] is None
        client.patch("/api/jobs/pp", json={"script": two, "params": {"A": "5", "B": "9"}})
        dropped = client.patch("/api/jobs/pp", json={"script": one}).json()
        assert "B" in dropped["notice"] and dropped["params"][0]["value"] == "5"


def test_a_summary_may_read_any_check_and_keeps_the_checks_own_schedules(
    bootstrap: Bootstrap,
) -> None:
    with TestClient(make_app(bootstrap)) as client:
        make_check(client, "alone", interval_s=3600)
        night = make_summary(client, "night", ["alone", "docker:status"], interval_s=86400)
        assert night["members"] == ["alone", "docker:status"] and night["notice"] is None
        alone = client.get("/api/jobs/alone").json()
        assert alone["summaries"] == ["night"] and alone["next_run"] is not None
        assert client.get("/api/jobs/docker:status").json()["interval_s"] == 300
        bad = client.post(
            "/api/jobs",
            json={"slug": "s2", "kind": "summary", "name": "S2", "prompt": "p", "members": ["x"]},
        )
        assert bad.status_code == 409
        member_summary = client.patch("/api/jobs/night", json={"members": ["summary:daily"]})
        assert member_summary.status_code == 409
        client.patch("/api/jobs/night", json={"members": ["alone"]})
        assert client.get("/api/jobs/docker:status").json()["summaries"] == [
            "summary:daily",
            "summary:health",
        ]
        assert client.delete("/api/jobs/alone").status_code == 204
        assert client.get("/api/jobs/night").json()["members"] == []


# ---------------------------------------------------------------- a summary run


def test_a_failed_summary_has_a_plain_headline_and_keeps_the_raw_error(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    from pydantic_ai.exceptions import ModelConnectionError

    from ai_server_monitor.jobs.status import headline

    def unreachable(messages: Any, info: Any) -> Any:
        raise ModelConnectionError(model_name="big", message="Connection error.")

    models.script = [unreachable]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", [])
        failed = run(client, "night")
        assert failed["error"] == "ModelConnectionError: Connection error."
        overall = client.get("/api/status").json()["overall"]
        assert overall["status"] == "error"  # the gallery summaries have not run
        night = next(s for s in overall["summaries"] if s["slug"] == "night")
        assert night["headline"] == "Night failed: the model could not be reached"
        assert night["run_id"] == failed["id"]
    for error, words in [
        ("timed out after 900s (limit 900s)", "it took longer than its time limit"),
        ("No progress for 10 minutes - stopped.", "the model made no progress and was stopped"),
        ("no result: I think all is fine", "the model gave no result"),
        ("KeyError: 'x'", "an internal error (see the run)"),
    ]:
        assert headline({"status": "error", "error": error}) == f"Summary failed: {words}"


def test_a_failed_model_never_stops_a_summary_from_being_stored(
    bootstrap: Bootstrap,
    models: ScriptedModels,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(messages: Any, info: Any) -> Any:
        raise RuntimeError("model exploded")

    models.script = [broken]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", [])
        failed = run(client, "night")
        assert failed["status"] == "error" and "model exploded" in failed["error"]
        monkeypatch.setattr(runtime, "MINUTE_S", 0.03)
        models.script = ["<sleep>"]
        slow = run(client, "night")
        assert slow["error"] == "No progress for 10 minutes - stopped."
        monkeypatch.setattr(runtime, "MINUTE_S", 60.0)
        models.script = ["I think everything is fine."] * 5
        chatty = run(client, "night")
        assert chatty["status"] == "error" and chatty["error"]
        runs = client.get("/api/jobs/night/runs").json()["items"]
        assert [r["status"] for r in runs] == ["error", "error", "error"]


def test_the_summary_reads_its_checks_runs_of_the_period(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script_shell.by_slug["resources:load"] = (
        2,
        "CRITICAL - load 9 | load=9;2;4\nCRITICAL: load 9\n",
    )
    script_shell.by_slug["storage:usage"] = (0, "OK - room | used=40%;85;95\n")
    with TestClient(make_app(bootstrap)) as client:
        members = ["resources:load", "docker:status", "storage:usage", "docker:resources"]
        make_summary(client, "overview", members)
        client.patch("/api/jobs/docker:status", json={"enabled": False})
        run(client, "resources:load")
        run(client, "resources:load")
        run(client, "storage:usage")
        models.script = [finish("crit", "Load is high.\nDetails follow.", [])]
        summary = run(client, "overview")
        request = models.requests[-1]
        assert request["tools"] == [
            "bash",
            "delegate",
            "memory_list",
            "memory_read",
            "memory_write",
            "memory_delete",
            "check_test",
            "propose",
        ]
        assert SUMMARY_PROMPT in request["instructions"]
        assert "call `propose`" in request["instructions"]
        text = request["text"]
        load, disk = text.index("(resources:load)"), text.index("(storage:usage)")
        assert load < disk
        assert "runs in the period: 2 (2 crit)" in text and "latest run: crit" in text
        # the final input holds the step-1 text of each check, the runs went to the chunk calls
        assert "Notes 1: nothing special." in text and "load 9" not in text
        prompts = "\n".join(c["text"] for c in models.chunks)
        assert "CRITICAL: load 9" in prompts and "used=40%" in prompts
        assert len(models.chunks) == 2  # one chunk call per check that ran
        assert "(docker:status)" not in text  # a disabled check is left out
        docker = text.split("(docker:resources)", 1)[1].split("## ", 1)[0]
        assert "no runs in this period" in docker  # an enabled check that did not run
        assert summary["status"] == "crit" and summary["model"] == "big"
        assert summary["period_end"] > summary["period_start"]
        # the first run covers one schedule interval back: none here, so a day
        assert round(summary["period_end"] - summary["period_start"]) == 86400
        topics = {t["slug"]: t["status"] for t in summary["topics"]}
        assert topics == {
            "resources:load": "crit",
            "storage:usage": "ok",
            "docker:resources": "none",
        }
        stored = client.get(f"/api/jobs/runs/{summary['id']}").json()
        assert stored["topics"] == summary["topics"] and "queue" not in stored
        states = {s["slug"]: s for s in client.get("/api/status").json()["overall"]["summaries"]}
        assert states["overview"]["headline"] == "Load is high."
        # the next run covers the time since this one started, and sees this one
        models.script = [finish("ok", "Recovered.")]
        again = run(client, "overview")
        assert again["period_start"] == summary["started"]
        assert "Load is high." in models.requests[-1]["text"]
        assert "no runs in this period" in models.requests[-1]["text"]


def test_a_summary_run_files_proposals_under_its_run_and_changes_nothing(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    script = "#!/bin/sh\necho 'OK - quiet | load=0.1;2;4'\n"
    script_shell.default = (0, "OK - quiet | load=0.1;2;4\n")
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "overview", ["resources:load"])
        run(client, "resources:load")
        before = client.get("/api/jobs/resources:load").json()
        better = {"kind": "improve_script", "slug": "resources:load", "reason": "r"}
        models.script = [
            tool("check_test", script=script),
            tool("propose", **better, script=script),
            tool("propose", kind="disable", slug="resources:load", reason="never warns"),
            finish("ok", "Quiet."),
        ]
        summary = run(client, "overview")
        assert summary["status"] == "ok"
        filed = client.get("/api/proposals").json()["proposals"]
        assert sorted(p["kind"] for p in filed) == ["disable", "improve_script"]
        assert {(p["source_kind"], p["source_id"]) for p in filed} == {
            ("summary_run", str(summary["id"]))
        }
        after = client.get("/api/jobs/resources:load").json()
        assert (after["script"], after["enabled"]) == (before["script"], True)  # not applied


def test_a_summarys_first_period_is_one_schedule_interval(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    models.script = [finish("ok", "Fine.")] * 2
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "hourly", [], interval_s=3600)
        make_summary(client, "daily2", [], cron="0 6 * * *")
        hourly = run(client, "hourly")
        assert round(hourly["period_end"] - hourly["period_start"]) == 3600
        daily = run(client, "daily2")
        span = daily["period_end"] - daily["period_start"]
        assert 86400 <= span < 2 * 86400 + 60  # back to the due time before the last one


def test_a_model_out_of_steps_never_crashes_a_summary(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    with TestClient(make_app(bootstrap, jobs={"max_steps": 2})) as client:
        make_summary(client, "night", [])
        models.script = [tool("bash", command="systemctl --failed")] * 12
        stuck = run(client, "night")
        assert stuck["status"] == "error"
        steps = stuck["steps"]
        assert stuck["error"] == f"The model did not finish within {steps} steps (the limit is 2)."
        assert stuck["steps"] > 2 and stuck["prompt_tokens"] and stuck["trace_turn"]
        past = [r for r in models.requests if r["tools"] == []]
        assert past and "out of steps" in past[0]["instructions"]
        models.script = [
            tool("bash", command="systemctl --failed"),
            tool("bash", command="journalctl -p err"),
            tool("bash", command="systemctl list-units"),
            finish("warn", "Could not check: systemctl is not available."),
        ]
        late = run(client, "night")
        assert late["status"] == "warn" and late["error"] is None


def test_findings_must_quote_command_output(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    """Evidence that is not in the command output gets one retry naming it, and is stored as
    not confirmed."""
    wrong = {**FINDING, "detail": "90G used", "evidence": ["/dev/sda1  100G  90G  10G  90% /"]}
    bare = {k: v for k, v in FINDING.items() if k != "evidence"}
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", [])
        models.script = [
            tool("bash", command="df -h /"),
            finish("warn", "Root is 90% full.", [wrong]),
            finish("warn", "Root is 90% full.", [wrong]),
        ]
        result = run(client, "night")
        retry = models.requests[-1]["text"]
        assert "Evidence check failed" in retry and "/dev/sda1 100G 90G 10G 90% /" in retry
        assert result["status"] == "warn" and result["findings"][0]["verified"] is False
        respaced = {**FINDING, "evidence": ["`/dev/sda1 100G 40G 60G 40% /`"]}
        models.script = [
            tool("bash", command="df -h /"),
            finish("warn", "Root is 40% full.", [bare]),
            finish("warn", "Root is 40% full.", [respaced]),
        ]
        fixed = run(client, "night")
        assert "has no evidence" in models.requests[-1]["text"]
        assert fixed["findings"][0]["verified"] is True
        models.script = [
            tool("bash", command="df -h /"),
            finish("ok", "Fine.", [{"severity": "info", "title": "note"}]),
        ]
        assert run(client, "night")["findings"][0]["verified"] is True


def test_a_finding_with_a_key_the_schema_does_not_have_is_sent_back_naming_it(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    wrong = {"severity": "info", "title": "Newer image: invented/cache:2", "description": "x"}
    right = {"severity": "info", "title": "Newer image: invented/cache:2", "detail": "x"}
    models.script = [
        tool("bash", command="df -h /"),
        finish("ok", "One newer image.", [wrong]),
        finish("ok", "One newer image.", [right]),
    ]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", [])
        result = run(client, "night")
    told = models.requests[-1]["text"]
    assert "description" in told and "Extra inputs are not permitted" in told
    assert result["status"] == "ok" and result["findings"][0]["detail"] == "x"


def test_lists_sent_as_json_strings_are_accepted(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    as_string = {**FINDING, "evidence": json.dumps(FINDING["evidence"])}
    one_line = {**FINDING, "title": "one line", "evidence": FINDING["evidence"][0]}
    models.script = [
        tool("bash", command="df -h /"),
        tool(
            "final_result",
            status="warn",
            summary="Root is 40% full.",
            findings=json.dumps([as_string, one_line]),
            topics=[],
        ),
    ]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", [])
        result = run(client, "night")
    assert result["status"] == "warn" and result["error"] is None
    assert result["steps"] == 2  # accepted on the first try: no validation retry
    assert [f["evidence"] for f in result["findings"]] == [FINDING["evidence"]] * 2
    assert all(f["verified"] for f in result["findings"])


def test_a_list_with_trailing_garbage_is_read_and_an_unreadable_one_is_explained(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    models.script = [
        tool("bash", command="df -h /"),
        tool(
            "final_result",
            status="warn",
            summary="Root.",
            findings=json.dumps([FINDING]) + "}",
            topics=[],
        ),
    ]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", [])
        result = run(client, "night")
        assert result["status"] == "warn" and result["steps"] == 2
        assert [f["title"] for f in result["findings"]] == [FINDING["title"]]
        models.script = [
            tool("bash", command="df -h /"),
            tool("final_result", status="warn", summary="Root.", findings="see above", topics=[]),
            finish("warn", "Root.", [FINDING]),
        ]
        result = run(client, "night")
        assert result["status"] == "warn" and result["findings"][0]["verified"]
        told = models.requests[-1]["text"]
        assert "`findings` must be a JSON array (a list), not a string" in told
        assert "'see above'" in told and '"severity": "warn"' in told


def summary_without(slug: str) -> Any:
    """A summary result whose topic list leaves `slug` out."""

    def step(messages: Any, info: Any) -> tuple[str, dict[str, Any]]:
        topics = [t for t in topics_of(messages) if t["slug"] != slug]
        return ("final_result", {"status": "warn", "summary": "Disk.", "topics": topics})

    return step


def test_the_summary_lists_every_check_with_the_status_of_its_latest_run(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    """A missing check is sent back once, then stored with the real status (`none`: no run in
    the period)."""
    script_shell.by_slug["storage:usage"] = (1, WARN_OUTPUT)
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", ["storage:usage", "docker:status"])
        run(client, "storage:usage")
        models.script = [summary_without("storage:usage"), finish("warn", "Disk.")]
        result = run(client, "night")
        topics = {t["slug"]: t for t in result["topics"]}
        assert list(topics) == ["storage:usage", "docker:status"]
        assert topics["storage:usage"]["status"] == "warn"
        assert topics["docker:status"]["status"] == "none"
        assert "storage:usage is missing" in models.requests[-1]["text"]
        run(client, "storage:usage")
        models.script = [summary_without("storage:usage"), summary_without("storage:usage")]
        again = run(client, "night")
        storage = next(t for t in again["topics"] if t["slug"] == "storage:usage")
        assert storage == {
            "slug": "storage:usage",
            "status": "warn",
            "clause": "(not in the summary)",
        }


def test_the_check_status_word_is_on_a_line_of_its_own_in_the_summary_input(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    from ai_server_monitor.jobs.runner import TopicLine

    script_shell.by_slug["storage:usage"] = (1, WARN_OUTPUT)
    models.script = [finish("warn", "Disk.")]
    with TestClient(make_app(bootstrap)) as client:
        make_summary(client, "night", ["storage:usage"])
        run(client, "storage:usage")
        run(client, "night")
    seen = models.requests[-1]
    section = seen["text"].split("(storage:usage)", 1)[1].split("## ", 1)[0]
    assert "\\nlatest run: warn\\n" in section and "runs in the period: 1 (1 warn)" in section
    assert "/dev/sda1 88%" in models.chunks[0]["text"]  # the output went to its chunk call
    assert "One word" in TopicLine.model_fields["status"].description
