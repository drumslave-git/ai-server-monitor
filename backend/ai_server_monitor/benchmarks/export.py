"""Saving a run or a comparison of stored results: a JSON file with everything stored, and a PDF
with the tables of the page (setup, verdicts, scores, speed, levels, hardware, model info, every
scenario; a comparison has a column to each result at each level it played). The PDF
is drawn with fpdf2; its tables are fpdf2's own (a row is never split across pages, the heading
row repeats on every page). Both take the plain dicts the API models dump to."""

from __future__ import annotations

import io
import re
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fpdf import FPDF
from fpdf.fonts import FontFace

from .. import __version__
from .score import LABELS, ROLE_LABELS

FONT_DIR = Path(__file__).parent / "fonts"
FALLBACK_FONTS = [
    ("arabic", "NotoSansArabic.ttf"),
    ("cjk", "NotoSansSC.ttf"),  # Chinese, kana
    ("hangul", "NotoSansKR.ttf"),
    ("emoji", "NotoEmoji.ttf"),  # black and white
]
"""After DejaVu Sans (Latin, Greek, Cyrillic, Hebrew and more): the Noto fonts for what it lacks."""
EXPORT_FORMAT = 1
"""The version of the JSON layout; raised when a key changes meaning."""

RGB = tuple[int, int, int]
INK: RGB = (24, 24, 27)
MUTED: RGB = (92, 92, 102)
HEAD_FILL: RGB = (236, 239, 245)
RULE: RGB = (208, 211, 218)
TONES: dict[str, RGB] = {"ok": (22, 101, 52), "warn": (150, 84, 0), "crit": (176, 42, 32)}

Cell = str | tuple[str, str | None]
"""A cell: its text, or its text with a tone (ok, warn, crit)."""

Charts = dict[tuple[int, str | None], list[bytes]]
"""The charts of the model page as PNG pictures, in the order the page shows them, by the model
(its id in the run: a stored result) and the thinking level they were drawn for. The page draws
them (it sends them with the PDF request); this module only places them."""

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

_CTRL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


# ------------------------------------------------------------------------------------- JSON


def _stamp(kind: str) -> dict[str, Any]:
    return {
        "kind": kind,
        "format": EXPORT_FORMAT,
        "app_version": __version__,
        "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
    }


def run_json(run: dict[str, Any], hardware: dict[int, Any]) -> dict[str, Any]:
    """The run with, in each of its models, every scenario played (checks, rating, transcript)
    and the hardware readings of each level. `run["models"]` are model details."""
    models = [{**m, "hardware": hardware.get(m["id"])} for m in run["models"]]
    return {"export": _stamp("benchmark-run"), "run": {**run, "models": models}}


def compare_json(comparison: dict[str, Any]) -> dict[str, Any]:
    return {"export": _stamp("benchmark-comparison"), "comparison": comparison}


# ------------------------------------------------------------------------------------- numbers


def _with_range(text: str, rng: Sequence[float] | None, fmt: Callable[[float], str]) -> str:
    return f"{text} ({fmt(rng[0])}–{fmt(rng[1])})" if rng else text


def _whole(n: float) -> str:
    return f"{n:.0f}"


def _seconds(s: float) -> str:
    if s < 60:
        return f"{s:.1f} s" if s < 10 else f"{round(s)} s"
    minutes = int(s // 60)
    return f"{minutes} min {round(s - minutes * 60)} s"


def _bytes(n: float) -> str:
    """Decimal units, as the page shows them."""
    units = ["B", "KB", "MB", "GB", "TB"]
    size, i = abs(float(n)), 0
    while size >= 999.5 and i < len(units) - 1:
        size /= 1000
        i += 1
    return f"{size:.0f} {units[i]}" if i == 0 or size >= 99.95 else f"{size:.1f} {units[i]}"


def _count(n: int) -> str:
    return f"{n:,}"


def _dash(value: float | None, show: Callable[[float], str]) -> str:
    return "—" if value is None else show(value)


def _when(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%d %H:%M UTC")


def _attempts(run: dict[str, Any]) -> int:
    return run.get("attempts") or 1


def _label(category: str) -> str:
    return LABELS.get(category, category.replace("_", " "))


def _tone(score: float | None, pass_score: int) -> str | None:
    return None if score is None else ("ok" if score >= pass_score else "crit")


# ------------------------------------------------------------------------------------- matching


def _entries(run: dict[str, Any]) -> list[dict[str, Any]]:
    """The models of the run, each at each of its levels (a row of its tables). A model name the
    run played on two servers is told apart by the server."""
    names = [m["model"] for m in run["models"]]
    out: list[dict[str, Any]] = []
    for m in run["models"]:
        for level in [lv["level"] for lv in m["levels"]] or [None]:
            suffix = " (decision model)" if m["role"] == "decision" else ""
            where = f" on {_where(m)}" if names.count(m["model"]) > 1 else ""
            label = f"{m['model']}{where}{suffix}{f' · {level}' if level else ''}"
            out.append({"label": label, "model_id": m["id"], "level": level})
    return out


def _level_in(run: dict[str, Any], entry: dict[str, Any]) -> dict[str, Any] | None:
    model = next(m for m in run["models"] if m["id"] == entry["model_id"])
    return next((lv for lv in model["levels"] if lv["level"] == entry["level"]), None)


# ------------------------------------------------------------------------------------- the PDF


class _Doc(FPDF):
    def __init__(self, title: str) -> None:
        super().__init__(orientation="P", unit="mm", format="A4")
        self.set_margins(14, 14, 14)
        self.set_auto_page_break(True, margin=16)
        self.add_font("body", "", str(FONT_DIR / "DejaVuSans.ttf"))
        self.add_font("body", "B", str(FONT_DIR / "DejaVuSans-Bold.ttf"))
        # what DejaVu lacks is drawn from these, in this order; the Arabic one is shaped (joined
        # letters, right to left) by HarfBuzz
        for name, file in FALLBACK_FONTS:
            self.add_font(name, "", str(FONT_DIR / file))
        self.set_fallback_fonts([name for name, _ in FALLBACK_FONTS], exact_match=False)
        self.set_text_shaping(True)
        self.set_title(title)
        self.set_author("AI Server Monitor")
        self.set_creator(f"AI Server Monitor {__version__}")
        self.add_page()
        self.set_font("body", "", 9)
        self.set_text_color(*INK)

    def footer(self) -> None:
        self.set_y(-11)
        self.set_font("body", "", 7.5)
        self.set_text_color(*MUTED)
        self.cell(
            0, 5, f"AI Server Monitor {__version__} · page {self.page_no()} of {{nb}}", align="C"
        )

    def clean(self, text: str) -> str:
        """Control characters go; every other character stays as the model wrote it."""
        return _CTRL.sub("", text)

    def heading(self, text: str, note: str = "") -> None:
        # a heading is never left alone at the foot of a page
        if self.will_page_break(34):
            self.add_page()
        self.ln(4)
        self.set_font("body", "B", 12)
        self.set_text_color(*INK)
        self.cell(0, 7, self.clean(text), new_x="LMARGIN", new_y="NEXT")
        if note:
            self.set_font("body", "", 8)
            self.set_text_color(*MUTED)
            self.multi_cell(0, 4, self.clean(note), new_x="LMARGIN", new_y="NEXT")
        self.ln(1.5)
        self.set_font("body", "", 8.5)
        self.set_text_color(*INK)

    def grid(
        self, head: Sequence[str], rows: Sequence[Sequence[Cell]], widths: Sequence[float]
    ) -> None:
        """A table: the first column is the row's name. `widths` are shares of the page width."""
        total = sum(widths)
        with self.table(
            col_widths=tuple(w / total * 100 for w in widths),
            width=self.epw,
            line_height=4.4,
            padding=(1.2, 1.5),
            borders_layout="HORIZONTAL_LINES",
            headings_style=FontFace(emphasis="BOLD", fill_color=HEAD_FILL, color=INK),
            text_align="LEFT",
        ) as table:
            header = table.row()
            for h in head:
                header.cell(self.clean(h))
            for cells in rows:
                row = table.row()
                for c in cells:
                    text, tone = (c, None) if isinstance(c, str) else c
                    style = FontFace(color=TONES[tone]) if tone else None
                    row.cell(self.clean(text), style=style)


def _facts(model: dict[str, Any]) -> list[tuple[str, str]]:
    """The rows of "Model info" for a model of a run: the context size typed for it, the sampling
    and the GPUs; for a run from before 0.16.0 also what the backend said about the model (shown
    only when it is there)."""
    facts = model.get("facts")
    items: list[tuple[str, str]] = []
    if model.get("context_size"):
        items.append(("context size", f"{_count(model['context_size'])} tokens"))
    if not facts:
        return items or [("model info", "not recorded for this run")]
    server = " ".join(
        x
        for x in (
            {"ollama": "Ollama", "llama-server": "llama-server"}.get(facts.get("backend") or ""),
            facts.get("version"),
        )
        if x
    )
    if server:
        items.append(("server software", server))
    for label, key in (("quantization", "quantization"), ("parameters", "parameter_size")):
        if facts.get(key):
            items.append((label, facts[key]))
    context = " · ".join(
        x
        for x in (
            f"{_count(facts['context_max'])} tokens at most" if facts.get("context_max") else None,
            f"{_count(facts['context_loaded'])} loaded" if facts.get("context_loaded") else None,
        )
        if x
    )
    if context:
        items.append(("context at the time", context))
    sampling = facts["sampling"]
    items += [
        ("temperature", sampling.get("temperature", {}).get("text", "—")),
        ("top P", sampling.get("top_p", {}).get("text", "—")),
        ("top K", sampling.get("top_k", {}).get("text", "—")),
    ]
    if facts["gpus"]:
        items.append(("GPUs", ", ".join(facts["gpus"])))
    return items


def _peak(reading: dict[str, Any] | None, show: Callable[[float], str]) -> str:
    return f"{show(reading['peak'])} (avg {show(reading['avg'])})" if reading else "—"


def _memory(reading: dict[str, Any] | None, total: int | None) -> str:
    if not reading:
        return "—"
    return f"{_bytes(reading['peak'])} of {_bytes(total)}" if total else _bytes(reading["peak"])


def _fit_lines(level: dict[str, Any] | None, detail: bool) -> str:
    if level is None:
        return "—"
    lines = []
    for role, fit in (level.get("verdict") or {}).items():
        word = "not rated" if fit["fits"] is None else "fits" if fit["fits"] else "does not fit"
        why = f": {fit['reason']}" if detail else ""
        lines.append(f"{ROLE_LABELS.get(role, role)} {word}{why}")
    return "\n".join(lines) or "—"


def _speed_text(lv: dict[str, Any], full: bool) -> str:
    """Tokens per second and time to the first token (with their range over the attempts); in
    `full` also the time and requests."""
    sp, spread = lv.get("speed"), lv.get("spread") or {}
    if not sp:
        return "—"

    def part(n: float | None, rng: Any, unit: str, digits: int) -> str:
        if n is None:
            return "—"
        text = _with_range(f"{n:.{digits}f}", rng, lambda x: f"{x:.{digits}f}")
        return f"{text} {unit}"

    rate = part(sp["tokens_per_s"], spread.get("tokens_per_s"), "tok/s", 1)
    first = part(sp["ttft_ms"], spread.get("ttft_ms"), "ms", 0)
    text = f"{rate} · {first}"
    return f"{text}\n{_seconds(sp['wall_s'])} · {sp['requests']} requests" if full else text


def _level_text(lv: dict[str, Any], full: bool) -> str:
    """What a level did over its scenarios; in `full` also the reasoning and the answers that
    went wrong."""
    s = lv.get("summary")
    if not s:
        return "—"
    score = "—" if s["score"] is None else _with_range(_whole(s["score"]), s["score_range"], _whole)
    median = (
        "—"
        if s["median_s"] is None
        else _with_range(_seconds(s["median_s"]), s["time_range"], _seconds)
    )
    lines = [
        f"score {score} · pass {_dash(s['pass_rate'], lambda x: f'{x:.0f} %')}",
        f"median {median} · {_count(s['tokens_out'])} tokens out",
    ]
    if full:
        lines.append(f"{_count(s['reasoning_chars'])} chars of reasoning")
        lines.append(f"empty {s['empty']} · cut off {s['limit']} · failed {s['failed']}")
    return "\n".join(lines)


def _title_block(doc: _Doc, title: str) -> None:
    doc.alias_nb_pages()
    doc.set_font("body", "B", 16)
    doc.cell(0, 9, doc.clean(title), new_x="LMARGIN", new_y="NEXT")
    doc.set_font("body", "", 8)
    doc.set_text_color(*MUTED)
    doc.cell(
        0,
        4,
        f"saved {_when(datetime.now(UTC).timestamp())} by AI Server Monitor {__version__}",
        new_x="LMARGIN",
        new_y="NEXT",
    )


def _render(
    run: dict[str, Any],
    stats: Sequence[dict[str, Any]],
    charts: Charts,
    title: str,
) -> bytes:
    """A run told in full: a row to each model at each level. `charts` are the pictures of the
    hardware readings over time that the page drew."""
    doc = _Doc(title)
    _title_block(doc, title)
    entries = _entries(run)
    head = lambda first: [first, f"Run #{run['id']}"]  # noqa: E731
    widths = [2.2, 3]

    def per_entry(show: Callable[[dict[str, Any]], Cell]) -> list[list[Cell]]:
        return [
            [e["label"], "—" if (lv := _level_in(run, e)) is None else show(lv)] for e in entries
        ]

    # setup
    doc.heading("Setup")
    setup: list[tuple[str, str]] = [
        ("status", run["status"]),
        ("started", _when(run["started_at"])),
        ("judge", run["judge"] or "—"),
        ("pass score", f"{run['pass_score']} of 100"),
        ("thinking levels", ", ".join(run["levels"]) if run["levels"] else "as configured"),
        ("attempts per scenario", str(_attempts(run))),
        (
            "models",
            ", ".join(f"{m['model']} on {_where(m)}" for m in run["models"]) or "—",
        ),
    ]
    if run.get("error"):
        setup.append(("error", run["error"]))
    doc.grid(head(""), [list(row) for row in setup], widths)

    # verdicts
    doc.heading("Verdicts", "can the model do the job?")
    doc.grid(head("model"), per_entry(lambda lv: _fit_lines(lv, True)), widths)
    notes = [
        f"{m['model']}: {m[k]}" for m in run["models"] for k in ("levels_note", "error") if m.get(k)
    ]
    if notes:
        doc.heading("Notes")
        doc.multi_cell(0, 4.4, doc.clean("\n".join(notes)), new_x="LMARGIN", new_y="NEXT")

    # scores
    several = _attempts(run) > 1
    score_rows: list[list[Cell]] = []
    for e in entries:
        lv = _level_in(run, e)
        for cat, score in ((lv or {}).get("scores") or {}).items():
            rng = ((lv.get("spread") or {}).get("scores") or {}).get(cat) if lv else None
            score_rows.append(
                [
                    f"{e['label']} · {_label(cat)}",
                    (_with_range(_whole(score), rng, _whole), _tone(score, run["pass_score"])),
                ]
            )
    if score_rows:
        note = "0–100 per category" + (
            "; the median, the lowest and highest in brackets" if several else ""
        )
        doc.heading("Scores", note)
        doc.grid(head("model · category"), score_rows, widths)

    # speed
    if any(lv.get("speed") for m in run["models"] for lv in m["levels"]):
        doc.heading(
            "Speed",
            "tokens per second · time to the first token"
            + ("; the median, the lowest and highest in brackets" if several else ""),
        )
        doc.grid(head("model"), per_entry(lambda lv: _speed_text(lv, True)), widths)

    # levels
    if any(lv.get("summary") for m in run["models"] for lv in m["levels"]):
        doc.heading("Levels", "what each thinking level did, over its scenarios")
        doc.grid(head("model"), per_entry(lambda lv: _level_text(lv, True)), widths)

    # hardware and model info: what the run recorded
    _hardware(doc, run, entries)
    drawn = [
        (m["model"] + (f" · {lv['level']}" if lv["level"] else ""), pngs)
        for m in run["models"]
        for lv in m["levels"]
        if (pngs := charts.get((m["id"], lv["level"])))
    ]
    kept = any(lv.get("hardware") for m in run["models"] for lv in m["levels"])
    _draw_charts(doc, drawn, kept)
    _model_info(doc, run)

    # scenarios
    _scenarios(doc, run, entries, stats, head, widths)
    return bytes(doc.output())


def _hardware(doc: _Doc, run: dict[str, Any], entries: list[dict[str, Any]]) -> None:
    """What the machine did while each level was played: a row of figures each. Only a run that
    paused the app read them."""
    rows: list[list[Cell]] = []
    for e in entries:
        lv = _level_in(run, e)
        h = lv.get("hardware") if lv else None
        if h:
            rows.append([e["label"], *_hardware_cells(h)])
    if not rows:
        return
    doc.heading(
        "Hardware",
        "the highest reading with the average in brackets; read on the whole machine while the "
        "level was played",
    )
    doc.grid(["model", *HARDWARE_COLUMNS], rows, [2.4, 2, 2.4, 2, 2, 2.4])


HARDWARE_COLUMNS = ["GPU busy", "VRAM", "GPU power", "CPU", "RAM"]


def _hardware_cells(h: dict[str, Any]) -> list[str]:
    return [
        _peak(h["gpu_util"], lambda x: f"{x:.0f} %"),
        _memory(h["vram_used"], h["vram_total"]),
        _peak(h["power_w"], lambda x: f"{x:.0f} W"),
        _peak(h["cpu"], lambda x: f"{x:.0f} %"),
        _memory(h["ram_used"], h["ram_total"]),
    ]


CHART_WIDTH = 88.0
"""How wide a chart is on the page (mm): two stand side by side."""


def png_size(png: bytes) -> tuple[int, int]:
    """(width, height) in pixels of a PNG, from its header; ValueError if it is not a PNG."""
    if len(png) < 24 or not png.startswith(PNG_SIGNATURE) or png[12:16] != b"IHDR":
        raise ValueError("not a PNG picture")
    return int.from_bytes(png[16:20], "big"), int.from_bytes(png[20:24], "big")


def _draw_charts(doc: _Doc, drawn: list[tuple[str, list[bytes]]], kept: bool) -> None:
    """The charts of the model page (the load and the GPU power over time) as the page drew them,
    each set under its label. A PDF asked for without the charts says where they come from when
    readings were `kept`; with none kept there are none."""
    if not drawn:
        if kept:
            doc.heading(
                "Hardware over time",
                "the charts come from the page: save the PDF there to have them in it",
            )
        return
    doc.heading("Hardware over time", "the readings taken while each level was played")
    for label, pngs in drawn:
        sizes = [png_size(p) for p in pngs]
        heights = [CHART_WIDTH * h / w for w, h in sizes]
        for first in range(0, len(pngs), 2):
            row = pngs[first : first + 2]
            tall = max(heights[first : first + 2])
            if doc.will_page_break(tall + 12):
                doc.add_page()
            if first == 0:
                doc.set_font("body", "B", 9)
                doc.multi_cell(0, 5, doc.clean(label), new_x="LMARGIN", new_y="NEXT")
            top = doc.get_y() + 1
            for i, png in enumerate(row):
                x = doc.l_margin + i * (CHART_WIDTH + 4)
                doc.image(io.BytesIO(png), x=x, y=top, w=CHART_WIDTH)
            doc.set_y(top + tall + 3)
    doc.set_font("body", "", 8.5)


def _model_info(doc: _Doc, run: dict[str, Any]) -> None:
    """What is known of each model of the run and how it was run."""
    rows: list[list[Cell]] = []
    for m in run["models"]:
        for i, (name, value) in enumerate(_facts(m)):
            rows.append([m["model"] if i == 0 else "", name, value])
    doc.heading("Model info", "how each model was run")
    doc.grid(["model", "", ""], rows, [3, 2, 5])


def _scenario_cell(st: dict[str, Any], pass_score: int) -> Cell:
    text = _with_range(_whole(st["score"]), st["score_range"], _whole)
    if st["failed"]:
        text += f" · {st['failed']} failed"
    return (text, _tone(st["score"], pass_score))


def _scenarios(
    doc: _Doc,
    run: dict[str, Any],
    entries: list[dict[str, Any]],
    stats: Sequence[dict[str, Any]],
    head: Callable[[str], list[str]],
    widths: list[float],
) -> None:
    """The score of every scenario of every model at every level."""
    rows: list[list[Cell]] = []
    for e in entries:
        for st in stats:
            if st["model_id"] == e["model_id"] and st["level"] == e["level"]:
                rows.append([f"{st['title']}\n{e['label']}", _scenario_cell(st, run["pass_score"])])
    if rows:
        doc.heading(
            "Scenarios",
            "score of every scenario; the median, the lowest and highest in brackets when it "
            "was played several times",
        )
        doc.grid(head("scenario"), rows, widths)


def run_pdf(
    run: dict[str, Any], stats: Sequence[dict[str, Any]], charts: Charts | None = None
) -> bytes:
    """`run["models"]` are model runs; `stats` the scenarios of the run (see `scenario_stats`);
    `charts` the pictures the page drew of each model's hardware readings (none: no charts)."""
    return _render(run, stats, charts or {}, f"Benchmark run #{run['id']}")


# ------------------------------------------------------------------------------------- comparing

Column = tuple[dict[str, Any], dict[str, Any] | None]
"""A column of a comparison: a compared result at one of its levels (None: it played none)."""


def _where(result: dict[str, Any]) -> str:
    """The result's server, or its address for a model played at one no server has."""
    return result.get("server") or result["base_url"]


def _column_label(result: dict[str, Any], level: dict[str, Any] | None) -> str:
    role = " (decision model)" if result["role"] == "decision" else ""
    parts = [_where(result), *([level["level"]] if level and level["level"] else [])]
    return f"{result['model']}{role}\n{' · '.join(parts)}\nrun #{result['run_id']}"


def compare_pdf(comparison: dict[str, Any], charts: Charts | None = None) -> bytes:
    """Compared results (`Comparison` dumped) side by side: a column to each result at each
    level it played, a row to each fact; the scenarios not every column played are listed apart.
    `charts` are the pictures the page drew of the hardware readings (none: no charts)."""
    title = "Benchmark results side by side"
    results = comparison["results"]
    columns: list[Column] = [(r, lv) for r in results for lv in (r["levels"] or [None])]
    doc = _Doc(title)
    _title_block(doc, title)
    head = lambda first: [first, *(_column_label(r, lv) for r, lv in columns)]  # noqa: E731
    widths = [2.2, *(3 for _ in columns)]
    several = max(_attempts(r["run"]) for r in results) > 1

    def every(show: Callable[[dict[str, Any], dict[str, Any] | None], Cell]) -> list[Cell]:
        return [show(r, lv) for r, lv in columns]

    def played(show: Callable[[dict[str, Any], dict[str, Any]], Cell]) -> list[Cell]:
        return ["—" if lv is None else show(r, lv) for r, lv in columns]

    # setup
    setup: list[tuple[str, Callable[[dict[str, Any], dict[str, Any] | None], Cell]]] = [
        ("server", lambda r, _: _where(r)),
        ("model", lambda r, _: r["model"]),
        ("thinking level", lambda _, lv: (lv and lv["level"]) or "as configured"),
        ("run", lambda r, _: f"#{r['run_id']} · {_when(r['run']['started_at'])}"),
        ("status", lambda r, _: r["status"]),
        ("judge", lambda r, _: r["run"]["judge"] or "—"),
        ("pass score", lambda r, _: f"{r['run']['pass_score']} of 100"),
        ("attempts per scenario", lambda r, _: str(_attempts(r["run"]))),
    ]
    if any(lv and lv.get("left_out") for _, lv in columns):
        setup.append(
            (
                "left out",
                lambda _, lv: f"{lv['left_out']} scenarios" if lv and lv["left_out"] else "—",
            )
        )
    if any(r.get("error") for r in results):
        setup.append(("error", lambda r, _: r.get("error") or "—"))
    doc.heading("Results side by side")
    doc.grid(head(""), [[name, *every(show)] for name, show in setup], widths)

    # verdicts
    roles = list(dict.fromkeys(role for _, lv in columns if lv for role in lv.get("verdict") or {}))

    def fit(role: str) -> Callable[[dict[str, Any], dict[str, Any]], Cell]:
        def cell(_r: dict[str, Any], lv: dict[str, Any]) -> Cell:
            f = (lv.get("verdict") or {}).get(role)
            if f is None or f["fits"] is None:
                return "—" if f is None else "not rated"
            return ("fits", "ok") if f["fits"] else ("does not fit", "crit")

        return cell

    if roles:
        doc.heading("Verdicts", "can the model do the job?")
        rows = [[ROLE_LABELS.get(role, role), *played(fit(role))] for role in roles]
        doc.grid(head("role"), rows, widths)

    # scores
    categories = list(dict.fromkeys(c for _, lv in columns if lv for c in (lv.get("scores") or {})))

    def score(category: str) -> Callable[[dict[str, Any], dict[str, Any]], Cell]:
        def cell(r: dict[str, Any], lv: dict[str, Any]) -> Cell:
            value = (lv.get("scores") or {}).get(category)
            if value is None:
                return "—"
            rng = ((lv.get("spread") or {}).get("scores") or {}).get(category)
            return (_with_range(_whole(value), rng, _whole), _tone(value, r["run"]["pass_score"]))

        return cell

    if categories:
        note = "0–100 per category" + (
            "; the median, the lowest and highest in brackets" if several else ""
        )
        doc.heading("Scores", note)
        doc.grid(head("category"), [[_label(c), *played(score(c))] for c in categories], widths)

    # speed and levels
    if any(lv and lv.get("speed") for _, lv in columns):
        doc.heading(
            "Speed",
            "tokens per second · time to the first token"
            + ("; the median, the lowest and highest in brackets" if several else ""),
        )
        doc.grid(head(""), [["speed", *played(lambda _r, lv: _speed_text(lv, True))]], widths)
    if any(lv and lv.get("summary") for _, lv in columns):
        doc.heading("Levels", "what each thinking level did, over its scenarios")
        doc.grid(head(""), [["level", *played(lambda _r, lv: _level_text(lv, True))]], widths)

    # hardware
    if any(lv and lv.get("hardware") for _, lv in columns):
        cells = [
            _hardware_cells(lv["hardware"]) if lv and lv.get("hardware") else None
            for _, lv in columns
        ]
        rows = [
            [name, *(c[i] if c else "—" for c in cells)] for i, name in enumerate(HARDWARE_COLUMNS)
        ]
        doc.heading(
            "Hardware",
            "the highest reading with the average in brackets; read on the whole machine while "
            "the level was played, only by runs that paused the app",
        )
        doc.grid(head(""), rows, widths)
    drawn = [
        (_column_label(r, lv).replace("\n", " · "), pngs)
        for r, lv in columns
        if lv and (pngs := (charts or {}).get((r["id"], lv["level"])))
    ]
    kept = any(lv and lv.get("hardware") for _, lv in columns)
    _draw_charts(doc, drawn, kept)

    # model info
    facts = [dict(_facts(r)) for r, _ in columns]
    fields = list(dict.fromkeys(f for per in facts for f in per))
    if fields:
        doc.heading("Model info", "how each model was run")
        doc.grid(head(""), [[f, *(per.get(f, "—") for per in facts)] for f in fields], widths)

    # scenarios
    _compared_scenarios(doc, comparison, columns, head, widths)
    return bytes(doc.output())


def _compared_scenarios(
    doc: _Doc,
    comparison: dict[str, Any],
    columns: list[Column],
    head: Callable[[str], list[str]],
    widths: list[float],
) -> None:
    """The score of every scenario in each column: first the ones every column played, then the
    ones that are not in all results."""
    stat = {(s["model_id"], s["level"], s["scenario_id"]): s for s in comparison["scenarios"]}
    titles = {s["scenario_id"]: s["title"] for s in comparison["scenarios"]}
    shared = comparison["shared"]
    rest = [s for s in titles if s not in set(shared)]

    def rows(ids: list[str]) -> list[list[Cell]]:
        out: list[list[Cell]] = []
        for scenario_id in ids:
            cells: list[Cell] = [titles[scenario_id]]
            for r, lv in columns:
                st = stat.get((r["id"], lv["level"], scenario_id)) if lv else None
                cells.append("—" if st is None else _scenario_cell(st, r["run"]["pass_score"]))
            out.append(cells)
        return out

    note = (
        "score of every scenario; the median, the lowest and highest in brackets when it was "
        "played several times"
    )
    if shared:
        doc.heading("Scenarios", f"{note}; the ones every column played")
        doc.grid(head("scenario"), rows(shared), widths)
    if rest:
        doc.heading(
            "Not in all results",
            "scenarios some columns did not play (added or changed between runs): left out of "
            "the scores, verdicts and levels above",
        )
        doc.grid(head("scenario"), rows(rest), widths)
