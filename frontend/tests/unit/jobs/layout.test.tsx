// The layout of the Jobs pages: which template parts wrap what (Records: `Cols records`; a summary's detail and its form:
// `Cols`, the detail first; its form as a check's, the prompt in the lead column, the jobs and settings in the assist), and the role class of a table column's `th`.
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
// a Panel with a title: a section named by its heading
const panel = (name: string) => screen.getByRole("heading", { name }).closest("section") as HTMLElement;
const th = (table: HTMLElement, name: string) => within(table).getByRole("columnheader", { name });

describe("the list of jobs is the Records template", () => {
  it("holds both tables in a `Cols` from L that fills main, with no Panes", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    const { container } = renderJobs();
    const [checks, summaries] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    const cols = colsOf(checks);
    expect(cols.className).toBe("fd-cols fd-cols-l");
    expect(cols).toContainElement(summaries);
    expect(container.querySelector(".fd-panes")).toBeNull();
  });

  it("gives both tables one order of columns with the same rooms: the name a source, the last result the text column", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    const [checks, summaries] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    expect(th(checks, "check")).toHaveClass("fd-th-source");
    expect(th(summaries, "summary")).toHaveClass("fd-th-source");
    const rooms = (table: HTMLElement) => within(table).getAllByRole("columnheader").map((h) => h.style.getPropertyValue("--fd-th-room"));
    // the rooms are the name's, the schedule's and whom it notifies: each its own, the last result takes the rest
    expect(rooms(checks)).toEqual(["5.5rem", "16rem", "12rem", "10rem", "4.5rem", ""]);
    expect(rooms(summaries)).toEqual(rooms(checks));
    // 56rem: the rooms fit the 63rem of a 1280px window's main, and the last result takes the rest (about 15rem there)
    expect(checks.style.getPropertyValue("--fd-rooms")).toBe("56rem");
    for (const table of [checks, summaries]) {
      expect(th(table, "last result").className).not.toMatch(/fd-th-(status|source|time|number)/);
      // the last result is the cell that takes the rest of the row, the row's last: run stands right before it, so on a
      // wide window the button is beside the result it makes, not at the row's far end
      const row = within(table).getAllByRole("row").find((r) => r.querySelector(".fd-fill"))!;
      const cells = row.querySelectorAll("td");
      expect(cells[cells.length - 1]).toHaveClass("fd-fill");
      expect(within(cells[cells.length - 2] as HTMLElement).getByRole("button", { name: /^Run / })).toBeInTheDocument();
    }
  });

  it("stacked, a job is a record headed by its switch, its name and its run button, its schedule on a line of its own under them", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    const [checks, summaries] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    for (const table of [checks, summaries]) {
      // the name heads the record (the second column), the run button (the fifth) at its end, the schedule a line under them
      expect(table).toHaveAttribute("data-name", "2");
      expect(table.style.getPropertyValue("--fd-o5")).toBe("2");
      expect([1, 2, 3, 4, 5, 6].map((n) => table.style.getPropertyValue(`--fd-w${n}`))).toEqual(["", "", "100%", "", "", ""]);
    }
  });

  it("writes a row's last result as one line, its state then its time, and the run's first line whole", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    const [checks] = await screen.findAllByRole("table", {}, { timeout: 3000 });
    const row = within(checks).getByRole("link", { name: "Disk usage" }).closest("tr")!;
    const result = row.querySelector("td.fd-fill") as HTMLElement;
    // one status line holds both links: the state opens the jobs in that state, the time opens the run
    const status = within(result).getByRole("link", { name: "warning" }).closest(".fd-status")!;
    expect(within(status as HTMLElement).getByRole("link", { name: /ago$/ })).toHaveAttribute("href", "#/jobs/test%3Adisk/runs/31");
    expect(within(result).getByRole("link", { name: "warning" })).toHaveAttribute("href", expect.stringContaining("status=warn"));
    expect(result.querySelectorAll(".fd-status")).toHaveLength(1);
    // the run's first line in the text colour, whole: never clamped, never cut
    const first = within(result).getByText(/^DISK WARNING - \/data on host-a at 91%/);
    expect(first).not.toHaveClass("fd-meta-clamp");
    expect(first.closest(".fd-meta-clamp, .fd-clamp, .fd-text-cut")).toBeNull();
  });

  it("says what each panel holds as a sentence in the text colour, not as meta", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList(nowSeconds()))));
    renderJobs();
    await screen.findAllByRole("table", {}, { timeout: 3000 });
    expect(screen.getByText("Grouped by the part of the slug before the colon.")).not.toHaveClass("fd-meta");
    expect(screen.getByText("Each reads its checks' runs, then sums them up.")).not.toHaveClass("fd-meta");
  });
});

describe("the gallery is a Records page", () => {
  it("stands its table and the chosen example in a `Cols` from L, in a bare pane, with no Overview", async () => {
    location.hash = "#/jobs?view=gallery&example=disk";
    const { container } = renderJobs();
    await screen.findByRole("region", { name: "Example Disk space" });
    const cols = container.querySelector(".fd-cols") as HTMLElement;
    expect(cols.className).toBe("fd-cols fd-cols-l");
    expect(cols).toContainElement(screen.getByRole("region", { name: "Examples" }));
    expect(container.querySelector(".fd-overview")).toBeNull();
  });
});

describe("a check's numbers", () => {
  it("stand as the hardware charts do: an Overview of charts, each in a Pad at the panel's inset, not a list of cards", async () => {
    renderJobs("script:disk");
    const chart = await screen.findByRole("img", { name: /^used \(%\)/ }, { timeout: 3000 });
    const pad = chart.parentElement as HTMLElement;
    expect(pad).toHaveClass("fd-panel-pad");
    expect(pad.parentElement).toHaveClass("fd-overview", "fd-overview-fill");
    const panel = screen.getByRole("heading", { name: "Numbers" }).closest("section") as HTMLElement;
    expect(panel).toContainElement(pad);
    expect(panel).not.toHaveClass("fd-panel-cards");
    expect(panel.querySelector(".fd-cards")).toBeNull();
  });
});

describe("a run of a check is a Records page", () => {
  it("puts the result in a `Cols` that fills main, with no assist column while the script did not fail", async () => {
    renderJobs("script:disk", "runs", "51");
    const result = await screen.findByRole("region", { name: "Run" });
    expect(colsOf(result).className).toBe("fd-cols fd-cols-l");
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
    await screen.findByRole("heading", { level: 1, name: /^Edit Example daily$|New summary/ });
  };

  it("is a check's page: the prompt in the lead column, the jobs it sums up and its settings in the assist column", async () => {
    await openForm("daily", "edit");
    const lead = panel("Prompt");
    const form = lead.closest("form") as HTMLFormElement;
    expect(form).toHaveClass("fd-col");
    expect(form.parentElement).toHaveClass("fd-cols", "fd-cols-m");
    // the name and slug in the field grid over the prompt, which takes the height its column leaves
    expect(lead.querySelector(".fd-form-cols #job-name")).not.toBeNull();
    expect(lead.querySelector("#job-prompt")).toHaveClass("fd-textarea", "fd-textarea-fill");
    const jobs = screen.getByRole("region", { name: "Jobs in this summary" });
    const settings = panel("Settings");
    const assist = jobs.parentElement as HTMLElement;
    expect(assist).toHaveClass("fd-col", "fd-col-assist");
    expect(assist).toContainElement(settings);
    expect(assist.parentElement).toBe(form.parentElement);
    expect(form.compareDocumentPosition(assist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(jobs.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const groups = settings.querySelector(".fd-form-groups") as HTMLElement;
    for (const name of ["Schedule", "Result"]) expect(within(groups).getByRole("region", { name })).toBeInTheDocument();
    // the settings stand outside the form and name it, so required and Enter work on them ("daily" is a cron job)
    expect(form).not.toContainElement(settings);
    const owned = [...settings.querySelectorAll("input"), settings.querySelector("#job-notify") as HTMLSelectElement];
    expect(owned.map((c) => c.getAttribute("aria-label") ?? c.id)).toEqual(["Cron expression", "job-notify"]);
    for (const control of owned) expect(control.form, `${control.getAttribute("aria-label") ?? control.id} is part of the form`).toBe(form);
  });

  it("names the summary in its way back and says in its title that it is the summary's form (the name once, not twice)", async () => {
    await openForm("daily", "edit");
    const head = screen.getByRole("heading", { level: 1 }).closest("header") as HTMLElement;
    // shown: "Edit" (the name is the way back's); read out: "Edit Example daily" (kit PageHeader subject, visually hidden)
    const h1 = within(head).getByRole("heading", { level: 1, name: "Edit Example daily" });
    expect(h1.childNodes[0].textContent).toBe("Edit");
    expect(h1.querySelector(".fd-sr")).toHaveTextContent("Example daily");
    expect(within(head).getByRole("link", { name: "← Example daily" })).toHaveAttribute("href", "#/jobs/daily");
  });

  it("checks the schedule's required inputs on save though they stand outside the form", async () => {
    const user = userEvent.setup();
    await openForm("daily", "edit");
    const settings = panel("Settings");
    const form = panel("Prompt").closest("form") as HTMLFormElement;
    const cron = within(settings).getByRole("textbox", { name: "Cron expression" });
    expect(form.checkValidity()).toBe(true);
    await user.clear(cron);
    expect(form.checkValidity(), "an empty cron expression keeps the form from saving").toBe(false);
    await user.click(within(settings).getByRole("radio", { name: "interval" }));
    const interval = within(settings).getByRole("spinbutton", { name: "Interval" });
    expect(interval).toHaveAttribute("form", form.id);
    await user.clear(interval);
    expect(form.checkValidity(), "an empty interval keeps the form from saving").toBe(false);
    // (Enter in them saves in a browser: jobs-summary-layout.fixed.spec.ts; user-event looks for a submit button only inside
    // the form, and the save button stands in the page head)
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
    expect(within(group).getByText("No schedule: it runs only when started by hand or by the LLM.")).not.toHaveClass("fd-meta");
  });

  it("explains the domains and the order of the jobs as sentences in the text colour", async () => {
    await openForm("daily", "edit");
    expect(screen.getByText("They run in this order, then the summary sums them up.")).not.toHaveClass("fd-meta");
    expect(screen.getByText(/^Drag a row by its number/)).not.toHaveClass("fd-meta");
    expect(screen.getByText("This job uses only the shell.", { exact: false })).not.toHaveClass("fd-meta");
  });
});
