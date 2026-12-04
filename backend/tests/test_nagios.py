"""The reader of a check script's output (Nagios plugin format)."""

from __future__ import annotations

import pytest

from ai_server_monitor.jobs.nagios import NO_DATA, ScriptResult, number, parse, parse_perf


def labels(result: ScriptResult) -> list[str]:
    return [m["label"] for m in result.perf]


@pytest.mark.parametrize(("code", "status"), [(0, "ok"), (1, "warn"), (2, "crit")])
def test_exit_code_is_the_status(code: int, status: str) -> None:
    result = parse("DISK x | used=1;;;;\n", code)
    assert result.status == status and result.error is None
    assert result.summary == "DISK x"


def test_unknown_other_codes_and_crashes_are_errors() -> None:
    assert parse("cannot reach it\nmore\n", 3).error == "UNKNOWN: cannot reach it"
    assert parse("boom", 7).error == "exit code 7: boom"
    assert parse("", 3).error == "UNKNOWN"
    assert parse("", 9).error == "exit code 9"
    killed = parse("half", -9)
    assert killed.status == "error" and killed.error == "exit code -9: half"
    assert parse("x", None).error == "stopped"
    for code in (3, 7, -9):
        assert parse("t | a=1", code).status == "error"


def test_timeout_and_failure_beat_the_exit_code() -> None:
    assert parse("part", None, timed_out=True, timeout_s=30).error == "timed out after 30s"
    assert parse("part", None, timed_out=True, timeout_s=0.5).error == "timed out after 0.5s"
    assert parse("part", 0, timed_out=True, timeout_s=3.0).status == "error"
    failed = parse("lots", None, failure="output over 32 MiB")
    assert failed.status == "error" and failed.error == "output over 32 MiB"
    assert failed.summary == "lots"
    assert parse("x", 0, failure="the host lacks bash").error == "the host lacks bash"


def test_no_output_and_no_data() -> None:
    for blank in ("", "\n", "  \n\n", "\r\n"):
        assert parse(blank, 0).error == "no output"
    only = parse("OK - fine\n\n\n", 0)
    assert only.status == "error" and only.error == NO_DATA
    assert only.summary == "OK - fine" and only.findings == [] and only.perf == []
    assert NO_DATA == "no data: the script printed only its status line"
    # a warn / crit with only a status line is also an error, with no finding
    crit = parse("CRIT - down", 2)
    assert crit.status == "error" and crit.error == NO_DATA and crit.findings == []
    # whitespace-only long text is not data
    assert parse("OK\n   \n\t\n", 0).error == NO_DATA


def test_perf_data_alone_is_data() -> None:
    result = parse("OK | load=0.5\n", 0)
    assert result.status == "ok" and result.error is None
    assert result.perf[0]["value"] == 0.5


def test_long_text_alone_is_data() -> None:
    result = parse("OK\nsome detail\n", 0)
    assert result.status == "ok" and result.findings == [] and result.perf == []


def test_status_text_is_line_one_without_perf_data_trimmed() -> None:
    result = parse("  DISK OK - free space: /  | /=1MB;2;3;0;9 \nx", 0)
    assert result.summary == "DISK OK - free space: /"
    assert result.perf[0]["label"] == "/"
    assert parse("\nx", 0).summary == ""


def test_perf_fields() -> None:
    (m,) = parse_perf("time=0.5s;1;2;0;10")
    assert m == {
        "label": "time",
        "value": 0.5,
        "uom": "s",
        "warn": "1",
        "crit": "2",
        "warn_value": 1,
        "crit_value": 2,
        "min": 0,
        "max": 10,
    }
    (bare,) = parse_perf("n=3")
    assert bare["value"] == 3 and bare["uom"] == "" and bare["warn"] is None
    assert bare["warn_value"] is None and bare["min"] is None and bare["max"] is None
    (empty,) = parse_perf("n=3;;5")
    assert empty["warn"] is None and empty["crit"] == "5" and empty["crit_value"] == 5


@pytest.mark.parametrize("unit", ["s", "ms", "us", "%", "B", "KB", "MB", "GB", "TB", "c"])
def test_every_unit_of_measure(unit: str) -> None:
    (m,) = parse_perf(f"x=12.5{unit}")
    assert m["value"] == 12.5 and m["uom"] == unit


def test_ranges_stay_strings_and_plain_numbers_are_parsed() -> None:
    metrics = parse_perf("a=1;10:20;~:5 b=2;@1:3;10: c=3;-5;1.5 d=4;1e3;")
    a, b, c, d = metrics
    assert (a["warn"], a["warn_value"], a["crit"], a["crit_value"]) == ("10:20", None, "~:5", None)
    assert (b["warn"], b["warn_value"], b["crit"], b["crit_value"]) == ("@1:3", None, "10:", None)
    assert (c["warn_value"], c["crit_value"]) == (-5, 1.5)
    assert d["warn"] == "1e3" and d["warn_value"] == 1000.0


def test_undetermined_value_keeps_the_label() -> None:
    result = parse("OK | gpu=U;80;90 temp=40", 0)
    gpu = result.perf[0]
    assert gpu["label"] == "gpu" and gpu["value"] is None and gpu["warn"] == "80"
    assert labels(result) == ["gpu", "temp"]


def test_quoted_labels() -> None:
    metrics = parse_perf("'free space /var'=10MB;5;2 'it''s a=b'=1 'x y'=2s plain=3")
    assert labels(ScriptResult("ok", "", perf=metrics)) == [
        "free space /var",
        "it's a=b",
        "x y",
        "plain",
    ]
    assert metrics[0]["value"] == 10 and metrics[0]["uom"] == "MB"
    # a quoted label may contain = and spaces and still split from its value at the right =
    (m,) = parse_perf("'k=v w'=7;1;2")
    assert m["label"] == "k=v w" and m["value"] == 7 and m["warn"] == "1"


def test_garbage_tokens_are_skipped_and_never_fail_the_run() -> None:
    perf = "good=1 nonsense =5 x= y=abc z=1;;;;;;extra 'unclosed=2 'a'b=3 w=1GiB last=9"
    metrics = parse_perf(perf)
    assert [m["label"] for m in metrics] == ["good", "z", "last"]
    result = parse(f"OK | {perf}", 0)
    assert result.status == "ok" and result.error is None
    assert parse("OK | ||| = ;; '", 0).error == NO_DATA
    assert parse("OK | garbage only\ndetail", 0).perf == []


def test_numbers() -> None:
    assert number("12") == 12 and isinstance(number("12"), int)
    assert number("-1.50") == -1.5 and number(" 7 ") == 7
    assert number(".5") == 0.5 and number("1e-3") == 0.001
    for text in ("", "abc", "1:2", "10:", "@5", "~:5", "nan", "inf", "1,5"):
        assert number(text) is None


def test_finding_lines_group_evidence_under_their_tag() -> None:
    out = (
        "WARNING - 2 problems\n"
        "intro line ignored\n"
        "CRITICAL: disk /var full\n"
        "  /var 99%\n"
        "\n"
        "  /var/log 98%\n"
        "WARNING: swap used\n"
        "INFO:   fine otherwise  \n"
        "  note\n"
    )
    result = parse(out, 2)
    assert result.status == "crit"
    assert [(f["severity"], f["title"]) for f in result.findings] == [
        ("crit", "disk /var full"),
        ("warn", "swap used"),
        ("info", "fine otherwise"),
    ]
    first, second, third = result.findings
    assert first["evidence"] == ["  /var 99%", "  /var/log 98%"]
    assert second["evidence"] == [] and third["evidence"] == ["  note"]
    assert all(f["verified"] is True and f["detail"] == "" for f in result.findings)


def test_tags_are_only_recognised_at_the_start_of_a_line() -> None:
    result = parse("WARN\nx WARNING: not a tag\nwarning: nor this\n", 1)
    assert [f["title"] for f in result.findings] == ["WARN"]
    assert result.findings[0]["evidence"] == ["x WARNING: not a tag", "warning: nor this"]


def test_plain_warn_or_crit_plugin_gets_one_finding() -> None:
    result = parse("DISK WARNING - 91% used | used=91%;80;95\n/ 91%\n/home 85%\n", 1)
    (finding,) = result.findings
    assert finding == {
        "severity": "warn",
        "title": "DISK WARNING - 91% used",
        "detail": "",
        "evidence": ["/ 91%", "/home 85%"],
        "verified": True,
    }
    crit = parse("DOWN\nreason", 2)
    assert crit.findings[0]["severity"] == "crit"


def test_ok_plugin_has_no_finding_but_info_lines_are_findings() -> None:
    assert parse("OK\nall good\n", 0).findings == []
    assert [f["severity"] for f in parse("OK\nINFO: a note\nline\n", 0).findings] == ["info"]


def test_a_tagged_line_suppresses_the_single_finding() -> None:
    result = parse("CRIT\nINFO: only info\n", 2)
    assert [f["severity"] for f in result.findings] == ["info"]


def test_findings_of_an_error_run_are_kept() -> None:
    result = parse("UNKNOWN\nWARNING: partial\n", 3)
    assert result.status == "error" and [f["title"] for f in result.findings] == ["partial"]


def test_crlf_cr_and_trailing_blank_lines() -> None:
    result = parse("OK - x | a=1;2;3\r\nWARNING: w\r\n  e\r\n\r\n\r\n", 0)
    assert result.summary == "OK - x" and result.perf[0]["crit"] == "3"
    assert result.findings[0]["title"] == "w" and result.findings[0]["evidence"] == ["  e"]
    assert parse("OK\rdetail\r", 0).error is None


def test_perf_data_after_a_bar_in_the_long_text_runs_to_the_end() -> None:
    out = (
        "OK - 3 disks\n"
        "WARNING: one is slow\n"
        "details here | /=10MB;80;90;0;100\n"
        "'/var'=20MB;80;90\n"
        "/home=5MB\n"
    )
    result = parse(out, 0)
    assert labels(result) == ["/", "/var", "/home"]
    assert result.findings[0]["evidence"] == ["details here "]
    # the status line's perf data comes first
    both = parse("OK | first=1\nlong | second=2\nthird=3", 0)
    assert labels(both) == ["first", "second", "third"]


def test_bar_ends_the_long_text_even_when_nothing_precedes_it() -> None:
    result = parse("OK\n| x=1\ny=2\nlater", 0)
    assert labels(result) == ["x", "y"] and result.findings == []
    assert result.error is None


def test_non_ascii_and_odd_whitespace() -> None:
    result = parse("OK - temperatur 21 °C | 'Temperatur °C'=21;30\n", 0)
    assert result.summary == "OK - temperatur 21 °C"
    assert result.perf[0]["label"] == "Temperatur °C"
    tab = parse("OK |\ta=1\t b=2\n", 0)
    assert labels(tab) == ["a", "b"]


def test_results_are_frozen() -> None:
    result = parse("OK | a=1", 0)
    with pytest.raises(AttributeError):
        result.status = "crit"  # type: ignore[misc]
