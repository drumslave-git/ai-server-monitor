"""Saving a run or a comparison: a JSON file with everything stored, and a PDF with the tables of
the page (setup, verdicts, scores, speed, levels, hardware, model info, every scenario). The PDF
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
(its id in the run) and the thinking level they were drawn for. The page draws them (it sends
them with the PDF request); this module only places them."""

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


def _entries(runs: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """The models of the runs, each at each of its levels, a model found again in another run by
    its role, name and level."""
    seen: dict[str, dict[str, Any]] = {}
    for run in runs:
        for m in run["models"]:
            for level in [lv["level"] for lv in m["levels"]] or [None]:
                key = f"{m['role']}|{m['model']}|{level or ''}"
                suffix = " (decision model)" if m["role"] == "decision" else ""
                label = f"{m['model']}{suffix}{f' · {level}' if level else ''}"
                seen.setdefault(
                    key,
                    {
                        "key": key,
                        "label": label,
                        "role": m["role"],
                        "model": m["model"],
                        "level": level,
                    },
                )
    return list(seen.values())


def _level_in(run: dict[str, Any], entry: dict[str, Any]) -> dict[str, Any] | None:
    for m in run["models"]:
        if m["role"] == entry["role"] and m["model"] == entry["model"]:
            for lv in m["levels"]:
                if lv["level"] == entry["level"]:
                    return lv
    return None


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


def _render(
    runs: Sequence[dict[str, Any]],
    stats: Sequence[dict[str, Any]],
    charts: Charts,
    title: str,
) -> bytes:
    """One run is told in full; several are put side by side, a column each. `charts` are the
    pictures of the hardware readings over time that the page drew."""
    single = len(runs) == 1
    doc = _Doc(title)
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
    entries = _entries(runs)
    head = lambda first: [first, *(f"Run #{r['id']}" for r in runs)]  # noqa: E731
    widths = [2.2, *(3 for _ in runs)]
    by_model = {m["id"]: (r, m) for r in runs for m in r["models"]}

    def stat_key(model_id: int, level: str | None) -> str:
        _, m = by_model[model_id]
        return f"{m['role']}|{m['model']}|{level or ''}"

    def per_entry(show: Callable[[dict[str, Any], dict[str, Any]], Cell]) -> list[list[Cell]]:
        out: list[list[Cell]] = []
        for e in entries:
            cells: list[Cell] = [e["label"]]
            for r in runs:
                lv = _level_in(r, e)
                cells.append("—" if lv is None else show(r, lv))
            out.append(cells)
        return out

    # setup
    doc.heading("Setup" if single else "Runs side by side")
    setup: list[tuple[str, Callable[[dict[str, Any]], str]]] = [
        ("status", lambda r: r["status"]),
        ("started", lambda r: _when(r["started_at"])),
        ("judge", lambda r: r["judge"] or "—"),
        ("pass score", lambda r: f"{r['pass_score']} of 100"),
        ("thinking levels", lambda r: ", ".join(r["levels"]) if r["levels"] else "as configured"),
        ("attempts per scenario", lambda r: str(_attempts(r))),
        ("models", lambda r: ", ".join(m["model"] for m in r["models"]) or "—"),
    ]
    if any(r.get("error") for r in runs):
        setup.append(("error", lambda r: r.get("error") or "—"))
    doc.grid(head(""), [[name, *(show(r) for r in runs)] for name, show in setup], widths)

    # verdicts
    doc.heading("Verdicts", "can the model do the job?")
    doc.grid(head("model"), per_entry(lambda _r, lv: _fit_lines(lv, single)), widths)
    if single:
        notes = [
            f"{m['model']}: {m[k]}"
            for m in runs[0]["models"]
            for k in ("levels_note", "error")
            if m.get(k)
        ]
        if notes:
            doc.heading("Notes")
            doc.multi_cell(0, 4.4, doc.clean("\n".join(notes)), new_x="LMARGIN", new_y="NEXT")

    # scores
    several = max(_attempts(r) for r in runs) > 1
    categories = list(
        dict.fromkeys(
            c for r in runs for m in r["models"] for lv in m["levels"] for c in (lv["scores"] or {})
        )
    )
    score_rows: list[list[Cell]] = []
    for e in entries:
        for cat in categories:
            if not any((lv := _level_in(r, e)) and cat in (lv["scores"] or {}) for r in runs):
                continue
            cells: list[Cell] = [f"{e['label']} · {_label(cat)}"]
            for r in runs:
                lv = _level_in(r, e)
                score = (lv["scores"] or {}).get(cat) if lv else None
                rng = ((lv.get("spread") or {}).get("scores") or {}).get(cat) if lv else None
                cells.append(
                    "—"
                    if score is None
                    else (_with_range(_whole(score), rng, _whole), _tone(score, r["pass_score"]))
                )
            score_rows.append(cells)
    if score_rows:
        note = "0–100 per category" + (
            "; the median, the lowest and highest in brackets" if several else ""
        )
        doc.heading("Scores", note)
        doc.grid(head("model · category"), score_rows, widths)

    # speed
    def speed(r: dict[str, Any], lv: dict[str, Any]) -> Cell:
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
        return f"{text}\n{_seconds(sp['wall_s'])} · {sp['requests']} requests" if single else text

    if any(lv.get("speed") for r in runs for m in r["models"] for lv in m["levels"]):
        doc.heading(
            "Speed",
            "tokens per second · time to the first token"
            + ("; the median, the lowest and highest in brackets" if several else ""),
        )
        doc.grid(head("model"), per_entry(speed), widths)

    # levels
    def level_text(r: dict[str, Any], lv: dict[str, Any]) -> Cell:
        s = lv.get("summary")
        if not s:
            return "—"
        score = (
            "—" if s["score"] is None else _with_range(_whole(s["score"]), s["score_range"], _whole)
        )
        median = (
            "—"
            if s["median_s"] is None
            else _with_range(_seconds(s["median_s"]), s["time_range"], _seconds)
        )
        lines = [
            f"score {score} · pass {_dash(s['pass_rate'], lambda x: f'{x:.0f} %')}",
            f"median {median} · {_count(s['tokens_out'])} tokens out",
        ]
        if single:
            lines.append(f"{_count(s['reasoning_chars'])} chars of reasoning")
            lines.append(f"empty {s['empty']} · cut off {s['limit']} · failed {s['failed']}")
        return "\n".join(lines)

    if any(lv.get("summary") for r in runs for m in r["models"] for lv in m["levels"]):
        doc.heading("Levels", "what each thinking level did, over its scenarios")
        doc.grid(head("model"), per_entry(level_text), widths)

    # hardware and model info: what each run recorded
    _hardware(doc, runs, entries, head, widths)
    _charts(doc, runs, charts)
    _model_info(doc, runs, head)

    # scenarios
    _scenarios(doc, runs, entries, stats, stat_key, head, widths)
    return bytes(doc.output())


def _hardware(
    doc: _Doc,
    runs: Sequence[dict[str, Any]],
    entries: list[dict[str, Any]],
    head: Callable[[str], list[str]],
    widths: list[float],
) -> None:
    """What the machine did while each level was played: a row of figures for one run, a line of
    each figure in a column per run for several."""
    levels = [lv for r in runs for m in r["models"] for lv in m["levels"] if lv.get("hardware")]
    if not levels:
        return
    note = (
        "the highest reading with the average in brackets; read on the whole machine "
        "while the level was played"
    )
    if len(runs) == 1:
        rows: list[list[Cell]] = []
        for e in entries:
            lv = _level_in(runs[0], e)
            h = lv.get("hardware") if lv else None
            if h:
                rows.append([e["label"], *_hardware_cells(h)])
        doc.heading("Hardware", note)
        doc.grid(["model", *HARDWARE_COLUMNS], rows, [2.4, 2, 2.4, 2, 2, 2.4])
        return
    rows = []
    for e in entries:
        cells: list[Cell] = [e["label"]]
        for r in runs:
            lv = _level_in(r, e)
            h = lv.get("hardware") if lv else None
            lines = zip(HARDWARE_COLUMNS, _hardware_cells(h), strict=True) if h else []
            cells.append("\n".join(f"{name} {value}" for name, value in lines) or "—")
        rows.append(cells)
    doc.heading("Hardware", note)
    doc.grid(head("model"), rows, widths)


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


def _charts(doc: _Doc, runs: Sequence[dict[str, Any]], charts: Charts) -> None:
    """The charts of the model page, for each level of each model (the load and the GPU power
    over time), as the page drew them. A PDF asked for without the charts says where they come
    from; a run that kept no readings has none."""
    drawn: list[tuple[str, list[bytes]]] = []
    kept = False
    for r in runs:
        for m in r["models"]:
            for lv in m["levels"]:
                kept = kept or bool(lv.get("hardware"))
                pngs = charts.get((m["id"], lv["level"]), [])
                if pngs:
                    label = m["model"] + (f" · {lv['level']}" if lv["level"] else "")
                    drawn.append((f"Run #{r['id']} · {label}" if len(runs) > 1 else label, pngs))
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


def _model_info(
    doc: _Doc, runs: Sequence[dict[str, Any]], head: Callable[[str], list[str]]
) -> None:
    """What the backend says about each model and how it was run; for several runs, a column
    each, the model found again in another run by its role and name."""
    models = list(dict.fromkeys((m["role"], m["model"]) for r in runs for m in r["models"]))
    if len(runs) == 1:
        rows: list[list[Cell]] = []
        for m in runs[0]["models"]:
            for i, (name, value) in enumerate(_facts(m)):
                rows.append([m["model"] if i == 0 else "", name, value])
        doc.heading("Model info", "how each model was run")
        doc.grid(["model", "", ""], rows, [3, 2, 5])
        return
    rows = []
    for role, name in models:
        facts = []
        for r in runs:
            m = next((x for x in r["models"] if x["role"] == role and x["model"] == name), None)
            facts.append(dict(_facts(m)) if m else {})
        fields = list(dict.fromkeys(f for per_run in facts for f in per_run))
        for i, field in enumerate(fields):
            rows.append(
                [name if i == 0 else "", field, *(per_run.get(field, "—") for per_run in facts)]
            )
    doc.heading("Model info", "how each model was run")
    doc.grid(["model", "", *head("")[1:]], rows, [2.2, 1.6, *(3 for _ in runs)])


def _scenarios(
    doc: _Doc,
    runs: Sequence[dict[str, Any]],
    entries: list[dict[str, Any]],
    stats: Sequence[dict[str, Any]],
    stat_key: Callable[[int, str | None], str],
    head: Callable[[str], list[str]],
    widths: list[float],
) -> None:
    """The score of every scenario of every model at every level, found again in each run."""
    stat = {(s["model_id"], s["level"], s["scenario_id"]): s for s in stats}
    owners: dict[str, dict[int, int]] = {}  # entry key -> run id -> model id
    for r in runs:
        for m in r["models"]:
            for s in {(m["id"], s["level"]) for s in stats if s["model_id"] == m["id"]}:
                owners.setdefault(stat_key(s[0], s[1]), {})[r["id"]] = m["id"]
    rows: list[list[Cell]] = []
    for e in entries:
        ids: dict[str, str] = {}
        for s in stats:
            if stat_key(s["model_id"], s["level"]) == e["key"]:
                ids.setdefault(s["scenario_id"], s["title"])
        for scenario_id, title in ids.items():
            cells: list[Cell] = [f"{title}\n{e['label']}"]
            for r in runs:
                model_id = owners.get(e["key"], {}).get(r["id"])
                st = stat.get((model_id, e["level"], scenario_id)) if model_id is not None else None
                if st is None:
                    cells.append("—")
                    continue
                text = _with_range(_whole(st["score"]), st["score_range"], _whole)
                if st["failed"]:
                    text += f" · {st['failed']} failed"
                cells.append((text, _tone(st["score"], r["pass_score"])))
            rows.append(cells)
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
    return _render([run], stats, charts or {}, f"Benchmark run #{run['id']}")


def compare_pdf(comparison: dict[str, Any], charts: Charts | None = None) -> bytes:
    ids = ", ".join(f"#{r['id']}" for r in comparison["runs"])
    return _render(
        comparison["runs"],
        comparison["scenarios"],
        charts or {},
        f"Benchmark runs {ids} side by side",
    )
