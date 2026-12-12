"""Saving a run or a comparison as JSON or PDF: what each file holds, the names it is saved under,
and a PDF drawn from runs of every shape (old runs without levels, info or readings, failed models,
decision models, long names, text the font cannot draw). Every model, host and number is made up."""

from __future__ import annotations

import asyncio
import base64
import io
import itertools
import json
from typing import Any

import pytest
from PIL import Image
from pypdf import PdfReader

from ai_server_monitor.benchmarks import export
from ai_server_monitor.config import Bootstrap

from .test_benchmark_attempts import _rating
from .test_benchmark_runner import _scenarios
from .test_benchmark_service import (
    Backends,
    _answers,
    _app,
    _client,
    _finished,
    _pick,
    _until,
)
from .test_chat import FakeLLM, call

# --------------------------------------------------------------------------- invented runs


def _reading(avg: float, peak: float) -> dict[str, float]:
    return {"avg": avg, "peak": peak}


def _facts() -> dict[str, Any]:
    return {
        "backend": "ollama",
        "version": "0.99.1",
        "quantization": "Q4_K_M",
        "parameter_size": "8.0B",
        "context_max": 32768,
        "context_loaded": 8192,
        "sampling": {
            "temperature": {
                "setting": "auto",
                "value": 0.8,
                "source": "ollama",
                "text": "0.8 (Ollama default)",
            },
            "top_p": {"setting": 0.95, "value": 0.95, "source": "set", "text": "0.95 (set)"},
        },
        "gpus": ["Demo Accelerator 9000"],
    }


def _level(
    level: str | None, score: float, *, attempts: int = 1, hardware: bool = True
) -> dict[str, Any]:
    many = attempts > 1
    return {
        "id": 1,
        "position": 0,
        "level": level,
        "scores": {"tools": score, "dialog_short": score - 30},
        "speed": {
            "tokens_per_s": 42.5,
            "ttft_ms": 310,
            "wall_s": 75.0,
            "completion_tokens": 900,
            "requests": 12,
        },
        "verdict": {
            "worker": {"fits": True, "reason": "every category reaches the pass score"},
            "main": {"fits": False, "reason": "Short dialogs are below it"},
            "decision": {"fits": None, "reason": "no scenarios"},
        },
        "invalid": None,
        "summary": {
            "score": score,
            "score_range": [score - 5, score + 3] if many else None,
            "pass_rate": 75.0,
            "median_s": 9.14,
            "time_range": [7.2, 125.0] if many else None,
            "tokens_out": 4200,
            "reasoning_chars": 1234567,
            "empty": 1,
            "limit": 0,
            "failed": 2,
            "attempts": attempts,
        },
        "spread": {
            "scores": {"tools": [score - 5, score + 3]},
            "tokens_per_s": [38.0, 47.1],
            "ttft_ms": None,
        }
        if many
        else None,
        "hardware": {
            "n": 30,
            "gpu_util": _reading(74, 98),
            "vram_used": _reading(9e9, 12e9),
            "vram_total": 25_769_803_776,
            "power_w": None,
            "cpu": _reading(22, 61),
            "ram_used": _reading(8e9, 10.1e9),
            "ram_total": 34_359_738_368,
        }
        if hardware
        else None,
    }


def _model(model_id: int, name: str, levels: list[dict[str, Any]], **over: Any) -> dict[str, Any]:
    return {
        "id": model_id,
        "run_id": 1,
        "position": 0,
        "base_url": "http://llama.test:8080/v1",
        "model": name,
        "role": "chat",
        "status": "done",
        "phase": "",
        "levels": levels,
        "levels_note": None,
        "facts": _facts(),
        "error": None,
        **over,
    }


def _run(run_id: int, models: list[dict[str, Any]], **over: Any) -> dict[str, Any]:
    return {
        "id": run_id,
        "status": "done",
        "started_at": 1_700_000_000.0,
        "finished_at": 1_700_000_900.0,
        "judge": "judge-m",
        "pass_score": 70,
        "levels": ["none", "high"],
        "attempts": 3,
        "error": None,
        "models": models,
        **over,
    }


def _stat(
    model_id: int, level: str | None, scenario: str, score: float, **over: Any
) -> dict[str, Any]:
    return {
        "model_id": model_id,
        "level": level,
        "scenario_id": scenario,
        "category": "tools",
        "title": f"Scenario {scenario}",
        "score": score,
        "score_range": [score - 10, score + 5],
        "median_s": 8.0,
        "time_range": None,
        "attempts": 3,
        "failed": 0,
        **over,
    }


_made = itertools.count()


def _png(width: int = 920, height: int = 500) -> bytes:
    """A picture like the page's charts (invented: a flat colour, a new one each time, so the
    PDF keeps every one instead of one shared copy), as a PNG."""
    out = io.BytesIO()
    n = next(_made)
    Image.new("RGB", (width, height), (200 + n % 50, 230, 150 + n // 50 % 100)).save(
        out, format="PNG"
    )
    return out.getvalue()


def _charts(model_id: int, *levels: str | None, power: bool = True) -> export.Charts:
    """The charts the page draws of one model: for each level the load and, with a GPU that
    reports it, the power."""
    return {(model_id, level): [_png() for _ in range(2 if power else 1)] for level in levels}


def _images(pdf: bytes) -> int:
    return sum(len(page.images) for page in PdfReader(io.BytesIO(pdf)).pages)


def _text(pdf: bytes) -> str:
    reader = PdfReader(io.BytesIO(pdf))
    return "\n".join(page.extract_text() for page in reader.pages)


def _flat(pdf: bytes) -> str:
    return " ".join(_text(pdf).split())


# --------------------------------------------------------------------------- the numbers


def test_numbers_are_written_as_the_page_writes_them() -> None:
    assert export._seconds(9.14) == "9.1 s" and export._seconds(20.4) == "20 s"
    assert export._seconds(125.0) == "2 min 5 s"
    assert export._bytes(12e9) == "12.0 GB" and export._bytes(999) == "999 B"
    assert export._bytes(250e6) == "250 MB" and export._bytes(1_500) == "1.5 KB"
    assert export._with_range("75", [55, 95], export._whole) == "75 (55–95)"
    assert export._with_range("75", None, export._whole) == "75"
    assert export._count(1234567) == "1,234,567"
    assert export._label("dialog_short") == "Short dialogs"
    assert export._label("brand_new") == "brand new"


def test_a_row_is_a_model_at_a_level_and_a_name_on_two_servers_says_its_server() -> None:
    run = _run(
        1,
        [
            _model(11, "demo-a", [_level("none", 90), _level("high", 95)], server="alpha"),
            _model(12, "demo-a", [_level("high", 80)], server="beta"),
            _model(13, "demo-b", [], role="decision", server=None),
        ],
    )
    entries = export._entries(run)
    assert [e["label"] for e in entries] == [
        "demo-a on alpha · none",
        "demo-a on alpha · high",
        "demo-a on beta · high",
        "demo-b (decision model)",
    ]
    # each row is found by its model, not by its name
    assert export._level_in(run, entries[1])["scores"]["tools"] == 95
    assert export._level_in(run, entries[2])["scores"]["tools"] == 80
    assert export._level_in(run, entries[3]) is None
    # a model played at an address no server has is told apart by the address
    other = _run(2, [_model(21, "demo-a", [], server=None), _model(22, "demo-a", [])])
    assert export._entries(other)[0]["label"] == "demo-a on http://llama.test:8080/v1"


# --------------------------------------------------------------------------- the PDF


def test_a_run_pdf_tells_the_run_in_full() -> None:
    run = _run(7, [_model(71, "demo-large", [_level("none", 92, attempts=3), _level("high", 60)])])
    stats = [
        _stat(71, "none", "chat", 91.0),
        _stat(71, "none", "tools", 40.0, failed=2),
        _stat(71, "high", "chat", 88.0, score_range=None, attempts=1),
    ]
    pdf = export.run_pdf(run, stats, _charts(71, "none", "high"))
    assert pdf.startswith(b"%PDF")
    reader = PdfReader(io.BytesIO(pdf))
    assert reader.metadata.title == "Benchmark run #7"
    text = _flat(pdf)
    assert "Benchmark run #7" in text and "page 1 of" in text
    # the charts of the model page, the load and the power, for each of the two levels
    assert "Hardware over time" in text and _images(pdf) == 4
    assert "demo-large · none" in text and "demo-large · high" in text
    assert "2023-11-14 22:13 UTC" in text  # started, in UTC
    for heading in (
        "Setup",
        "Verdicts",
        "Scores",
        "Speed",
        "Levels",
        "Hardware",
        "Model info",
        "Scenarios",
    ):
        assert heading in text
    assert "demo-large · none" in text and "demo-large · high" in text
    assert "worker fits: every category reaches the pass score" in text
    assert "main does not fit: Short dialogs are below it" in text
    assert "change filing not rated: no scenarios" in text
    assert "92 (87–95)" in text  # the median of three attempts with its lowest and highest
    assert "42.5 (38.0–47.1) tok/s" in text
    assert "1 min 15 s · 12 requests" in text
    assert "score 92 (87–95) · pass 75 %" in text and "1,234,567 chars of reasoning" in text
    assert "empty 1 · cut off 0 · failed 2" in text
    assert "98 % (avg 74 %)" in text and "12.0 GB of 25.8 GB" in text
    assert "Ollama 0.99.1" in text and "Q4_K_M" in text and "0.8 (Ollama default)" in text
    assert "Demo Accelerator 9000" in text
    assert "Scenario chat" in text and "40 (30–45) · 2 failed" in text


def test_the_typed_context_size_is_a_row_of_the_model_info_with_or_without_old_facts() -> None:
    with_facts = _model(11, "demo-new", [_level(None, 80, hardware=False)], context_size=16384)
    only_size = _model(
        12, "demo-bare", [_level(None, 80, hardware=False)], context_size=8192, facts=None
    )
    old = _model(13, "demo-old", [_level(None, 80, hardware=False)], facts=None)
    assert ("context size", "16,384 tokens") in export._facts(with_facts)
    assert ("context at the time", "32,768 tokens at most · 8,192 loaded") in export._facts(
        with_facts
    )
    assert export._facts(only_size) == [("context size", "8,192 tokens")]
    assert export._facts(old) == [("model info", "not recorded for this run")]
    text = _flat(export.run_pdf(_run(3, [with_facts, only_size]), []))
    assert "context size" in text and "16,384 tokens" in text and "8,192 tokens" in text


def test_a_run_pdf_of_a_run_from_before_says_what_was_not_recorded() -> None:
    old = _model(11, "demo-old", [_level(None, 80, hardware=False)], facts=None)
    old["levels"][0]["summary"] = None
    old["levels"][0]["speed"] = None
    old["levels"][0]["verdict"] = None
    failed = _model(
        12,
        "demo-failed",
        [],
        status="failed",
        error="connection refused",
        levels_note="played at fewer levels",
    )
    run = _run(
        3,
        [old, failed],
        levels=None,
        attempts=None,
        error="the host restarted",
        status="interrupted",
    )
    text = _flat(export.run_pdf(run, []))
    assert "as configured" in text and "1" in text
    assert "not recorded for this run" in text
    assert "the host restarted" in text
    assert (
        "demo-failed: played at fewer levels" in text and "demo-failed: connection refused" in text
    )
    assert (
        "Hardware" not in text
        and "Speed" not in text
        and "Levels" not in text.replace("thinking levels", "")
    )
    assert "Scenarios" not in text


def test_a_pdf_breaks_long_words_and_drops_control_characters() -> None:
    name = "demo-" + "x" * 90 + "\x00\x07 café"
    run = _run(4, [_model(41, name, [_level("none", 80)])])
    text = _text(export.run_pdf(run, []))
    assert "café" in text and "\x00" not in text and "\x07" not in text
    assert "x" * 30 in text.replace("\n", "")


# invented text in the scripts a model writes; each is read back from the PDF
SCRIPTS = {
    "Cyrillic": "Тестовая модель",
    "Greek": "δοκιμαστικό μοντέλο",
    "Chinese": "示例模型名称",
    "Japanese": "テストのモデル ひらがな",
    "Korean": "시험 모델",
    "Arabic": "نموذج تجريبي",
    "Hebrew": "מודל לדוגמה",
    "emoji": "😀🚀✅",
}


@pytest.mark.parametrize("script", SCRIPTS)
def test_a_pdf_shows_text_in_any_script_as_it_was_written(script: str) -> None:
    written = SCRIPTS[script]
    run = _run(4, [_model(41, f"demo {written} end", [_level("none", 80)])], judge=written)
    text = _flat(export.run_pdf(run, []))
    assert f"demo {written} end" in text
    # no glyph is replaced by a question mark: the only ones are those of the PDF's own words
    plain = _run(4, [_model(41, "demo x end", [_level("none", 80)])], judge="x")
    assert text.count("?") == _flat(export.run_pdf(plain, [])).count("?")


def test_text_in_every_script_is_drawn_in_a_heading_in_bold_and_in_a_table_cell() -> None:
    every = " ".join(SCRIPTS.values())
    run = _run(4, [_model(41, every, [_level("none", 80)])])
    text = _flat(export.run_pdf(run, [_stat(41, "none", "chat", 80.0, title=every)]))
    for written in SCRIPTS.values():  # in the heading, the verdicts, the scores, the scenarios
        assert text.count(written) >= 3, written
    plain = _run(4, [_model(41, "x", [_level("none", 80)])])
    plain_text = _flat(export.run_pdf(plain, [_stat(41, "none", "chat", 80.0, title="x")]))
    assert text.count("?") == plain_text.count("?")


def test_a_pdf_of_many_scenarios_runs_over_pages_and_repeats_the_heading_row() -> None:
    run = _run(5, [_model(51, "demo-many", [_level("none", 80)])])
    stats = [_stat(51, "none", f"s{i:03d}", 50 + i % 50) for i in range(150)]
    pdf = export.run_pdf(run, stats)
    reader = PdfReader(io.BytesIO(pdf))
    assert len(reader.pages) >= 3
    pages = [page.extract_text() for page in reader.pages]
    assert all(f"of {len(reader.pages)}" in p for p in pages)
    # every page of the scenarios table starts again with its heading row
    assert sum("scenario" in p and "Run #5" in p for p in pages) >= 2


def _result(model: dict[str, Any], run: dict[str, Any], **over: Any) -> dict[str, Any]:
    """A compared result as the comparison sends it: the model with the head of its run, and how
    many scenarios each level left out."""
    head = {k: v for k, v in run.items() if k != "models"}
    levels = [{**lv, "left_out": lv.get("left_out", 0)} for lv in model["levels"]]
    return {**model, "run_id": run["id"], "run": head, "levels": levels, **over}


def test_a_comparison_pdf_puts_the_results_side_by_side_a_column_each() -> None:
    a = _run(1, [], attempts=3)
    b = _run(2, [], attempts=1, pass_score=60)
    first = _result(
        _model(11, "demo-a", [_level("none", 92, attempts=3), _level("high", 60)]),
        a,
        server="alpha",
    )
    second = _result(
        _model(21, "demo-a", [{**_level("none", 55), "left_out": 1}]), b, server="beta"
    )
    failed = _result(
        _model(22, "demo-c", [], status="error", error="the server did not answer"),
        b,
        server="beta",
    )
    stats = [
        _stat(11, "none", "chat", 91.0),
        _stat(11, "high", "chat", 61.0),
        _stat(21, "none", "chat", 52.0, score_range=None, attempts=1, failed=1),
        _stat(21, "none", "only-b", 30.0),
    ]
    charts = {**_charts(11, "none"), **_charts(11, "high", power=False), **_charts(21, "none")}
    comparison = {"results": [first, second, failed], "scenarios": stats, "shared": ["chat"]}
    pdf = export.compare_pdf(comparison, charts)
    reader = PdfReader(io.BytesIO(pdf))
    assert reader.metadata.title == "Benchmark results side by side"
    text = _flat(pdf)
    # a column to each result at each level it played, one to a result that played none
    assert "Results side by side" in text and "run #1" in text and "run #2" in text
    assert "alpha · none" in text and "alpha · high" in text and "beta · none" in text
    assert "demo-c" in text and "the server did not answer" in text
    assert "left out" in text and "1 scenarios" in text
    # what each column recorded: its hardware figures and model info, and the charts
    assert "Hardware" in text and "GPU busy 98 % (avg 74 %)" in text
    assert "VRAM 12.0 GB of 25.8 GB" in text
    assert "Model info" in text and "Ollama 0.99.1" in text and "Q4_K_M" in text
    assert "Hardware over time" in text and "demo-a · alpha · none · run #1" in text
    assert "demo-a · beta · none · run #2" in text and _images(pdf) == 5  # 2 + 1 (no power) + 2
    assert "worker fits" in text and "worker fits:" not in text  # no reasons side by side
    # the shared scenarios first, then the ones not every column played
    assert "Scenarios" in text and "52 · 1 failed" in text
    assert "Not in all results" in text and "Scenario only-b" in text
    assert text.index("Scenario chat") < text.index("Not in all results")
    assert text.index("Not in all results") < text.index("Scenario only-b")
    assert "—" in text  # the column of the failed model played nothing


def test_a_comparison_whose_columns_played_the_same_scenarios_has_no_list_apart() -> None:
    run = _run(3, [], attempts=1)
    one = _result(_model(31, "demo-a", [_level("none", 80)], server=None), run)
    two = _result(_model(32, "demo-b", [_level("none", 70)], server=None), run)
    stats = [_stat(31, "none", "chat", 80.0), _stat(32, "none", "chat", 70.0)]
    text = _flat(
        export.compare_pdf({"results": [one, two], "scenarios": stats, "shared": ["chat"]})
    )
    assert "Not in all results" not in text and "left out" not in text
    # a model at an address no server has is shown at the address; no charts were sent
    assert "http://llama.test:8080/v1" in text and "the charts come from the page" in text


def test_a_pdf_asked_for_without_charts_says_where_the_charts_come_from() -> None:
    run = _run(7, [_model(71, "demo-large", [_level("none", 92), _level("high", 60)])])
    pdf = export.run_pdf(run, [])
    text = _flat(pdf)
    assert "Hardware over time" in text and "the charts come from the page" in text
    assert _images(pdf) == 0
    # a run with no readings has no charts to miss
    old = _run(3, [_model(11, "demo-old", [_level(None, 80, hardware=False)])])
    assert "Hardware over time" not in _flat(export.run_pdf(old, []))
    # with the charts the line is not there
    assert "the charts come from the page" not in _flat(
        export.run_pdf(run, [], _charts(71, "none", "high"))
    )


def test_charts_stand_two_by_two_under_their_model_and_level_and_run_over_pages() -> None:
    levels = [f"level {i}" for i in range(12)]
    run = _run(8, [_model(81, "demo-wide", [_level(lv, 80) for lv in levels])])
    charts = _charts(81, *levels)
    charts[(81, "level 3")] = [_png(), _png(), _png()]  # three: the third goes to a row of its own
    charts[(999, "none")] = [_png()]  # a model that is not in the run has no place in it
    pdf = export.run_pdf(run, [], charts)
    assert _images(pdf) == 12 * 2 + 1
    assert len(PdfReader(io.BytesIO(pdf)).pages) >= 3
    assert "demo-wide · level 11" in _flat(pdf)


def test_a_chart_is_a_png_whatever_its_size() -> None:
    assert export.png_size(_png(40, 30)) == (40, 30)
    for bad in (b"", b"GIF89a" + bytes(40), _png()[:20], export.PNG_SIGNATURE + bytes(10)):
        with pytest.raises(ValueError, match="not a PNG"):
            export.png_size(bad)


# --------------------------------------------------------------------------- the files


def _two_runs(client: Any) -> list[int]:
    _app(client).benchmarks._scenarios = _scenarios()
    ids = []
    for _ in range(2):
        body = _pick("bench-a", levels=("none", "high"), attempts=1)
        ids.append(
            _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])["id"]
        )
    return ids


def _backends() -> Backends:
    return Backends(
        **{
            "bench-a": FakeLLM(*_answers().script * 4),
            "judge": FakeLLM(*[call("final_result", _rating(0.8)) for _ in range(8)]),
        }
    )


def test_a_run_is_saved_as_json_with_everything_stored(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, _backends()) as client:
        [first, _] = _two_runs(client)
        got = client.get(f"/api/benchmarks/runs/{first}/export", params={"format": "json"})
        assert got.status_code == 200
        assert got.headers["content-type"] == "application/json"
        assert (
            got.headers["content-disposition"]
            == f'attachment; filename="benchmark-run-{first}.json"'
        )
        body = json.loads(got.content)
        assert (
            body["export"]["kind"] == "benchmark-run"
            and body["export"]["format"] == export.EXPORT_FORMAT
        )
        assert body["export"]["exported_at"].endswith("+00:00") and body["export"]["app_version"]
        run = body["run"]
        assert run["id"] == first and run["judge"] and run["pass_score"] > 0
        [model] = run["models"]
        assert [lv["level"] for lv in model["levels"]] == ["none", "high"]
        # each scenario with its checks, its transcript, its rating; and the readings of each level
        assert model["scenarios"] and all(
            s["transcript"] and "checks" in s for s in model["scenarios"]
        )
        assert {s["level"] for s in model["scenarios"]} == {"none", "high"}
        assert [lv["level"] for lv in model["hardware"]["levels"]] == ["none", "high"]
        # the file is the same data as the model's own endpoint, and it is text a person can read
        assert (
            model["scenarios"]
            == client.get(f"/api/benchmarks/models/{model['id']}").json()["scenarios"]
        )
        assert b"\n  " in got.content


def test_json_is_what_is_sent_when_no_format_is_asked_for(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, _backends()) as client:
        [first, _] = _two_runs(client)
        got = client.get(f"/api/benchmarks/runs/{first}/export")
        assert got.headers["content-type"] == "application/json"
        assert (
            client.get(f"/api/benchmarks/runs/{first}/export", params={"format": "xml"}).status_code
            == 422
        )


def test_a_run_is_saved_as_pdf(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, _backends()) as client:
        [first, _] = _two_runs(client)
        got = client.get(f"/api/benchmarks/runs/{first}/export", params={"format": "pdf"})
        assert got.status_code == 200
        assert got.headers["content-type"] == "application/pdf"
        assert (
            got.headers["content-disposition"]
            == f'attachment; filename="benchmark-run-{first}.pdf"'
        )
        text = _flat(got.content)
        assert (
            f"Benchmark run #{first}" in text
            and "bench-a · none" in text
            and "bench-a · high" in text
        )
        assert "Scenarios" in text


def test_a_run_that_is_not_there_is_not_found(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, Backends()) as client:
        for kind in ("json", "pdf"):
            got = client.get("/api/benchmarks/runs/999/export", params={"format": kind})
            assert got.status_code == 404


def _model_ids(client: Any, run_id: int) -> list[int]:
    return [m["id"] for m in client.get(f"/api/benchmarks/runs/{run_id}").json()["models"]]


def _sent(model_id: int, *levels: str | None) -> dict[str, Any]:
    """What the page sends with the PDF request: its charts, a load and a power chart a level."""
    return {
        "charts": [
            {"model_id": model_id, "level": level, "image": base64.b64encode(_png()).decode()}
            for level in levels
            for _ in range(2)
        ]
    }


def test_the_page_sends_its_charts_and_they_are_in_the_pdf(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, _backends()) as client:
        [first, second] = _two_runs(client)
        [model] = _model_ids(client, first)
        url = f"/api/benchmarks/runs/{first}/export"
        got = client.post(url, json=_sent(model, "none", "high"))
        assert got.status_code == 200
        assert got.headers["content-type"] == "application/pdf"
        assert got.headers["content-disposition"] == (
            f'attachment; filename="benchmark-run-{first}.pdf"'
        )
        assert _images(got.content) == 4
        text = _flat(got.content)
        assert "bench-a · none" in text and "Scenarios" in text
        # the same run asked for with no body of charts: the tables only
        assert _images(client.post(url, json={}).content) == 0
        assert _images(client.get(url, params={"format": "pdf"}).content) == 0
        # a comparison takes the charts of the results it compares
        [other] = _model_ids(client, second)
        sent = _sent(model, "none")["charts"] + _sent(other, "none")["charts"]
        both = client.post(
            "/api/benchmarks/compare/export", params={"ids": [model, other]}, json={"charts": sent}
        )
        assert both.status_code == 200 and _images(both.content) == 4
        assert both.headers["content-disposition"].endswith(f'-{model}-{other}.pdf"')


def test_a_chart_that_is_not_a_png_picture_is_refused(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, _backends()) as client:
        [first, second] = _two_runs(client)
        [model] = _model_ids(client, first)
        url = f"/api/benchmarks/runs/{first}/export"
        text = base64.b64encode(b"not a picture").decode()
        for image in (text, "###", 7):
            bad = {"charts": [{"model_id": model, "level": "none", "image": image}]}
            assert client.post(url, json=bad).status_code == 422
        assert client.post(url, json={"charts": [{"level": "none"}]}).status_code == 422
        both = {"ids": [model, *_model_ids(client, second)]}
        bad = {"charts": [{"model_id": model, "image": text}]}
        assert (
            client.post("/api/benchmarks/compare/export", params=both, json=bad).status_code == 422
        )
        assert client.post("/api/benchmarks/runs/999/export", json={}).status_code == 404


def test_a_comparison_is_saved_as_json_and_as_pdf(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, _backends()) as client:
        [run_a, run_b] = _two_runs(client)
        [[first], [second]] = [_model_ids(client, run_a), _model_ids(client, run_b)]
        params = {"ids": [second, first]}
        got = client.get("/api/benchmarks/compare/export", params={**params, "format": "json"})
        assert got.headers["content-disposition"] == (
            f'attachment; filename="benchmark-compare-{second}-{first}.json"'
        )
        body = json.loads(got.content)
        assert body["export"]["kind"] == "benchmark-comparison"
        assert body["comparison"] == client.get("/api/benchmarks/compare", params=params).json()
        pdf = client.get("/api/benchmarks/compare/export", params={**params, "format": "pdf"})
        assert pdf.headers["content-type"] == "application/pdf"
        assert pdf.headers["content-disposition"].endswith(f'-{second}-{first}.pdf"')
        text = _flat(pdf.content)
        assert f"run #{run_b}" in text and f"run #{run_a}" in text and "ollama · none" in text
        assert text.index(f"run #{run_b}") < text.index(f"run #{run_a}")  # in the order asked
        # one result at two levels is two columns: enough to compare
        assert client.get("/api/benchmarks/compare/export", params={"ids": [first]}).is_success
        missing = client.get("/api/benchmarks/compare/export", params={"ids": [first, 999]})
        assert missing.status_code == 404


@pytest.mark.parametrize("kind", ["json", "pdf"])
def test_a_run_still_going_cannot_be_saved_nor_compared_until_it_has_ended(
    bootstrap: Bootstrap, kind: str
) -> None:
    release = asyncio.Event()
    backends = _backends()

    async def hold(model: str) -> None:
        await release.wait()

    with _client(bootstrap, backends) as client:
        [ended, _] = _two_runs(client)  # two runs that have ended
        [first] = _model_ids(client, ended)
        backends.hold = hold
        running = client.post("/api/benchmarks/runs", json=_pick("bench-a")).json()["id"]
        _until(client, running, lambda r: "scenario 1/" in r["models"][0]["phase"])
        got = client.get(f"/api/benchmarks/runs/{running}/export", params={"format": kind})
        assert got.status_code == 409 and f"Run #{running} is still running" in got.json()["detail"]
        [going] = _model_ids(client, running)
        both = {"ids": [first, going], "format": kind}
        assert client.get("/api/benchmarks/compare/export", params=both).status_code == 409
        if kind == "pdf":
            held = client.post(f"/api/benchmarks/runs/{running}/export", json={})
            assert held.status_code == 409 and "is still running" in held.json()["detail"]
            assert (
                client.post(
                    "/api/benchmarks/compare/export", params={"ids": [first, going]}, json={}
                ).status_code
                == 409
            )
        assert client.get(
            f"/api/benchmarks/runs/{ended}/export", params={"format": kind}
        ).is_success
        # stopped, it can be saved, and compared
        assert client.post(f"/api/benchmarks/runs/{running}/stop").status_code == 200
        _finished(client, running)
        assert client.get(
            f"/api/benchmarks/runs/{running}/export", params={"format": kind}
        ).is_success
        assert client.get("/api/benchmarks/compare/export", params=both).is_success
        if kind == "pdf":  # the page's own request (with its charts) is held back the same way
            assert client.post(f"/api/benchmarks/runs/{running}/export", json={}).is_success
