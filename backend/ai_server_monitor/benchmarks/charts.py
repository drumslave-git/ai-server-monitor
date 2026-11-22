"""The two charts the model page draws for each thinking level (the load in percent, and the GPU
power in watts), drawn again with matplotlib for the PDF: the same series, names and scales as the
page (frontend `HardwareCharts`), the colours of its light theme. Each chart is a PNG.

The figures are made with matplotlib's object API (no pyplot: no global state, safe in a worker
thread). Everything written on a chart is ASCII; the model's name goes in the PDF's own heading."""

from __future__ import annotations

import io
from math import nan
from typing import Any

# (key in a point, name, colour): the tones of the page's light theme (ok, info, warn, text)
LOAD_LINES: list[tuple[str, str, str]] = [
    ("gpu", "GPU busy", "#3a6a00"),
    ("vram", "VRAM", "#0b5e9e"),
    ("cpu", "CPU", "#8a5200"),
    ("ram", "RAM", "#111a16"),
]
POWER_COLOUR = "#8a5200"
GRID = "#c3cdc6"
AXIS = "#6b7a72"
TEXT = "#111a16"


def _share(used: float | None, total: float | None) -> float | None:
    return None if used is None or not total else used / total * 100


def load_points(series: dict[str, Any]) -> dict[str, list[float | None]]:
    """The percent series of a level, a line with no reading at all left out (as on the page)."""
    points = series["points"]
    lines: dict[str, list[float | None]] = {
        "gpu": [p["gpu_util"] for p in points],
        "vram": [_share(p["vram_used"], series.get("vram_total")) for p in points],
        "cpu": [p["cpu"] for p in points],
        "ram": [_share(p["ram_used"], series.get("ram_total")) for p in points],
    }
    return {k: v for k, v in lines.items() if any(x is not None for x in v)}


def power_points(series: dict[str, Any]) -> list[float | None]:
    values = [p["power_w"] for p in series["points"]]
    return values if any(v is not None for v in values) else []


def _clock(t: float, _pos: int | None = None) -> str:
    return f"{int(t // 60)}:{round(t % 60):02d}"


def _png(
    title: str,
    t: list[float],
    lines: list[tuple[str, str, list[float | None]]],
    unit: str,
    top: float | None,
) -> bytes:
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.figure import Figure
    from matplotlib.ticker import FuncFormatter

    fig = Figure(figsize=(4.6, 2.5), dpi=200)
    FigureCanvasAgg(fig)
    ax = fig.subplots()
    for name, colour, values in lines:
        # a moment with no reading is a gap in the line, not a zero
        gapped = [nan if v is None else v for v in values]
        ax.plot(t, gapped, color=colour, linewidth=1.6, label=name)
    ax.set_title(title, loc="left", fontsize=9, fontweight="bold", color=TEXT)
    ax.set_xlim(0, max(t[-1], 1))
    ax.set_ylim(0, top if top is not None else None)
    ax.xaxis.set_major_formatter(FuncFormatter(_clock))
    ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _p: f"{v:.0f}{unit}"))
    ax.grid(axis="y", color=GRID, linewidth=0.6)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(AXIS)
    ax.tick_params(colors=TEXT, labelsize=7, length=0)
    ax.legend(
        loc="upper center",
        bbox_to_anchor=(0.5, -0.12),
        ncol=len(lines),
        frameon=False,
        fontsize=7.5,
        handlelength=1.6,
    )
    fig.subplots_adjust(left=0.12, right=0.97, top=0.88, bottom=0.26)
    out = io.BytesIO()
    fig.savefig(out, format="png")
    return out.getvalue()


def level_charts(series: dict[str, Any]) -> list[bytes]:
    """The charts of one level, as the page shows them: the load, and the power if the GPU
    reported it. A level with no readings has none."""
    if not series["points"]:
        return []
    t = [p["t"] for p in series["points"]]
    names = {key: (name, colour) for key, name, colour in LOAD_LINES}
    load = load_points(series)
    charts = []
    if load:
        lines = [(names[k][0], names[k][1], v) for k, v in load.items()]
        charts.append(_png("Load", t, lines, " %", 100))
    power = power_points(series)
    if power:
        charts.append(_png("GPU power", t, [("power", POWER_COLOUR, power)], " W", None))
    return charts
