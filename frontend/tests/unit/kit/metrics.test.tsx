import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metricText } from "../../../src/kit";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Chart, chartRoom, MetricChart, TICK_FONT_REM, timeSpan } from "../../../src/kit/metrics";

// happy-dom has no layout: a ResizeObserver that reports one size stands in for the browser's
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(target: Element) {
        this.cb([{ target, contentRect: { width: 320, height: 176 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

const POINTS: [number, number][] = [
  [1_800_000_000, 70],
  [1_800_000_600, 91],
];

describe("metricText", () => {
  it("writes a number with its unit and at most two decimals", () => {
    expect(metricText(91, "%")).toBe("91%");
    expect(metricText(0.456, "s")).toBe("0.46 s");
    expect(metricText(3)).toBe("3");
    expect(metricText(null, "%")).toBe("—");
    expect(metricText(undefined)).toBe("—");
  });
});

describe("MetricChart", () => {
  it("is a figure named by the number, its unit and how many readings it has", () => {
    const { container } = render(<MetricChart label="used" unit="%" points={POINTS} warn={80} crit={95} min={0} max={100} />);
    expect(screen.getByRole("img", { name: "used (%): 2 readings" }).tagName).toBe("FIGURE");
    expect(screen.getByText("used (%)", { selector: "figcaption" })).toBeInTheDocument();
    expect(container.querySelectorAll(".recharts-line")).toHaveLength(1);
    expect(container.querySelectorAll(".fd-metric-warn, .fd-metric-crit").length).toBeGreaterThan(0);
  });

  it("has no unit in its title when the number has none", () => {
    render(<MetricChart label="load1" points={POINTS} />);
    expect(screen.getByRole("img", { name: "load1: 2 readings" })).toBeInTheDocument();
  });

  it("writes its axes' numbers in the colour of the chart, not recharts' inline grey", () => {
    // recharts puts a tick's colour in its inline style, where the kit's CSS cannot reach it: the colour must come in as a prop
    const { container } = render(<MetricChart label="used" unit="%" points={POINTS} min={0} max={100} />);
    const ticks = [...container.querySelectorAll<SVGTextElement>(".recharts-cartesian-axis-tick-value")];
    expect(ticks.length).toBeGreaterThan(2);
    for (const tick of ticks) {
      expect(tick.getAttribute("fill")).toBe("currentColor");
      expect(tick.style.fill).toBe("currentColor");
    }
  });

  it("starts its first time label at its mark and ends its last one at its mark, the ones between centred", () => {
    // centred, the first ran into the value scale's labels and the last stuck out of the chart
    const points: [number, number][] = Array.from({ length: 13 }, (_, i) => [1_800_000_000 + i * 600, i]);
    const { container } = render(<MetricChart label="used" unit="%" points={points} />);
    const times = [...container.querySelectorAll<SVGTextElement>(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value")];
    expect(times.length).toBeGreaterThan(2);
    expect(times[0].getAttribute("text-anchor")).toBe("start");
    expect(times[times.length - 1].getAttribute("text-anchor")).toBe("end");
    for (const t of times.slice(1, -1)) expect(t.getAttribute("text-anchor")).toBe("middle");
    for (const t of times) expect(t.textContent).toMatch(/^\d\d:\d\d$/);
  });

  it("names the day on its time labels when the readings span more than a day, and only the time when they do not", () => {
    // 7 days of hourly readings: "14:00, 02:00, 14:00 ..." alone would not say which day a label is
    const week: [number, number][] = Array.from({ length: 8 }, (_, i) => [1_800_000_000 + i * 86_400, i]);
    const { container } = render(<MetricChart label="speed" unit="tok/s" points={week} />);
    const times = [...container.querySelectorAll<SVGTextElement>(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value")];
    expect(times.length).toBeGreaterThan(2);
    // a day (its date, as the viewer's language writes it) before the time
    for (const t of times) expect(t.textContent).toMatch(/^\S.*\D\d\d:\d\d$/);
  });
});

describe("room for the axes' numbers", () => {
  // The svg clips what reaches past its edge. happy-dom has no layout, so the numbers' boxes are worked out from where recharts
  // puts them (the y of a tick's text) and the height of one line; that the browser's line is no taller is the e2e gate's to show.
  const lineOf = () => chartRoom().band - chartRoom().gap;
  const numbers = (container: HTMLElement) => {
    const svg = container.querySelector("svg.recharts-surface") as SVGSVGElement;
    const boxes = (selector: string) => [...container.querySelectorAll<SVGTextElement>(selector)].map((t) => Number(t.getAttribute("y")));
    return { height: Number(svg.getAttribute("height")), values: boxes(".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value"), times: boxes(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value") };
  };
  // readings from the lowest to the highest value the scale allows
  const extremes = (): [number, number][] => Array.from({ length: 10 }, (_, i) => [1_800_000_000 + i * 600, (i % 2) * 100]);

  it("takes the size of the numbers from kit.css, so the room is worked out for the size they are drawn at", () => {
    const css = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    const rule = css.match(/\.fd-chart \.recharts-cartesian-axis-tick-value \{ font: [^;]*? ([\d.]+)rem /);
    expect(Number(rule?.[1])).toBe(TICK_FONT_REM);
  });

  it("scales with the root font size and is at least half a line above the plot and a line under it", () => {
    for (const rem of [12, 16, 24]) {
      const room = chartRoom(rem);
      const line = Math.ceil(TICK_FONT_REM * 1.4 * rem);
      expect(room.top).toBeGreaterThanOrEqual(line / 2);
      expect(room.band).toBeGreaterThanOrEqual(line + room.gap);
    }
    expect(chartRoom(24).top).toBeGreaterThan(chartRoom(12).top);
  });

  it("keeps the top value (the maximum) and the time numbers (under the plot) inside the picture, in a metric chart", () => {
    const { container } = render(<MetricChart label="speed" unit=" tok/s" points={extremes()} min={0} max={100} />);
    const { height, values, times } = numbers(container);
    expect(values.length).toBeGreaterThan(1);
    // a number stands centred on its tick: its box runs half a line either way of the y
    expect(Math.min(...values) - lineOf() / 2).toBeGreaterThanOrEqual(0);
    expect(times.length).toBeGreaterThan(1);
    for (const y of times) expect(y + lineOf()).toBeLessThanOrEqual(height);
  });

  it("does the same in a line chart, for its highest and its lowest value", () => {
    const points = [
      { t: 0, a: 0 },
      { t: 60, a: 100 },
    ];
    const { container } = render(<Chart label="Load" points={points} lines={[{ key: "a", label: "a" }]} unit=" %" max={100} />);
    const { height, values, times } = numbers(container);
    expect(values.length).toBeGreaterThan(1);
    expect(times.length).toBeGreaterThan(1);
    expect(Math.min(...values) - lineOf() / 2).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values) + lineOf() / 2).toBeLessThanOrEqual(height);
    for (const y of times) expect(y + lineOf()).toBeLessThanOrEqual(height);
  });
});

describe("timeSpan", () => {
  it("measures a series too long to spread into one call (a year of readings every 30 s)", () => {
    const points: [number, number][] = Array.from({ length: 1_051_200 }, (_, i) => [1_700_000_000 + i * 30, i % 7]);
    // out of order: the first and the last reading are found anywhere in the list
    points.reverse();
    expect(timeSpan(points)).toBe(1_051_199 * 30);
  });

  it("is 0 for fewer than two readings", () => {
    expect(timeSpan([])).toBe(0);
    expect(timeSpan([[5, 1]])).toBe(0);
  });
});
