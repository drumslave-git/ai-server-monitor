// The dashboard's tiles: one per check with its status, when it ran and its numbers as small charts.
import { act, render, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationProvider } from "../../../src/automation";
import { DashboardPage } from "../../../src/pages/Dashboard";
import { dashboardJobs, dashboardStatus, nowSeconds } from "../../mocks/fixtures/dashboard";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(target: Element) {
        // the grid's box is desktop-wide, the charts small (happy-dom has no layout: the grid is measured 0 first, then this)
        const width = target.classList.contains("fd-tiles") ? 1000 : 160;
        this.cb([{ target, contentRect: { width, height: 32 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  const now = nowSeconds();
  server.use(
    http.get("/api/status", () => HttpResponse.json(dashboardStatus(now))),
    http.get("/api/jobs", () => HttpResponse.json(dashboardJobs(now))),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  location.hash = "";
});

const renderDashboard = () =>
  render(
    <AutomationProvider>
      <DashboardPage />
    </AutomationProvider>,
  );
const tile = (name: string) => screen.findByRole("region", { name });

describe("check tiles", () => {
  it("shows one tile per check with its name as a link, its status and when it ran", async () => {
    renderDashboard();
    const disk = await tile("Disk usage");
    expect(within(disk).getByRole("link", { name: "Disk usage" })).toHaveAttribute("href", "#/jobs/test%3Adisk");
    expect(within(disk).getByText("warning")).toBeInTheDocument();
    expect(disk).toHaveTextContent("ran 10m ago");
    expect(within(await tile("Services")).getByText("OK")).toBeInTheDocument();
  });

  it("shows the last reading of each number with its unit and a small chart of the readings", async () => {
    renderDashboard();
    const disk = await tile("Disk usage");
    expect(disk).toHaveTextContent("used91%");
    expect(disk).toHaveTextContent("inodes12%");
    expect(within(disk).getByRole("img", { name: "used: 5 readings" })).toBeInTheDocument();
    expect(within(await tile("Load")).getByText("0.4")).toBeInTheDocument();
  });

  it("a check that never ran says so, and has no numbers", async () => {
    renderDashboard();
    const fresh = await tile("Fresh check");
    expect(within(fresh).getByText("never run")).toBeInTheDocument();
    expect(within(fresh).queryByRole("img")).not.toBeInTheDocument();
    expect(fresh).not.toHaveTextContent("ran ");
  });

  it("with no check says where to get one", async () => {
    server.use(http.get("/api/checks/tiles", () => HttpResponse.json([])));
    renderDashboard();
    expect(await screen.findByText(/No checks yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Write one" })).toHaveAttribute("href", "#/jobs/new");
    expect(screen.getByRole("link", { name: "add one from the gallery" })).toHaveAttribute("href", "#/jobs?view=gallery");
  });

  it("reads the tiles again when a run finishes", async () => {
    let calls = 0;
    server.use(
      http.get("/api/checks/tiles", () => {
        calls += 1;
        return HttpResponse.json([]);
      }),
    );
    renderDashboard();
    await screen.findByText(/No checks yet\./);
    const before = calls;
    act(() => FakeEventSource.current().emit("job.finished", { slug: "test:disk", run_id: 5 }));
    await vi.waitFor(() => expect(calls).toBeGreaterThan(before));
  });
});

describe("the places of the tiles", () => {
  const KEY = "asm.dashboard.tiles";
  const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, { i: string; x: number; y: number; w: number; h: number }[]>;
  const place = (i: string, w = 6, h = 4) => ({ i, x: 0, y: 0, w, h });

  it("gives every check a place at each breakpoint and keeps them in the browser", async () => {
    renderDashboard();
    await tile("Disk usage");
    await vi.waitFor(() => expect(Object.keys(saved()).sort()).toEqual(["lg", "md", "xs"]));
    const lg = saved().lg;
    expect(lg.map((l) => l.i).sort()).toEqual(["test:disk", "test:fresh", "test:load", "test:services"]);
    // three side by side on a wide panel; a check with two numbers is taller than one with none
    expect(lg.find((l) => l.i === "test:disk")).toMatchObject({ w: 4, h: 7 });
    expect(lg.find((l) => l.i === "test:load")!.h).toBeLessThan(lg.find((l) => l.i === "test:disk")!.h);
    expect(new Set(lg.map((l) => `${l.x},${l.y}`)).size).toBe(lg.length);
    expect(saved().xs.every((l) => l.w === 1)).toBe(true);
  });

  it("reads the saved places back, gives a new check a place and drops one that is gone", async () => {
    localStorage.setItem(KEY, JSON.stringify({ lg: [place("test:disk", 8, 6), place("test:gone")], md: [place("test:disk", 8, 6)], xs: [] }));
    renderDashboard();
    await tile("Disk usage");
    await vi.waitFor(() => expect(saved().lg.length).toBe(4));
    const lg = saved().lg;
    expect(lg.find((l) => l.i === "test:disk")).toMatchObject({ w: 8, h: 6 });
    expect(lg.some((l) => l.i === "test:gone")).toBe(false);
    const fresh = lg.find((l) => l.i === "test:fresh")!;
    expect(fresh.w).toBe(4);
    expect(fresh.h).toBeGreaterThan(0);
  });

  it("a saved text that is not JSON is ignored", async () => {
    localStorage.setItem(KEY, "{not json");
    renderDashboard();
    await tile("Disk usage");
    await vi.waitFor(() => expect(saved().lg).toHaveLength(4));
  });

  it("a saved place of the wrong shape is ignored", async () => {
    localStorage.setItem(KEY, JSON.stringify({ lg: [{ i: 5 }, "x", null], md: "no" }));
    renderDashboard();
    await tile("Disk usage");
    await vi.waitFor(() => expect(saved().lg).toHaveLength(4));
    expect(saved().md).toHaveLength(4);
  });
});
