// A run of a check (`#/jobs/<slug>/runs/<id>`): what it said, and Fix with AI for a run that failed.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { placeConversation, runPlace } from "../../../src/chat/conversation";
import { takeExplain } from "../../../src/components/Explain";
import { authorEvents, sseResponse } from "../../mocks/fixtures/chat";
import { scriptRuns } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";
import { renderJobs } from "./support";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
  placeConversation(runPlace(53), null);
});

const openRun = async (id: string) => {
  renderJobs("script:disk", "runs", id);
  await screen.findByRole("heading", { level: 1, name: `Run #${id}` });
};

describe("a run that said warning", () => {
  it("shows the status, when it started and how, and the whole result", async () => {
    await openRun("51");
    expect(screen.getByRole("link", { name: "← Disk of the root volume" })).toHaveAttribute("href", "#/jobs/script%3Adisk");
    expect(await screen.findByText("DISK WARNING - 91% used", { selector: ".fd-data" })).toBeInTheDocument();
    expect(document.body).toHaveTextContent("exit code 1 · 1 min 35 s · 40 B");
    expect(screen.getByText("scheduled")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "fix with AI" })).not.toBeInTheDocument();
    // the status is the panel's title and is said once: the result under it does not repeat it
    expect(screen.getAllByText("warning")).toHaveLength(1);
    expect(screen.getByText("warning").closest("h2")).not.toBeNull();
  });

  it("has Explain for the run, which asks the chat to explain this run", async () => {
    const user = userEvent.setup();
    await openRun("51");
    await screen.findByText("DISK WARNING - 91% used", { selector: ".fd-data" });
    await user.click(screen.getAllByRole("button", { name: "explain" })[0]);
    expect(location.hash).toBe("#/chat/new");
    expect(takeExplain()).toEqual({ runId: 51, finding: null });
  });

  it("run now starts the check and shows the new run", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/jobs/:slug/run", () => HttpResponse.json({ run_id: 90 })));
    await openRun("51");
    await user.click(screen.getByRole("button", { name: "run now: Disk of the root volume" }));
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
    expect(screen.getAllByText("error")).toHaveLength(1);
    expect(screen.getByText(/A chat with the main model, here and listed in Chat/)).toBeInTheDocument();
  });

  it("starts the conversation for this run on this page, which stays", async () => {
    const user = userEvent.setup();
    const asked: unknown[] = [];
    const fix = { label: "Fix with AI: Disk of the root volume, run from 2026-12-06 10:00", source: "Run 53", check: "script:disk", name: "Disk of the root volume" };
    server.use(
      http.post("/api/chat/fix-run", async ({ request }) => {
        asked.push(await request.json());
        return sseResponse(authorEvents(fix));
      }),
    );
    location.hash = "#/jobs/script:disk/runs/53";
    await openRun("53");
    await user.click(await screen.findByRole("button", { name: "fix with AI" }));
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(asked).toEqual([{ run_id: 53 }]);
    expect(location.hash).toBe("#/jobs/script:disk/runs/53");
    expect(screen.queryByRole("button", { name: "fix with AI" })).not.toBeInTheDocument();
  });
});
