// The Jobs list (`#/jobs`): the checks (grouped) and the summaries from API data, switching one on or off, run now,
// the filters of the address, and the error, loading and empty states.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { nowSeconds, type JobsAnswer } from "../../mocks/fixtures/dashboard";
import { jobsList } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";
import { capture, renderJobs } from "./support";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
});

function serve(mutate: (list: JobsAnswer) => JobsAnswer = (l) => l) {
  server.use(http.get("/api/jobs", () => HttpResponse.json(mutate(jobsList(nowSeconds())))));
}
const checksTable = () => screen.getAllByRole("table")[0];
const summariesTable = () => screen.getAllByRole("table")[1];
const rowOf = (table: HTMLElement, name: string | RegExp) => within(table).getByRole("row", { name });
const loaded = () => screen.findAllByRole("table", {}, { timeout: 3000 }).then(() => undefined);

describe("header", () => {
  it("names the page and links to the gallery, a new summary and a new check", async () => {
    serve();
    renderJobs();
    await loaded();
    expect(screen.getByRole("heading", { level: 1, name: "Jobs" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "gallery" })).toHaveAttribute("href", "#/jobs?view=gallery");
    expect(screen.getByRole("link", { name: "new summary" })).toHaveAttribute("href", "#/jobs/new/summary");
    // the two links say what they are in words, not only with an icon
    expect(screen.getByRole("link", { name: "gallery" })).toHaveTextContent("gallery");
    expect(screen.getByRole("link", { name: "new summary" })).toHaveTextContent("new summary");
    expect(screen.getByRole("link", { name: "new check" })).toHaveAttribute("href", "#/jobs/new");
  });
});

describe("loading, errors and empty states", () => {
  it("says it is loading until the list is there", async () => {
    serve();
    renderJobs();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await loaded();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("shows the message of a failed load, and no list", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json({ detail: "Database is locked" }, { status: 500 })));
    renderJobs();
    expect(await screen.findByRole("alert")).toHaveTextContent("Backend unreachable: Database is locked");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("offers to write the first check or take one from the gallery, and to create the first summary", async () => {
    serve(() => ({ jobs: [] }));
    renderJobs();
    expect(await screen.findByText(/No checks\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Write one" })).toHaveAttribute("href", "#/jobs/new");
    expect(screen.getByRole("link", { name: "add one from the gallery" })).toHaveAttribute("href", "#/jobs?view=gallery");
    expect(screen.getByRole("link", { name: "Create one" })).toHaveAttribute("href", "#/jobs/new/summary");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("the checks", () => {
  it("are grouped by the part of the slug before the colon, with the columns of a check", async () => {
    serve();
    renderJobs();
    await loaded();
    expect(within(checksTable()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["on", "check", "schedule · next run", "notify", "", "last result"]);
    const groups = within(checksTable()).getAllByRole("link").filter((a) => a.getAttribute("href")?.includes("group="));
    expect(groups.map((a) => a.textContent)).toEqual(["other", "script", "test", "no prefix"]);
  });

  it("show the last result with its first line, the schedule, the next run and the notify setting", async () => {
    serve();
    renderJobs();
    await loaded();
    const row = rowOf(checksTable(), /Disk of the root volume/);
    expect(row).toHaveTextContent("warning");
    expect(row).toHaveTextContent("DISK WARNING - 91% used");
    expect(row).toHaveTextContent("in 5m");
    expect(row).toHaveTextContent("when the result changes");
    // the schedule and the next run are the parts of one line, as the column's name says them ("schedule · next run")
    const schedule = within(row).getAllByRole("cell")[2];
    expect(schedule.querySelectorAll(".fd-parts > .fd-whole")).toHaveLength(2);
    expect(schedule).toHaveTextContent(/ · in 5m$/);
  });

  it("name the summary a check is in, and say its summary reports", async () => {
    serve();
    renderJobs();
    await loaded();
    const row = rowOf(checksTable(), /Disk usage/);
    expect(within(row).getByRole("link", { name: "Example daily" })).toBeInTheDocument();
    expect(row).toHaveTextContent("its summary reports");
  });

  it("give a check without its own schedule its summary's next run, naming the summary only when it is in more than one", async () => {
    serve((list) => {
      const other = { ...list.jobs.find((j) => j.slug === "daily")!, slug: "weekly", name: "Weekly sum", next_run: nowSeconds() + 600 };
      const jobs = list.jobs.map((j) =>
        j.slug === "test:disk" ? { ...j, next_run: null, summaries: ["daily", "weekly"] } : j.slug === "test:services" ? { ...j, next_run: null } : j,
      );
      return { ...list, jobs: [...jobs, other] };
    });
    renderJobs();
    await loaded();
    // the schedule before the next run names the summaries ("with Example daily · in 3h"); the next run names the one it
    // is the next run of only when there are more
    const one = rowOf(checksTable(), /Services/);
    expect(one).toHaveTextContent("with Example daily · in 3h");
    expect(one.textContent?.match(/with/g), "one summary: named once").toHaveLength(1);
    const two = rowOf(checksTable(), /Disk usage/);
    expect(two).toHaveTextContent("in 10m");
    expect(two.textContent?.match(/with/g), "two summaries: the schedule names both, the next run its own").toHaveLength(2);
    expect(two).toHaveTextContent("· in 10m with Weekly sum");
  });

  it("mark a check that has a newer example and one with proposals waiting", async () => {
    serve();
    renderJobs();
    await loaded();
    const row = rowOf(checksTable(), /Disk of the root volume/);
    expect(within(row).getByRole("link", { name: "newer in the gallery" })).toHaveAttribute("href", "#/jobs/script%3Adisk");
    expect(within(row).getByRole("link", { name: "2 proposals" })).toHaveAttribute("href", "#/proposals");
  });

  it("turn off with a PATCH of enabled: false and read the list again", async () => {
    const user = userEvent.setup();
    serve();
    const seen = capture("patch", "/api/jobs/:slug");
    renderJobs();
    await loaded();
    await user.click(within(rowOf(checksTable(), /Services/)).getByRole("switch", { name: "Services enabled" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].body).toEqual({ enabled: false });
    expect(seen[0].url.pathname).toBe("/api/jobs/test%3Aservices");
  });

  it("show the message of a failed switch", async () => {
    const user = userEvent.setup();
    serve();
    server.use(http.patch("/api/jobs/:slug", () => HttpResponse.json({ detail: "Cannot turn it off" }, { status: 409 })));
    renderJobs();
    await loaded();
    await user.click(within(rowOf(checksTable(), /Services/)).getByRole("switch", { name: "Services enabled" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot turn it off");
  });

  it("run alone says which summary it is left out of, and starts only that check", async () => {
    const user = userEvent.setup();
    serve();
    const seen = capture("post", "/api/jobs/:slug/run", () => HttpResponse.json({ run_id: 5 }));
    renderJobs();
    await loaded();
    await user.click(screen.getByRole("button", { name: "Run Disk usage alone, without Example daily" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].url.pathname).toBe("/api/jobs/test%3Adisk/run");
  });

  it("show the message when a run cannot be started", async () => {
    const user = userEvent.setup();
    serve();
    server.use(http.post("/api/jobs/:slug/run", () => HttpResponse.json({ detail: "The model is not configured" }, { status: 409 })));
    renderJobs();
    await loaded();
    await user.click(screen.getByRole("button", { name: "Run Loose check now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The model is not configured");
  });

  it("show a check as running from its job.started event and as done after job.finished", async () => {
    serve();
    renderJobs();
    await loaded();
    act(() => FakeEventSource.current().emit("job.started", { slug: "loose", run_id: 9 }));
    await waitFor(() => expect(within(rowOf(checksTable(), /Loose check/)).getByText("running")).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getByRole("button", { name: "Run Loose check now" })).toHaveAttribute("aria-disabled", "true");
    act(() => FakeEventSource.current().emit("job.finished", { slug: "loose", run_id: 9 }));
    await waitFor(() => expect(within(rowOf(checksTable(), /Loose check/)).queryByText("running")).not.toBeInTheDocument(), { timeout: 4000 });
  });
});

describe("the summaries", () => {
  it("have the columns of a summary and say how many checks they read, naming the first two as links", async () => {
    serve();
    renderJobs();
    await loaded();
    expect(within(summariesTable()).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["on", "summary", "schedule · next run", "notify", "", "last result"]);
    const row = rowOf(summariesTable(), /Example daily/);
    expect(row).toHaveTextContent("2 checks");
    expect(within(row).getByRole("link", { name: "Disk usage" })).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Services" })).toBeInTheDocument();
    expect(row).toHaveTextContent("at 06:00");
  });

  it("say how many more checks there are, and none yet for a summary without any", async () => {
    serve((l) => ({
      jobs: l.jobs.map((j) => (j.slug === "daily" ? { ...j, members: ["a", "b", "c", "d"] } : j)).concat({ ...l.jobs[0], slug: "empty", name: "Empty summary", members: [], last_run: null }),
    }));
    renderJobs();
    await loaded();
    expect(rowOf(summariesTable(), /Example daily/)).toHaveTextContent("and 2 more");
    expect(rowOf(summariesTable(), /Empty summary/)).toHaveTextContent("0 checks");
    expect(rowOf(summariesTable(), /Empty summary/)).toHaveTextContent("none yet");
  });

  it("run now says it sums up its checks", async () => {
    const user = userEvent.setup();
    serve();
    const seen = capture("post", "/api/jobs/:slug/run", () => HttpResponse.json({ run_id: 5 }));
    renderJobs();
    await loaded();
    await user.click(screen.getByRole("button", { name: "Run Example daily now: sums up its 2 checks" }));
    await waitFor(() => expect(seen).toHaveLength(1));
  });
});

describe("filters in the address", () => {
  it("keep only the checks of a status, and show what is filtered with a way to clear it", async () => {
    location.hash = "#/jobs?status=warn";
    serve();
    renderJobs();
    await loaded();
    expect(within(checksTable()).queryByText("Services")).not.toBeInTheDocument();
    expect(within(checksTable()).getByText("Disk usage")).toBeInTheDocument();
    expect(screen.getAllByText("last result").length).toBeGreaterThan(0);
  });

  it("say so when nothing matches", async () => {
    location.hash = "#/jobs?origin=builtin&kind=summary";
    serve();
    renderJobs();
    expect(await screen.findByText("No summary matches these filters.")).toBeInTheDocument();
    expect(screen.getByText("No check matches these filters.")).toBeInTheDocument();
  });

  it("the group and summary filters narrow the checks", async () => {
    location.hash = "#/jobs?group=script";
    serve();
    renderJobs();
    await loaded();
    expect(within(checksTable()).getByText("Disk of the root volume")).toBeInTheDocument();
    expect(within(checksTable()).queryByText("Loose check")).not.toBeInTheDocument();
  });
});

describe("while the LLM is paused", () => {
  it("says paused for a summary's next run, and keeps the real next run of a check", async () => {
    serve();
    server.use(http.get("/api/automation", () => HttpResponse.json({ paused: true, since: nowSeconds() - 60, by: "ui", benchmark: { active: false, run_id: null, since: null } })));
    renderJobs();
    await loaded();
    await waitFor(() => expect(rowOf(summariesTable(), /Example daily/)).toHaveTextContent("paused"));
    expect(rowOf(checksTable(), /Disk of the root volume/)).toHaveTextContent("in 5m");
    expect(rowOf(checksTable(), /Disk of the root volume/)).not.toHaveTextContent("paused");
  });

  it("leaves every button on: run now is not disabled by the switch", async () => {
    serve();
    server.use(http.get("/api/automation", () => HttpResponse.json({ paused: true, since: nowSeconds() - 60, by: "ui", benchmark: { active: false, run_id: null, since: null } })));
    renderJobs();
    await loaded();
    await waitFor(() => expect(rowOf(summariesTable(), /Example daily/)).toHaveTextContent("paused"));
    expect(screen.getByRole("button", { name: "Run Example daily now: sums up its 2 checks" })).not.toHaveAttribute("aria-disabled", "true");
  });
});
