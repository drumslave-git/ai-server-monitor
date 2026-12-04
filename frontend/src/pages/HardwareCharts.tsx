import { domToPng } from "modern-screenshot";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Schemas } from "../api";
import { Column } from "../kit";
import { Chart, type ChartLine, type ChartPoint } from "../kit/metrics";

type LevelSeries = Schemas["HardwareLevelSeries"];

const share = (used: number | null | undefined, total: number | null | undefined) => (used === null || used === undefined || !total ? null : (used / total) * 100);

/** The readings of one level over time: the load in percent (GPU busy, its memory, the processor, the memory) and, where the
 *  GPU reports it, the power. A line with no reading at all is left out. */
export function HardwareCharts({ series }: { series: LevelSeries }) {
  const load: ChartPoint[] = series.points.map((p) => ({
    t: p.t,
    gpu: p.gpu_util ?? null,
    vram: share(p.vram_used, series.vram_total),
    cpu: p.cpu ?? null,
    ram: share(p.ram_used, series.ram_total),
  }));
  const power: ChartPoint[] = series.points.map((p) => ({ t: p.t, power: p.power_w ?? null }));
  const lines: ChartLine[] = [
    { key: "gpu", label: "GPU busy", tone: "ok" },
    { key: "vram", label: "VRAM", tone: "info" },
    { key: "cpu", label: "CPU", tone: "warn" },
    { key: "ram", label: "RAM", tone: "text" },
  ];
  const seen = (points: ChartPoint[], key: string) => points.some((p) => p[key] !== null && p[key] !== undefined);
  return (
    <Column gap={4}>
      <div className="fd-chart-box">
        <Chart label="Load" points={load} lines={lines.filter((l) => seen(load, l.key))} unit=" %" max={100} />
      </div>
      {seen(power, "power") && (
        <div className="fd-chart-box">
          <Chart label="GPU power" points={power} lines={[{ key: "power", label: "power", tone: "warn" }]} unit=" W" />
        </div>
      )}
    </Column>
  );
}

/** The width the charts are drawn at for a picture (CSS pixels), whatever the width of the page: a picture of a chart is the
 *  same on a phone as on a desk. */
const PICTURE_WIDTH = 440;
/** Device pixels per CSS pixel in the picture: 440 CSS pixels become 1320 pixels, about 380 dpi at the 88 mm they take on the PDF. */
const PICTURE_SCALE = 3;
/** How long the charts get to draw before the picture is given up. */
const DRAW_LIMIT_MS = 10_000;

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A chart is drawn once its plot has the width of its place (it starts at a default width and is measured after) and every line
 *  of its key has its curve. */
const drawn = (figure: Element) => {
  const surface = figure.querySelector("svg.recharts-surface");
  const plot = figure.querySelector(".fd-chart-plot");
  if (!surface || !plot) return false;
  const wanted = figure.querySelectorAll(".fd-chart-key li").length;
  return Number(surface.getAttribute("width")) >= plot.clientWidth - 1 && figure.querySelectorAll(".recharts-line-curve").length >= wanted;
};

/** The charts of one level as PNG pictures in light colours, a base64 text each, in the order the page shows them (the load, then
 *  the power where there is any). They are drawn by the page's own chart component in a box outside the window, whether or not
 *  the level is on screen. */
export async function chartPictures(series: LevelSeries): Promise<string[]> {
  const host = document.createElement("div");
  host.className = "fd-light";
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${PICTURE_WIDTH}px;pointer-events:none;background:#ffffff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<HardwareCharts series={series} />));
    const figures = [...host.querySelectorAll("figure.fd-chart")];
    const started = Date.now();
    while (!figures.every(drawn)) {
      if (Date.now() - started > DRAW_LIMIT_MS) throw new Error("The charts did not finish drawing, so they cannot be put in the PDF.");
      await later(50);
    }
    await document.fonts?.ready;
    const pictures: string[] = [];
    // The box around each chart is what is taken: the library drops the margin of the element it takes, and a <figure> then
    // gets the browser's own 40 px at its side, which pushes the chart out of the picture.
    for (const figure of figures) {
      const url = await domToPng(figure.parentElement as HTMLElement, { scale: PICTURE_SCALE, backgroundColor: "#ffffff" });
      pictures.push(url.slice(url.indexOf(",") + 1));
    }
    return pictures;
  } finally {
    root.unmount();
    host.remove();
  }
}
