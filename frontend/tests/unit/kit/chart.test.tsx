import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chart, MetricChart, type ChartLine, type ChartPoint } from "../../../src/kit/metrics";

const LINES: ChartLine[] = [
  { key: "gpu", label: "GPU busy", tone: "ok" },
  { key: "ram", label: "RAM", tone: "info" },
  { key: "cpu", label: "CPU" },
];
const POINTS: ChartPoint[] = [
  { t: 0, gpu: 3, ram: 41.5, cpu: 10 },
  { t: 62, gpu: 88, ram: 42, cpu: null },
  { t: 125, gpu: 91, ram: 43.25, cpu: 30 },
];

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

describe("a chart's values show on hover only (ASM-68)", () => {
  it("neither chart takes the focus, so no focus can show its tooltip: recharts' accessibility layer is off", () => {
    const { container } = render(
      <>
        <Chart label="Load" points={POINTS} lines={LINES} unit="%" max={100} />
        <MetricChart label="used" unit="%" points={[[0, 10], [60, 20]]} min={0} max={100} />
      </>,
    );
    expect(container.querySelectorAll(".recharts-surface")).toHaveLength(2);
    // (recharts gives its tooltip box tabindex -1: out of the Tab order)
    expect(container.querySelector("[tabindex]:not([tabindex^=\"-\"])")).toBeNull();
    // the drawing is no image of its own inside the figure, which is the image (a bare svg reads as one)
    expect([...container.querySelectorAll(".recharts-surface")].map((svg) => svg.getAttribute("role"))).toEqual(["presentation", "presentation"]);
  });
});

describe("Chart", () => {
  it("is a figure named by its title and its lines, with a plain HTML key", () => {
    const { container } = render(<Chart label="Load" points={POINTS} lines={LINES} unit="%" max={100} />);
    const figure = screen.getByRole("img", { name: "Load: GPU busy, RAM, CPU" });
    expect(figure.tagName).toBe("FIGURE");
    expect(figure).toHaveClass("fd-chart");
    expect(screen.getByText("Load", { selector: "figcaption" })).toBeInTheDocument();
    const key = [...container.querySelectorAll(".fd-chart-key li")];
    expect(key.map((li) => li.textContent)).toEqual(["GPU busy", "RAM", "CPU"]);
    expect(key.map((li) => li.className)).toEqual(["fd-chart-ok", "fd-chart-info", "fd-chart-info"]);
  });

  it("draws one line per entry, each with the class of its tone", () => {
    const { container } = render(<Chart label="Load" points={POINTS} lines={LINES} unit="%" max={100} />);
    const curves = [...container.querySelectorAll(".recharts-line")];
    expect(curves).toHaveLength(3);
    expect(curves[0]).toHaveClass("fd-chart-ok");
    expect(curves[1]).toHaveClass("fd-chart-info");
  });

  it("labels the axes with the time as m:ss and the values with the unit, up to the ceiling", () => {
    const { container } = render(<Chart label="Load" points={POINTS} lines={LINES} unit="%" max={100} />);
    const ticks = [...container.querySelectorAll(".recharts-cartesian-axis-tick-value")].map((t) => t.textContent);
    expect(ticks).toContain("0:00");
    expect(ticks).toContain("2:05");
    expect(ticks).toContain("100%");
    expect(ticks).toContain("0%");
  });

  it("writes its axes' numbers in the colour of the chart (the text colour), not recharts' inline grey", () => {
    const { container } = render(<Chart label="Load" points={POINTS} lines={LINES} unit="%" max={100} />);
    const ticks = [...container.querySelectorAll<SVGTextElement>(".recharts-cartesian-axis-tick-value")];
    expect(ticks.length).toBeGreaterThan(2);
    for (const tick of ticks) {
      expect(tick.getAttribute("fill")).toBe("currentColor");
      expect(tick.style.fill).toBe("currentColor");
    }
  });

  it("takes the digits for the values of a unit that is not a percentage", () => {
    const { container } = render(<Chart label="Power" points={[{ t: 0, w: 120.5 }, { t: 4, w: 180 }]} lines={[{ key: "w", label: "Power", tone: "warn" }]} unit=" W" digits={1} />);
    const ticks = [...container.querySelectorAll(".recharts-cartesian-axis-tick-value")].map((t) => t.textContent);
    expect(ticks.some((t) => /\d\.\d W$/.test(t ?? ""))).toBe(true);
  });

  it("shows the values at the moment under the pointer, a dash for a line with no reading", async () => {
    const { container } = render(<Chart label="Load" points={POINTS} lines={LINES} unit="%" max={100} />);
    const wrapper = container.querySelector(".recharts-wrapper") as HTMLElement;
    fireEvent.mouseMove(wrapper, { clientX: 160, clientY: 80 });
    await waitFor(() => expect(container.querySelector(".fd-chart-tip")).not.toBeNull());
    const tip = container.querySelector(".fd-chart-tip");
    expect(tip?.querySelector(".fd-chart-tip-time")?.textContent).toMatch(/^\d+:\d\d$/);
    expect(tip?.querySelectorAll(".fd-chart-tip-line")).toHaveLength(3);
    expect(tip?.textContent).toContain("1:02");
    expect([...tip!.querySelectorAll("b")].map((b) => b.textContent)).toEqual(["88%", "42%", "—"]);
  });

  it("draws an empty frame, not an error, when there are no points", () => {
    const { container } = render(<Chart label="Load" points={[]} lines={LINES} unit="%" max={100} />);
    expect(container.querySelector(".fd-chart")).not.toBeNull();
    expect(container.querySelector(".fd-chart-tip")).toBeNull();
  });
});
