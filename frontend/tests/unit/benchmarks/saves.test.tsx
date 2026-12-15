// "save as" (JSON, PDF) on the run card and on the comparison: only a run that has ended can be saved. While it is queued
// or running the row is not there at all (not disabled); a stopped, interrupted or failed run keeps it (the API exports them).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BenchmarksPage } from "../../../src/pages/Benchmarks";
import { makeBackends, makeModel, makeRun, makeSetup, type Run } from "../../mocks/fixtures/benchmarks";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
vi.mock("modern-screenshot", () => ({ domToPng: vi.fn() }));

let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
  location.hash = "#/benchmarks";
});
afterEach(() => {
  cleanup();
  dialogs.remove();
  installFakeEventSource();
});

async function open(run: Run) {
  server.use(
    http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
    http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
    http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [run] })),
  );
  render(<BenchmarksPage params={[String(run.id)]} />);
  await screen.findByRole("heading", { name: "Benchmarks" });
  await waitFor(() => expect(screen.queryByText("Loading…")).not.toBeInTheDocument());
  await screen.findByRole("region", { name: "Run" });
}

const queued = (): Run => makeRun({ id: 7, status: "running", finished_at: null, models: [makeModel({ id: 71, run_id: 7, status: "queued", phase: "", started_at: null, finished_at: null, scores: null, speed: null, verdict: null })] });
const running = (): Run => makeRun({ id: 7, status: "running", finished_at: null, models: [makeModel({ id: 71, run_id: 7, status: "running", phase: "model 1/1: scenario 1/9", finished_at: null, scores: null, speed: null, verdict: null })] });

const CASES: [string, () => Run, boolean][] = [
  ["queued", queued, false],
  ["running", running, false],
  ["finished", () => makeRun({ id: 7, status: "done" }), true],
  ["stopped", () => makeRun({ id: 7, status: "stopped" }), true],
  ["interrupted", () => makeRun({ id: 7, status: "interrupted" }), true],
  ["failed", () => makeRun({ id: 7, status: "error", error: "RuntimeError: backend went away" }), true],
];

describe("save as on the run card", () => {
  it.each(CASES)("a %s run has its save as row only once it has ended", async (_state, make, saved) => {
    await open(make());
    const present = screen.queryByText("save as") !== null;
    expect(present).toBe(saved);
    expect(screen.queryByRole("link", { name: "JSON" }) !== null).toBe(saved);
    // not disabled buttons either: while the run goes there is no JSON or PDF control at all
    expect(screen.queryByRole("button", { name: "PDF" }) !== null).toBe(saved);
    if (saved) expect(screen.getByRole("link", { name: "JSON" })).toHaveAttribute("href", "/api/benchmarks/runs/7/export?format=json");
  });
});
