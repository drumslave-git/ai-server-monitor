// A run of a check (`#/jobs/<slug>/runs/<id>`): what it said, and Fix with AI for a run that failed.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { takeAuthor } from "../../../src/components/Author";
import { scriptRuns } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";
import { renderJobs } from "./support";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
});

const openRun = async (id: string) => {
  renderJobs("script:disk", "runs", id);
  await screen.findByRole("heading", { level: 1, name: `Disk of the root volume, run #${id}` });
};

describe("a run that said warning", () => {
  it("shows the status, when it started and how, and the whole result", async () => {
    await openRun("51");
    expect(screen.getByRole("link", { name: "← Disk of the root volume" })).toHaveAttribute("href", "#/jobs/script%3Adisk");
    expect(await screen.findByText("DISK WARNING - 91% used", { selector: ".fd-data" })).toBeInTheDocument();
    expect(screen.getByText("exit code 1 · 1 min 35 s · 40 B")).toBeInTheDocument();
    expect(screen.getByText("scheduled")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "fix with AI" })).not.toBeInTheDocument();
  });

  it("run now starts the check and shows the new run", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/jobs/:slug/run", () => HttpResponse.json({ run_id: 90 })));
    await openRun("51");
    await user.click(screen.getByRole("button", { name: "Run Disk of the root volume now" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/script:disk/runs/90"));
  });

  it("reads the run again when the check finishes", async () => {
    await openRun("51");
    await screen.findByText("DISK WARNING - 91% used", { selector: ".fd-data" });
    server.use(http.get("/api/jobs/runs/:id", () => HttpResponse.json({ ...scriptRuns()[1], summary: "DISK WARNING - 92% used" })));
    act(() => FakeEventSource.current().emit("job.finished", { slug: "script:disk", run_id: 51 }));
    expect(await screen.findByText("DISK WARNING - 92% used", { selector: ".fd-data" })).toBeInTheDocument();
  });

  it("shows the message when the run is not found", async () => {
    renderJobs("script:disk", "runs", "999");
    expect(await screen.findByText(/This run could not be loaded/)).toBeInTheDocument();
  });

  it("says a run that is still running is running", async () => {
    server.use(http.get("/api/jobs/runs/:id", () => HttpResponse.json({ ...scriptRuns()[1], status: "running", finished: null })));
    await openRun("51");
    expect(await screen.findByText("The script is running. This view updates when it ends.")).toBeInTheDocument();
  });
});

describe("Fix with AI", () => {
  it("is open on a run that failed, and shows the error of the run", async () => {
    await openRun("53");
    expect(await screen.findByRole("button", { name: "fix with AI" })).toBeInTheDocument();
    expect(screen.getAllByText("df: command not found").length).toBeGreaterThan(0);
    expect(screen.getByText(/Opens a new chat with the main model/)).toBeInTheDocument();
  });

  it("opens a new chat for this run, and asks the server for nothing itself", async () => {
    const user = userEvent.setup();
    const posts: string[] = [];
    server.events.on("request:start", ({ request }) => {
      if (request.method === "POST") posts.push(new URL(request.url).pathname);
    });
    await openRun("53");
    await user.click(await screen.findByRole("button", { name: "fix with AI" }));
    expect(location.hash).toBe("#/chat/new");
    expect(takeAuthor()).toEqual({ kind: "fix", runId: 53 });
    expect(posts).toEqual([]);
    server.events.removeAllListeners();
  });
});
