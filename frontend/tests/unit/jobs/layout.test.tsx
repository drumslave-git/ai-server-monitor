// The layout of the Jobs pages: which template parts wrap what (Records: `Cols records`; a summary's detail and its form:
// `Cols`, the detail first, the schedule as an assist column), and the role class of a table column's `th`.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { AutomationProvider } from "../../../src/automation";
import { JobsPage } from "../../../src/pages/Jobs";
import { nowSeconds } from "../../mocks/fixtures/dashboard";
import { detailedRun, jobsList, summaryRun } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "../shell/fake-event-source";
import { renderJobs } from "./support";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
});

const colsOf = (el: Element) => el.closest(".fd-cols") as HTMLElement;
const th = (table: HTMLElement, name: string) => within(table).getByRole("columnheader", { name });

describe("the list of jobs is the Records template", () => {
  it("holds both tables in a `Cols records` from L, with no Panes", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    const { container } = renderJobs();
    const [checks, summaries] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    const cols = colsOf(checks);
    expect(cols).toHaveClass("fd-cols-l", "fd-cols-records");
    expect(cols).toContainElement(summaries);
    expect(container.querySelector(".fd-panes")).toBeNull();
  });

  it("gives the name the source role and the next run the time role, in both tables", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    const [checks, summaries] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    expect(th(checks, "check")).toHaveClass("fd-th-source");
    expect(th(summaries, "summary")).toHaveClass("fd-th-source");
    for (const table of [checks, summaries]) expect(th(table, "next run")).toHaveClass("fd-th-time");
  });

  it("lets a check's last result (its status and the run's first line) take the rest of the row; a summary's is a status", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    const [checks, summaries] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    expect(th(checks, "last result").className).not.toMatch(/fd-th-(status|source|time|number)/);
    expect(th(summaries, "last result")).toHaveClass("fd-th-status");
  });

  it("says what each panel holds as a dim sentence, not as meta", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    await screen.findAllByRole("table", {}, { timeout: 3000 });
    expect(screen.getByText("Grouped by the part of the slug before the colon.")).toHaveClass("fd-dim");
    expect(screen.getByText("Each reads its checks' runs, then sums them up.")).toHaveClass("fd-dim");
  });
});

describe("the gallery is an Overview of its examples", () => {
  it("stands its cards in an Overview (as many columns as fit), in a pane of its own, with no Cols", async () => {
    location.hash = "#/jobs?view=gallery";
    const { container } = renderJobs();
    await screen.findByText("Disk space");
    const overview = screen.getByRole("group", { name: "Examples" });
    expect(overview).toHaveClass("fd-overview");
    expect(overview).toContainElement(screen.getByRole("heading", { name: "Disk space" }));
    expect(overview.closest(".fd-pane")).toHaveAttribute("aria-label", "Examples");
    expect(container.querySelector(".fd-cols")).toBeNull();
  });

  it("writes a note for the LLM and the needed secrets as dim paragraphs", async () => {
    location.hash = "#/jobs?view=gallery";
    renderJobs();
    await screen.findByText("Disk space");
    expect(screen.getByText("Note for the LLM: Look at the trend.")).toHaveClass("fd-dim");
    expect(screen.getByText(/^Needs TOKEN/)).toHaveClass("fd-dim");
  });
});

describe("a run of a check is a Records page", () => {
  it("puts the result in a `Cols records` with no assist column while the script did not fail", async () => {
    renderJobs("script:disk", "runs", "51");
    const result = await screen.findByRole("region", { name: "Run" });
    expect(colsOf(result)).toHaveClass("fd-cols-l", "fd-cols-records");
    expect(screen.queryByRole("region", { name: "Fix with AI" })).not.toBeInTheDocument();
  });

  it("puts Fix with AI beside the result, as the assist column, when the script failed", async () => {
    renderJobs("script:disk", "runs", "53");
    const assist = await screen.findByRole("region", { name: "Fix with AI" });
    expect(assist).toHaveClass("fd-col-assist");
    const result = screen.getByRole("region", { name: "Run" });
    expect(colsOf(assist)).toBe(colsOf(result));
    // the result comes first in the document: it is the lead
    expect(result.compareDocumentPosition(assist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("a summary's page", () => {
  const serveDaily = () =>
    server.use(
      http.get("/api/jobs/:slug/runs", () => HttpResponse.json({ items: [summaryRun(), detailedRun({ id: 40, job_slug: "daily", status: "ok", summary: "All fine" })] })),
      http.get("/api/jobs/runs/:id", ({ params }) => HttpResponse.json(Number(params.id) === 41 ? summaryRun() : detailedRun({ id: 40, job_slug: "daily", status: "ok", summary: "All fine" }))),
    );

  it("puts the open run first and the runs list after it, as the assist column", async () => {
    serveDaily();
    renderJobs("daily");
    const run = await screen.findByRole("region", { name: "Run" });
    const runs = screen.getByRole("region", { name: "Runs" });
    expect(colsOf(run)).toHaveClass("fd-cols-l");
    expect(colsOf(runs)).toBe(colsOf(run));
    expect(runs).toHaveClass("fd-col-assist");
    expect(run.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("a summary's form", () => {
  const openForm = async (...params: string[]) => {
    render(
      <AutomationProvider>
        <JobsPage params={params} />
      </AutomationProvider>,
    );
    await screen.findByRole("heading", { level: 1, name: /Edit Example daily|New summary/ });
  };

  it("is groups of fields (FormGroups) in the lead column, with the jobs it sums up as the assist column", async () => {
    await openForm("daily", "edit");
    const lead = screen.getByRole("region", { name: "Summary form" });
    const groups = lead.querySelector(".fd-form-groups") as HTMLElement;
    expect(groups).not.toBeNull();
    for (const name of ["Basics", "Schedule", "Result"]) expect(within(groups).getByRole("region", { name })).toBeInTheDocument();
    // the schedule's inputs are inside the form, so required and Enter work on them
    const form = lead.querySelector("form") as HTMLFormElement;
    expect(form).toContainElement(within(groups).getByRole("group", { name: "schedule" }));
    const assist = screen.getByRole("region", { name: "Jobs in this summary" });
    expect(assist).toHaveClass("fd-pane", "fd-col-assist");
    expect(colsOf(assist)).toHaveClass("fd-cols-m");
    expect(colsOf(assist)).toBe(colsOf(lead));
    expect(lead.compareDocumentPosition(assist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the cron help only while the schedule is a cron expression", async () => {
    const user = userEvent.setup();
    await openForm("daily", "edit");
    const group = screen.getByRole("region", { name: "Schedule" });
    const help = /Cron times use the time zone/;
    // "daily" is a cron job
    await waitFor(() => expect(within(group).getByRole("radio", { name: "cron" })).toBeChecked());
    expect(within(group).getByText(help)).toBeInTheDocument();
    await user.click(within(group).getByRole("radio", { name: "interval" }));
    expect(within(group).queryByText(help)).not.toBeInTheDocument();
    await user.click(within(group).getByRole("radio", { name: "none" }));
    expect(within(group).queryByText(help)).not.toBeInTheDocument();
    expect(within(group).getByText("No schedule: it runs only when started by hand or by the LLM.")).toHaveClass("fd-dim");
  });

  it("explains the domains and the order of the jobs as dim sentences", async () => {
    await openForm("daily", "edit");
    expect(screen.getByText("They run in this order, then the summary sums them up.")).toHaveClass("fd-dim");
    expect(screen.getByText(/^Drag a row by its number/)).toHaveClass("fd-dim");
    expect(screen.getByText("This job uses only the shell.", { exact: false })).toHaveClass("fd-dim");
  });
});
