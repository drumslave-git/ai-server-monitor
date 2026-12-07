import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metricText } from "../../../src/kit";
import { MetricChart, Sparkline, Tile, TileGrid, TileMetric } from "../../../src/kit/metrics";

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
});

describe("Sparkline and tiles", () => {
  it("a sparkline is named by its number", () => {
    const { container } = render(<Sparkline label="used" points={POINTS} warn={80} crit={95} />);
    expect(screen.getByRole("img", { name: "used: 2 readings" })).toBeInTheDocument();
    expect(container.querySelectorAll(".recharts-line")).toHaveLength(1);
  });

  it("a tile names its check with a link, shows the status, the time and its numbers", () => {
    render(
      <TileGrid
        storageKey="test.tiles"
        tiles={[
          {
            id: "test:disk",
            metrics: 2,
            content: (
              <Tile name="Disk usage" href="#/jobs/test:disk" status={<span>warning</span>} meta="ran 5m ago">
                <TileMetric label="used" value="91%" tone="warn">
                  <span>spark</span>
                </TileMetric>
                <TileMetric label="inodes" value="12%">
                  <span>spark</span>
                </TileMetric>
              </Tile>
            ),
          },
        ]}
      />,
    );
    const tile = screen.getByRole("region", { name: "Disk usage" });
    expect(screen.getByRole("link", { name: "Disk usage" })).toHaveAttribute("href", "#/jobs/test:disk");
    expect(tile).toHaveTextContent("ran 5m ago");
    expect(screen.getByText("91%")).toHaveClass("fd-t-warn");
    expect(screen.getByText("12%")).not.toHaveClass("fd-t-warn");
  });
});
