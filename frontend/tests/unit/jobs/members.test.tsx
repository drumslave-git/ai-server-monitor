// The jobs of a summary on the form (`#/jobs/<summary>/edit`, `#/jobs/new/summary`): the ordered list with its up, down and
// remove buttons, the picker that adds a job, what is said about a job that gives up its own schedule, and what Save sends.
// Dragging a row with the pointer is not tested: the kit's sortable list owns it (tests/unit/kit/part1-sortable.test.tsx).
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AutomationProvider } from "../../../src/automation";
import { JobsPage } from "../../../src/pages/Jobs";
import { SummaryEdit } from "../../../src/pages/jobs/Summary";
import { makeJob } from "../../mocks/fixtures/dashboard";
import { jobsList, mcpTools, type JobItem } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { installFakeEventSource } from "../shell/fake-event-source";
import { toolsAnswered, watchGets, type GetSpy } from "../tools-answer";

installFakeEventSource();
// happy-dom has no ARIA reflection (element.ariaDisabled); the focus hand-over after a move reads it, as a browser has it.
beforeAll(() => {
  Object.defineProperty(Element.prototype, "ariaDisabled", { configurable: true, get: function (this: Element) { return this.getAttribute("aria-disabled"); } });
});
afterAll(() => {
  delete (Element.prototype as unknown as Record<string, unknown>).ariaDisabled;
});
let dialogs: ReturnType<typeof installDialogBehaviour>;
let getSpy: GetSpy; // calls through: only to see when the tools request has been answered
beforeEach(() => {
  dialogs = installDialogBehaviour();
  getSpy = watchGets();
  serve(jobsList().jobs);
  server.use(http.get("/api/mcp/tools", () => HttpResponse.json(mcpTools())));
});
afterEach(() => {
  getSpy.mockRestore();
  dialogs.remove();
  location.hash = "";
});

/** `GET /api/jobs` answers these jobs, and `GET /api/jobs/<slug>` the same ones by slug. */
function serve(items: JobItem[]) {
  server.use(
    http.get("/api/jobs", () => HttpResponse.json({ jobs: items })),
    http.get("/api/jobs/:slug", ({ params }) => {
      const job = items.find((j) => j.slug === decodeURIComponent(String(params.slug)));
      return job ? HttpResponse.json(job) : HttpResponse.json({ detail: "Job not found" }, { status: 404 });
    }),
  );
}

async function openForm(params: string[], title: string) {
  render(
    <AutomationProvider>
      <JobsPage params={params} />
    </AutomationProvider>,
  );
  await screen.findByRole("heading", { level: 1, name: title });
  if (/summary|Example daily/i.test(title)) await toolsAnswered(getSpy); // only a summary has the domains field
}

/** Records what Save sends (PATCH of an edit, POST of a new summary) and answers with the summary. */
function captureSave(method: "patch" | "post", path: string) {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http[method](path, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json(makeJob({ slug: String(body.slug ?? "daily"), name: String(body.name), kind: "summary" }), { status: method === "post" ? 201 : 200 });
    }),
  );
  return bodies;
}

const list = (name: string) => screen.getByRole("list", { name });
const DAILY_LIST = "Jobs of Example daily, in the order they run";
/** The names of the rows, in order (from the handles: "Move <name>, 1 of 2"). */
const rowNames = () => screen.getAllByRole("button", { name: /^\d+: Move .*, \d+ of \d+$/ }).map((b) => b.getAttribute("aria-label")!.replace(/^\d+: Move (.*), \d+ of \d+$/, "$1"));
const addJob = async (user: ReturnType<typeof userEvent.setup>, ...names: string[]) => {
  for (const name of names) {
    await user.click(screen.getByRole("button", { name: "add job" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: new RegExp(name) }));
  }
};

/** The panel "Jobs in this summary". */
const jobsPanel = () => screen.getByRole("heading", { level: 2, name: "Jobs in this summary" }).closest("section")!;

describe("the list of jobs in a summary", () => {
  it("shows the jobs in the order they run, with their slugs, and how to move them", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    const panel = screen.getByRole("heading", { level: 2, name: "Jobs in this summary" }).closest("section")!;
    // the count says what it counts
    expect(panel.querySelector(".fd-meta")).toHaveTextContent(/^2 jobs$/);
    expect(within(panel).getByText("They run in this order, then the summary sums them up.")).not.toHaveClass("fd-meta");
    const rows = within(list(DAILY_LIST)).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Disk usage");
    expect(rows[0]).toHaveTextContent("test:disk");
    expect(rows[1]).toHaveTextContent("Services");
    expect(rows[1]).toHaveTextContent("test:services");
    expect(rows[0]).not.toHaveTextContent("not saved yet");
    expect(screen.getByText(/^Drag a row by its number/)).toBeInTheDocument();
  });

  it("is not on the page of a check", async () => {
    await openForm(["test:fresh"], "Fresh check");
    expect(screen.queryByRole("heading", { level: 2, name: "Jobs in this summary" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "add job" })).not.toBeInTheDocument();
  });

  it("moves a job down and up, and sends the new order", async () => {
    const bodies = captureSave("patch", "/api/jobs/:slug");
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "move Disk usage down" }));
    expect(rowNames()).toEqual(["Services", "Disk usage"]);
    await user.click(screen.getByRole("button", { name: "move Disk usage up" }));
    expect(rowNames()).toEqual(["Disk usage", "Services"]);
    await user.click(screen.getByRole("button", { name: "move Services up" }));
    expect(rowNames()).toEqual(["Services", "Disk usage"]);
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ members: ["test:services", "test:disk"] });
  });

  it("the edit of a summary sends its schedule and notify but no summaries", async () => {
    const bodies = captureSave("patch", "/api/jobs/:slug");
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    // save is pressed only when the summary differs from what it was
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    await user.type(screen.getByLabelText(/^name/), " 2");
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ members: ["test:disk", "test:services"], interval_s: null, cron: "0 6 * * *", notify: "changed" });
    expect(bodies[0]).not.toHaveProperty("summaries");
    expect(bodies[0]).not.toHaveProperty("slug");
  });

  it("while it saves the save button says so and is read out as busy; a second press sends nothing", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let sent = 0;
    server.use(
      http.patch("/api/jobs/:slug", async () => {
        sent += 1;
        await held;
        return HttpResponse.json({ detail: "Name taken" }, { status: 409 });
      }),
    );
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^name/), " 2");
    await user.click(screen.getByRole("button", { name: "save" }));
    const saving = await screen.findByRole("button", { name: "saving…" });
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(saving).not.toHaveAttribute("disabled");
    await user.click(saving);
    expect(sent).toBe(1);
    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
    expect(screen.getByRole("button", { name: "save" })).not.toHaveAttribute("aria-busy");
  });

  it("a new slug renames the summary and opens it under that slug", async () => {
    const user = userEvent.setup();
    const bodies = captureSave("patch", "/api/jobs/:slug");
    await openForm(["daily", "edit"], "Edit Example daily");
    expect(screen.getByText(/Changing it keeps its runs and history; links to the old slug stop working/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/^slug/));
    await user.type(screen.getByLabelText(/^slug/), "review:daily");
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/review:daily"));
    expect(bodies[0]).toMatchObject({ slug: "review:daily" });
  });

  it("a refused rename shows the server's reason and stays on the form", async () => {
    const user = userEvent.setup();
    server.use(http.patch("/api/jobs/:slug", () => HttpResponse.json({ detail: "the job is running: change its slug when the run has finished" }, { status: 409 })));
    location.hash = "#/jobs/daily/edit";
    await openForm(["daily", "edit"], "Edit Example daily");
    await user.clear(screen.getByLabelText(/^slug/));
    await user.type(screen.getByLabelText(/^slug/), "review:daily");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("the job is running: change its slug when the run has finished");
    expect(location.hash).toBe("#/jobs/daily/edit");
  });

  it("discard, right before save, leaves the form for the summary, nothing saved", async () => {
    const bodies = captureSave("patch", "/api/jobs/:slug");
    location.hash = "#/jobs/daily/edit";
    await openForm(["daily", "edit"], "Edit Example daily");
    const names = [...document.querySelectorAll(".fd-head-acts button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names.slice(-2)).toEqual(["discard", "save"]);
    expect(screen.queryByRole("link", { name: "cancel" })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "remove Services" }));
    await user.click(screen.getByRole("button", { name: "discard" }));
    expect(location.hash).toBe("#/jobs/daily");
    expect(bodies).toHaveLength(0);
  });

  it("removes a job from the list and counts the rest", async () => {
    const bodies = captureSave("patch", "/api/jobs/:slug");
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "remove Services" }));
    expect(rowNames()).toEqual(["Disk usage"]);
    expect(jobsPanel().querySelector(".fd-meta")).toHaveTextContent("1");
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ members: ["test:disk"] });
  });

  it("says so when the last job is removed, and the hint on dragging goes", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "remove Disk usage" }));
    await user.click(screen.getByRole("button", { name: "remove Services" }));
    expect(screen.getByText("No jobs yet. Add the jobs this summary runs.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: DAILY_LIST })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Drag a row by its number/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^They run in this order/), "the order goes with the list").not.toBeInTheDocument();
  });

  it("a member that is not among the jobs is shown by its slug", async () => {
    serve(jobsList().jobs.map((j) => (j.slug === "daily" ? { ...j, members: ["test:disk", "ghost"] } : j)));
    await openForm(["daily", "edit"], "Edit Example daily");
    expect(rowNames()).toEqual(["Disk usage", "ghost"]);
    expect(screen.getByRole("button", { name: "remove ghost" })).toBeInTheDocument();
  });

  it("names the other summaries a job is in", async () => {
    const items = jobsList().jobs.map((j) => (j.slug === "test:disk" ? { ...j, summaries: ["daily", "weekly"] } : j));
    serve([...items, makeJob({ slug: "weekly", name: "Weekly review", kind: "summary", interval_s: null, members: ["test:disk"] })]);
    await openForm(["daily", "edit"], "Edit Example daily");
    const first = within(list(DAILY_LIST)).getAllByRole("listitem")[0];
    expect(first).toHaveTextContent("test:disk · also in Weekly review");
    expect(within(list(DAILY_LIST)).getAllByRole("listitem")[1]).not.toHaveTextContent("also in");
  });
});

describe("adding a job to a summary", () => {
  it("offers the jobs that are not in the summary yet, in groups, with where they run", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    await userEvent.setup().click(screen.getByRole("button", { name: "add job" }));
    const dialog = screen.getByRole("dialog", { name: "Add a job to Example daily" });
    const group = (label: string) => within(within(dialog).getByRole("region", { name: label }));
    expect(within(dialog).getAllByRole("region").map((r) => r.querySelector("h3")?.textContent)).toEqual(["other", "script", "test", "no prefix"]);
    expect(group("test").getAllByRole("button").map((b) => b.textContent)).toEqual([
      expect.stringContaining("Solo check"),
      expect.stringContaining("Fresh check"),
      expect.stringContaining("Builtin check"),
      expect.stringContaining("Edited builtin"),
    ]);
    expect(group("test").getByRole("button", { name: /Solo check/ })).toHaveTextContent("test:solo · every 2 hours");
    expect(group("no prefix").getByRole("button", { name: /Loose check/ })).toHaveTextContent("loose · no schedule (manual)");
    expect(within(dialog).queryByRole("button", { name: /Disk usage/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Services/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Example daily/ })).not.toBeInTheDocument();
  });

  it("finds a job by its name or its slug", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "add job" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByRole("searchbox", { name: "filter" }), "fresh");
    expect(within(dialog).getAllByRole("button").filter((b) => b.textContent !== "close")).toHaveLength(1);
    expect(within(dialog).getByRole("button", { name: /Fresh check/ })).toBeInTheDocument();
    await user.clear(within(dialog).getByRole("searchbox", { name: "filter" }));
    await user.type(within(dialog).getByRole("searchbox", { name: "filter" }), "other:llm");
    expect(within(dialog).getByRole("button", { name: /Made by the model/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Fresh check/ })).not.toBeInTheDocument();
  });

  it("a picked job is added at the end, closes the picker and is sent on save", async () => {
    const bodies = captureSave("patch", "/api/jobs/:slug");
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await addJob(user, "Loose check");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["Disk usage", "Services", "Loose check"]);
    expect(within(list(DAILY_LIST)).getAllByRole("listitem")[2]).toHaveTextContent("loose · added, not saved yet");
    expect(jobsPanel().querySelector(".fd-meta")).toHaveTextContent("3");
    expect(screen.queryByText("Its own schedule will be removed")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ members: ["test:disk", "test:services", "loose"] });
  });

  it("a picked job is no longer offered", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await addJob(user, "Loose check");
    await user.click(screen.getByRole("button", { name: "add job" }));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /Loose check/ })).not.toBeInTheDocument();
  });

  it("a removed job is offered again", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "remove Services" }));
    await user.click(screen.getByRole("button", { name: "add job" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: /Services/ })).toBeInTheDocument();
  });

  it("says when every job is in the summary already", async () => {
    const items = jobsList().jobs.filter((j) => j.slug === "daily" || j.slug.startsWith("test:d") || j.slug === "test:services");
    serve(items);
    await openForm(["daily", "edit"], "Edit Example daily");
    await userEvent.setup().click(screen.getByRole("button", { name: "add job" }));
    expect(within(screen.getByRole("dialog")).getByText("Every job is in this summary already.")).toBeInTheDocument();
  });

  it("closing the picker adds nothing", async () => {
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "add job" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["Disk usage", "Services"]);
  });

  it("shows where a job that is in another summary runs, without a schedule note", async () => {
    const items = jobsList().jobs.map((j) => (j.slug === "test:solo" ? { ...j, interval_s: null, summaries: ["weekly"] } : j));
    serve([...items, makeJob({ slug: "weekly", name: "Weekly review", kind: "summary", interval_s: null, members: ["test:solo"] })]);
    await openForm(["daily", "edit"], "Edit Example daily");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "add job" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: /Solo check/ })).toHaveTextContent("test:solo · in Weekly review");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Solo check/ }));
    expect(within(list(DAILY_LIST)).getAllByRole("listitem")[2]).toHaveTextContent("test:solo · also in Weekly review · added, not saved yet");
  });
});

describe("a new summary", () => {
  it("starts with no jobs and says how to add them: the empty line is the first and only line under the pane's head", async () => {
    await openForm(["new", "summary"], "New summary");
    const empty = screen.getByText("No jobs yet. Add the jobs this summary runs.");
    expect(empty).toHaveClass("fd-empty");
    expect(empty.parentElement?.firstElementChild, "nothing over the empty line").toBe(empty);
    expect(within(jobsPanel()).queryByText(/^They run in this order/)).not.toBeInTheDocument();
    expect(jobsPanel().querySelector(".fd-meta")).toHaveTextContent("0");
  });

  it("calls itself 'this summary' until it has a name, then uses the name", async () => {
    await openForm(["new", "summary"], "New summary");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "add job" }));
    expect(screen.getByRole("dialog", { name: "Add a job to this summary" })).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "close" }));
    await addJob(user, "Solo check");
    expect(screen.getByRole("list", { name: "Jobs of this summary, in the order they run" })).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: /^name/ }), "Weekly");
    expect(screen.getByRole("list", { name: "Jobs of Weekly, in the order they run" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "add job" }));
    expect(screen.getByRole("dialog", { name: "Add a job to Weekly" })).toBeInTheDocument();
  });

  it("is sent with the jobs in the order they were added", async () => {
    const bodies = captureSave("post", "/api/jobs");
    await openForm(["new", "summary"], "New summary");
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: /^name/ }), "Weekly");
    await user.type(screen.getByRole("textbox", { name: /^prompt/ }), "Sum up the week for me.");
    await addJob(user, "Loose check", "Fresh check");
    await user.click(screen.getByRole("button", { name: "move Fresh check up" }));
    await user.click(screen.getByRole("button", { name: "create summary" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ kind: "summary", slug: "weekly", members: ["test:fresh", "loose"] });
    await waitFor(() => expect(location.hash).toBe("#/jobs/weekly"));
  });
});

describe("the form of a summary when the slug changes while its read is under way", () => {
  const first = makeJob({ slug: "first-sum", name: "First sum", kind: "summary", members: [] });
  const second = makeJob({ slug: "second-sum", name: "Second sum", kind: "summary", members: [] });
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
  /** The jobs answer from the list; `first-sum` is read only after `release`, and then answers with `older`. */
  function slowFirst(older: () => Response) {
    let release!: () => void;
    let landed = false;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get("/api/jobs", () => HttpResponse.json({ jobs: [first, second] })),
      http.get("/api/jobs/:slug", async ({ params }) => {
        if (params.slug === "second-sum") return HttpResponse.json(second);
        await gate;
        landed = true;
        return older();
      }),
    );
    return { release, landed: () => landed };
  }

  it("shows the form of the newest slug when the slower read of the one left behind lands after it", async () => {
    const read = slowFirst(() => HttpResponse.json(first));
    const view = render(<SummaryEdit slug="first-sum" />);
    view.rerender(<SummaryEdit slug="second-sum" />);
    await screen.findByRole("heading", { level: 1, name: "Edit Second sum" });
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(screen.getByRole("heading", { level: 1, name: "Edit Second sum" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Edit First sum" })).not.toBeInTheDocument();
  });

  it("does not show the error of the read of the slug left behind", async () => {
    const read = slowFirst(() => HttpResponse.json({ detail: "Job not found" }, { status: 404 }));
    const view = render(<SummaryEdit slug="first-sum" />);
    view.rerender(<SummaryEdit slug="second-sum" />);
    await screen.findByRole("heading", { level: 1, name: "Edit Second sum" });
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(screen.queryByText("Job not found")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Edit Second sum" })).toBeInTheDocument();
  });

  it("shows Loading… instead of the form of the slug left behind until the new one is read", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get("/api/jobs", () => HttpResponse.json({ jobs: [first, second] })),
      http.get("/api/jobs/:slug", async ({ params }) => {
        if (params.slug === "first-sum") return HttpResponse.json(first);
        await gate;
        return HttpResponse.json(second);
      }),
    );
    const view = render(<SummaryEdit slug="first-sum" />);
    await screen.findByRole("heading", { level: 1, name: "Edit First sum" });
    view.rerender(<SummaryEdit slug="second-sum" />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Edit First sum" })).not.toBeInTheDocument();
    release();
    await screen.findByRole("heading", { level: 1, name: "Edit Second sum" });
  });

  it("clears the error of the slug left behind when the next one is asked for", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get("/api/jobs", () => HttpResponse.json({ jobs: [first, second] })),
      http.get("/api/jobs/:slug", async ({ params }) => {
        if (params.slug === "first-sum") return HttpResponse.json({ detail: "Job not found" }, { status: 404 });
        await gate;
        return HttpResponse.json(second);
      }),
    );
    const view = render(<SummaryEdit slug="first-sum" />);
    expect(await screen.findByText("Job not found")).toBeInTheDocument();
    view.rerender(<SummaryEdit slug="second-sum" />);
    expect(screen.queryByText("Job not found")).not.toBeInTheDocument();
    release();
    await screen.findByRole("heading", { level: 1, name: "Edit Second sum" });
  });
});
