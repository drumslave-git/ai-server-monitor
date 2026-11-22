// The emergency stop: the control in the rail (confirmed once to engage, none to release), the notice on every
// page and its precedence over the pause and benchmark notices, and the places that start something (the chat
// composer, the Run buttons, explain) that switch themselves off with a reason while it is on.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { AutomationNotice, AutomationProvider, AutomationSwitch, STOPPED_REASON, type AutomationState } from "../../../src/automation";
import { ExplainButton } from "../../../src/components/Explain";
import { ChatPage } from "../../../src/pages/Chat";
import { DashboardPage } from "../../../src/pages/Dashboard";
import { JobsPage } from "../../../src/pages/Jobs";
import { dashboardJobs, dashboardStatus, nowSeconds } from "../../mocks/fixtures/dashboard";
import { jobsList } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "./fake-event-source";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
  history.replaceState(null, "", "#/");
});

const running: AutomationState = {
  paused: false,
  since: null,
  by: null,
  queued_actions: 0,
  benchmark: { active: false, run_id: null, since: null },
  emergency: { active: false, since: null, by: null },
};
const stopped = (over: Partial<AutomationState> = {}): AutomationState => ({
  ...running,
  emergency: { active: true, since: Date.now() / 1000 - 120, by: "ui" },
  ...over,
});
/** What a running benchmark looks like: it has turned the stop on itself and holds it. */
const benchmarking = (over: Partial<AutomationState> = {}): AutomationState => ({
  ...running,
  benchmark: { active: true, run_id: 7, since: Date.now() / 1000 - 60 },
  emergency: { active: true, since: Date.now() / 1000 - 60, by: "benchmark" },
  ...over,
});
const serve = (state: AutomationState) => server.use(http.get("/api/automation", () => HttpResponse.json(state)));

function renderShell() {
  return render(
    <AutomationProvider>
      <AutomationSwitch />
      <AutomationNotice />
    </AutomationProvider>,
  );
}

describe("the control in the rail", () => {
  it("shows the lamp off and an emergency stop button while nothing is stopped, and no notice", async () => {
    serve(running);
    renderShell();
    expect(await screen.findByText("emergency stop off")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "emergency stop" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "release stop" })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("asks once before it stops, and a cancel sends nothing", async () => {
    serve(running);
    const posts: string[] = [];
    server.use(
      http.post("/api/emergency/:what", ({ params }) => {
        posts.push(String(params.what));
        return HttpResponse.json(stopped());
      }),
    );
    const user = userEvent.setup();
    renderShell();
    await user.click(await screen.findByRole("button", { name: "emergency stop" }));
    const dialog = await screen.findByRole("dialog", { name: "Stop everything?" });
    expect(dialog).toHaveTextContent("until you release the stop");
    await user.click(within(dialog).getByRole("button", { name: "cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(posts).toEqual([]);
    expect(screen.getByText("emergency stop off")).toBeInTheDocument();
  });

  it("stops with a POST to /api/emergency/stop after the confirmation and shows the stopped state from the answer", async () => {
    serve(running);
    const posts: { path: string; body: unknown }[] = [];
    server.use(
      http.post("/api/emergency/:what", async ({ request, params }) => {
        posts.push({ path: String(params.what), body: await request.json() });
        return HttpResponse.json(stopped());
      }),
    );
    const user = userEvent.setup();
    renderShell();
    await user.click(await screen.findByRole("button", { name: "emergency stop" }));
    await user.click(await screen.findByRole("button", { name: "stop" }));
    expect(await screen.findByText("emergency stop on")).toBeInTheDocument();
    expect(posts).toEqual([{ path: "stop", body: {} }]);
    expect(screen.getByRole("button", { name: "release stop" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "emergency stop" })).not.toBeInTheDocument();
  });

  it("releases with one click and no question", async () => {
    serve(stopped());
    const posts: string[] = [];
    server.use(
      http.post("/api/emergency/:what", ({ params }) => {
        posts.push(String(params.what));
        return HttpResponse.json(running);
      }),
    );
    const user = userEvent.setup();
    renderShell();
    await user.click(await screen.findByRole("button", { name: "release stop" }));
    expect(await screen.findByText("emergency stop off")).toBeInTheDocument();
    expect(posts).toEqual(["release"]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says why the stop failed and stays off", async () => {
    serve(running);
    server.use(http.post("/api/emergency/stop", () => HttpResponse.json({ detail: "Cannot stop now" }, { status: 500 })));
    const user = userEvent.setup();
    renderShell();
    await user.click(await screen.findByRole("button", { name: "emergency stop" }));
    await user.click(await screen.findByRole("button", { name: "stop" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot stop now");
    expect(screen.getByText("emergency stop off")).toBeInTheDocument();
  });

  it("shows the stop ON while a benchmark runs, and the release button is off with the reason", async () => {
    serve(benchmarking());
    renderShell();
    expect(await screen.findByText("emergency stop on")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "pause automation" })).toBeDisabled();
    const release = screen.getByRole("button", { name: "release stop" });
    expect(release).toBeDisabled();
    expect(release).toHaveAttribute("title", expect.stringContaining("On while a benchmark runs"));
    expect(screen.queryByRole("button", { name: "emergency stop" })).not.toBeInTheDocument();
  });

  it("keeps the release off during a benchmark also when the owner had set the stop before the run", async () => {
    serve(benchmarking({ emergency: { active: true, since: Date.now() / 1000 - 900, by: "ui" } }));
    renderShell();
    expect(await screen.findByRole("button", { name: "release stop" })).toBeDisabled();
  });

  it("is released again by hand once the run is over", async () => {
    serve(stopped());
    renderShell();
    expect(await screen.findByRole("button", { name: "release stop" })).toBeEnabled();
  });
});

describe("the notice", () => {
  it("says since when, what is off, and has a release button that releases", async () => {
    serve(stopped());
    const posts: string[] = [];
    server.use(
      http.post("/api/emergency/:what", ({ params }) => {
        posts.push(String(params.what));
        return HttpResponse.json(running);
      }),
    );
    const user = userEvent.setup();
    renderShell();
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(/Emergency stop on since \S/);
    expect(notice).toHaveTextContent("Nothing runs");
    await user.click(within(notice).getByRole("button", { name: "release" }));
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(posts).toEqual(["release"]);
  });

  it("leaves the time out when it is unknown", async () => {
    serve(stopped({ emergency: { active: true, since: null, by: "api" } }));
    renderShell();
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Emergency stop on");
    expect(notice).not.toHaveTextContent("since");
  });

  it("takes precedence over the pause notice", async () => {
    serve(stopped({ paused: true, since: Date.now() / 1000 - 600, by: "ui" }));
    renderShell();
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Emergency stop on");
    expect(screen.queryByText(/Automation paused since/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("gives way to the benchmark notice, which has no release button and says the stop is on meanwhile", async () => {
    serve(benchmarking());
    renderShell();
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("A benchmark is running");
    expect(notice).toHaveTextContent("The emergency stop is on meanwhile");
    expect(within(notice).queryByRole("button", { name: "release" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Emergency stop on since/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("shows the reason inside the notice when the release failed", async () => {
    serve(stopped());
    server.use(http.post("/api/emergency/release", () => HttpResponse.json({ detail: "Cannot release now" }, { status: 500 })));
    const user = userEvent.setup();
    renderShell();
    await user.click(await screen.findByRole("button", { name: "release" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Cannot release now");
    expect(screen.getByRole("status")).toContainElement(alert);
  });
});

describe("what switches itself off while stopped", () => {
  it("the chat composer: the box and the send button are off, with the reason", async () => {
    serve(stopped());
    history.replaceState(null, "", "#/chat/new");
    render(
      <AutomationProvider>
        <ChatPage />
      </AutomationProvider>,
    );
    const box = screen.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(box).toBeDisabled());
    expect(box).toHaveAttribute("placeholder", STOPPED_REASON);
    expect(screen.getByRole("button", { name: "send" })).toHaveAttribute("aria-disabled", "true");
  });

  it("the chat composer works while nothing is stopped", async () => {
    serve(running);
    history.replaceState(null, "", "#/chat/new");
    render(
      <AutomationProvider>
        <ChatPage />
      </AutomationProvider>,
    );
    const box = screen.getByRole("textbox", { name: "Message" });
    await screen.findByPlaceholderText("Ask about the server");
    expect(box).toBeEnabled();
  });

  it("the summary's run now button on the dashboard", async () => {
    serve(stopped());
    const now = nowSeconds();
    server.use(
      http.get("/api/status", () => HttpResponse.json(dashboardStatus(now))),
      http.get("/api/jobs", () => HttpResponse.json(dashboardJobs(now))),
    );
    render(
      <AutomationProvider>
        <DashboardPage />
      </AutomationProvider>,
    );
    const heading = await screen.findByRole("heading", { level: 2, name: "Disk is filling up on host-a" });
    const button = within(heading.closest("section")!).getByRole("button", { name: "Run Example daily now: its 2 jobs, then the summary" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("title", STOPPED_REASON);
  });

  it("the run buttons on the jobs page", async () => {
    serve(stopped());
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    render(
      <AutomationProvider>
        <JobsPage params={[]} />
      </AutomationProvider>,
    );
    const button = await screen.findByRole("button", { name: "Run Fresh check now" });
    await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "true"));
  });

  it("the explain button", async () => {
    serve(stopped());
    render(
      <AutomationProvider>
        <ExplainButton runId={3} />
      </AutomationProvider>,
    );
    const button = await screen.findByRole("button", { name: "explain" });
    await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "true"));
  });
});
