// The Benchmarks page: the list of runs, the form of a new run (judge, models in the order picked, the start), a run's
// verdicts, scores and speed, stop and delete, one model's scenarios, the phone's one pane, and the live reload.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { domToPng } from "modern-screenshot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BenchmarksPage, reasonText } from "../../../src/pages/Benchmarks";
import {
  makeAttemptsDetail,
  makeAttemptsRunWithSpread,
  makeBackends,
  makeComparison,
  makeDecisionDetail,
  makeDecisionOnlyRun,
  makeDetail,
  makeHardwareDetail,
  makeHardwareRun,
  makeHardwareSeries,
  makeFacts,
  makeFailedRun,
  makeLevel,
  makeLevelsDetail,
  makeLevelsRun,
  makeMixedRun,
  makeModel,
  makeNotRatedRun,
  makeRun,
  makeRunningRun,
  makeScenariosComparison,
  makeScenariosDetail,
  makeSetup,
  toResult,
  type Run,
  type Setup,
} from "../../mocks/fixtures/benchmarks";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();

// the picture of a chart is taken in a real browser (the end-to-end test); here it is a stand-in
vi.mock("modern-screenshot", () => ({ domToPng: vi.fn() }));

const COMPARE = "compare";

let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
  location.hash = "#/benchmarks";
});
afterEach(() => {
  dialogs.remove();
  vi.unstubAllGlobals();
  installFakeEventSource();
});

type Seen = { method: string; path: string; body: unknown };

/** A paragraph whose text reads `text`, its numbers in pieces of their own (a verdict's reason). */
const sentence = (text: string) => (_: string, element: Element | null) => element?.tagName === "P" && (element.textContent ?? "").replace(/\s/g, " ") === text;

/** The page's calls, answered from `state`; the writes are recorded. */
function mockApi(over: { setup?: Setup; runs?: Run[]; backends?: ReturnType<typeof makeBackends>; startError?: string } = {}) {
  const state = {
    setup: over.setup ?? makeSetup(),
    runs: over.runs ?? [makeRunningRun(), makeRun(), makeFailedRun()],
    backends: over.backends ?? makeBackends(),
    startError: over.startError ?? null,
    seen: [] as Seen[],
    loads: 0,
  };
  server.use(
    http.get("/api/benchmarks/setup", () => HttpResponse.json(state.setup)),
    http.get("/api/benchmarks/backends", () => HttpResponse.json(state.backends)),
    http.get("/api/benchmarks/runs", () => {
      state.loads += 1;
      return HttpResponse.json({ items: state.runs });
    }),
    http.post("/api/benchmarks/runs", async ({ request }) => {
      state.seen.push({ method: "POST", path: new URL(request.url).pathname, body: await request.json() });
      if (state.startError) return HttpResponse.json({ detail: state.startError }, { status: 409 });
      return HttpResponse.json(makeRunningRun(), { status: 202 });
    }),
    http.post("/api/benchmarks/runs/:id/stop", ({ request }) => {
      state.seen.push({ method: "POST", path: new URL(request.url).pathname, body: undefined });
      return HttpResponse.json(makeRun({ status: "stopped" }));
    }),
    http.delete("/api/benchmarks/runs/:id", ({ request }) => {
      state.seen.push({ method: "DELETE", path: new URL(request.url).pathname, body: undefined });
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return state;
}

async function renderPage(params: string[] = []) {
  const view = render(<BenchmarksPage params={params} />);
  await screen.findByRole("heading", { name: "Benchmarks" });
  await waitFor(() => expect(screen.queryByText("Loading…")).not.toBeInTheDocument());
  return view;
}

const list = () => within(screen.getByRole("region", { name: "Runs" }));
/** The results of the open run: its models side by side, one table to each kind of result. */
const runPane = () => within(screen.getByRole("region", { name: "Run" }));
/** The panel with this title in the results of the run. */
const panelOf = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
/** The cells of the row of a table that begins with this name: its name and then what each model shows. */
const rowCells = (table: HTMLElement | ReturnType<typeof within>, name: string) => {
  const root = "getAllByRole" in table ? table : within(table);
  return within(root.getByRole("cell", { name }).closest("tr")!).getAllByRole("cell");
};
/** The innermost element whose whole text is `text` (a line of Parts is split into one span per part). */
const lineOf = (text: string | RegExp) => (_: string, el: Element | null) =>
  Boolean(el) && (typeof text === "string" ? el!.textContent === text : text.test(el!.textContent ?? "")) && ![...el!.children].some((c) => (typeof text === "string" ? c.textContent === text : text.test(c.textContent ?? "")));

describe("the list of runs", () => {
  it("has new run and compare results in the page head, then a table row per run with its state, age and the names of its models", async () => {
    mockApi();
    await renderPage();
    const head = within(screen.getByRole("heading", { name: "Benchmarks" }).closest("header")!);
    expect(head.getByRole("link", { name: "new run" })).toHaveAttribute("href", "#/benchmarks/new");
    expect(head.getByRole("link", { name: "compare results" })).toHaveAttribute("href", "#/benchmarks/compare");
    const rows = list().getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getByRole("link").getAttribute("href"))).toEqual(["#/benchmarks/2", "#/benchmarks/1", "#/benchmarks/3"]);
    expect(within(rows[0]).getByRole("link", { name: "Run #2" })).toBeInTheDocument();
    expect(within(rows[0]).getByText("running")).toBeInTheDocument();
    expect(within(rows[0]).getAllByRole("cell")[3]).toHaveTextContent("test-large, test-small, test-tiny");
    expect(within(rows[2]).getByText("error")).toBeInTheDocument();
  });

  it("is the Records layout: the table of runs alone in a Cols, the whole width, a role on each column, the model names the row's one text column", async () => {
    mockApi();
    await renderPage();
    const cols = document.querySelector(".fd-cols.fd-cols-l")!;
    expect(cols.className).toBe("fd-cols fd-cols-l");
    expect([...cols.children]).toEqual([screen.getByRole("region", { name: "Runs" })]);
    // no run open: the table is no assist, it takes the whole width
    expect(screen.getByRole("region", { name: "Runs" })).not.toHaveClass("fd-col-assist");
    // the count in the head says what it counts
    expect(screen.getByRole("region", { name: "Runs" }).querySelector(".fd-meta")).toHaveTextContent(/^\d+ runs?$/);
    const heads = list().getAllByRole("columnheader");
    expect(heads.map((h) => h.textContent)).toEqual(["run", "status", "started", "models"]);
    expect(heads[1]).toHaveClass("fd-th-status");
    expect(heads[2]).toHaveClass("fd-th-time");
    // the names are the one text column: it takes the rest of the row, the others stay at the width of what they hold
    const cells = list().getAllByRole("row")[1].querySelectorAll("td");
    expect(cells[3]).toHaveClass("fd-fill");
    for (const i of [0, 1, 2]) expect(cells[i]).toHaveClass("fd-nowrap");
    expect(list().getByRole("link", { name: "Run #2" }).closest(".fd-entity-link")).not.toBeNull();
  });

  it("marks the open run in the table; the run's results take the room and the runs stand beside them as the assist column", async () => {
    mockApi();
    await renderPage(["1"]);
    const cols = document.querySelector(".fd-cols.fd-cols-l")!;
    expect(cols.children).toHaveLength(2);
    // the results come first (the reading order where the columns stand under each other), the runs and the run's setup after them
    expect(cols.children[0]).toBe(screen.getByRole("region", { name: "Run" }));
    expect(cols.children[1]).toBe(screen.getByRole("region", { name: "Runs" }));
    expect(cols.children[0]).not.toHaveClass("fd-col-assist");
    expect(cols.children[1]).toHaveClass("fd-col-assist");
    expect(list().getByRole("link", { name: "Run #1" }).closest("tr")).toHaveAttribute("aria-selected", "true");
    expect(list().getByRole("link", { name: "Run #2" }).closest("tr")).not.toHaveAttribute("aria-selected", "true");
    // beside the run the runs are the same table, the same four columns with the model names the fill column; it does not
    // stack where the assist column is narrow (it stays a table, its names wrapping)
    expect(list().getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["run", "status", "started", "models"]);
    expect(list().getByRole("table")).not.toHaveClass("fd-table-stack");
    expect(list().getAllByRole("row")[1].querySelectorAll("td")).toHaveLength(4);
    expect(list().getAllByRole("row")[1].querySelectorAll("td")[3]).toHaveClass("fd-fill");
    // the run's setup stands under the runs, in the same column
    expect(within(cols.children[1] as HTMLElement).getByRole("heading", { name: "Run #1" })).toBeInTheDocument();
  });

  it("stacks the rows of the runs on a narrow place while no run is open", async () => {
    mockApi();
    await renderPage();
    expect(list().getByRole("table")).toHaveClass("fd-table-stack");
  });

  it("says so when there is no run", async () => {
    mockApi({ runs: [] });
    await renderPage();
    expect(list().getByText("No runs yet.")).toBeInTheDocument();
    // the head has the same buttons on every page
    expect(screen.getByRole("link", { name: "compare results" })).toBeInTheDocument();
  });

  it("names the one model of a run of one", async () => {
    mockApi({ runs: [makeRun({ models: [makeModel()] })] });
    await renderPage();
    expect(list().getAllByRole("row")[1].querySelectorAll("td")[3]).toHaveTextContent(/^test-large$/);
  });

  it("shows the error while the first load fails", async () => {
    server.use(http.get("/api/benchmarks/runs", () => HttpResponse.json({ detail: "database is locked" }, { status: 500 })));
    render(<BenchmarksPage params={[]} />);
    expect(await screen.findByText(/database is locked/)).toBeInTheDocument();
  });

  it("reloads when the run changes", async () => {
    const state = mockApi();
    await renderPage();
    const before = state.loads;
    act(() => FakeEventSource.current().emit("benchmark.progress", { run_id: 2, model_id: 22, status: "done", phase: "" }));
    await waitFor(() => expect(state.loads).toBeGreaterThan(before));
  });
});

describe("a new run", () => {
  it("lists the models of every server, whether a run on it pauses the app, and who uses the server", async () => {
    mockApi();
    await renderPage(["new"]);
    // one table, a row per model: the checkbox is the model's name, then its server, what a run does to the app and who uses the server (a fact, not a text that
    // takes the rest of the row: as the text it kept 20rem and went onto a line of its own at 768)
    const small = (await screen.findByRole("checkbox", { name: "test-small" })).closest("tr")!;
    expect(small.querySelectorAll("td")).toHaveLength(4);
    expect(small.querySelectorAll("td")[1]).toHaveTextContent("gpu");
    expect(small.querySelectorAll("td")[3]).toHaveTextContent("Main model, Worker model");
    expect(small.querySelectorAll("td")[3]).not.toHaveClass("fd-fill");
    expect([...small.closest("table")!.querySelectorAll("th")].map((h) => h.textContent)).toEqual(["model", "server", "during a run", "used by"]);
    for (const name of ["test-small", "test-large", "test-judge"]) expect(screen.getByRole("checkbox", { name })).not.toBeChecked();
    expect(screen.getByRole("link", { name: "test-judge" })).toHaveAttribute("href", "#/settings/benchmark");
    expect(screen.getByRole("link", { name: "80 of 100" })).toHaveAttribute("href", "#/settings/benchmark");
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
    // once the models are listed no empty row stands between the group's title and the first backend (an even gap)
    for (const wide of document.querySelectorAll(".fd-form-wide")) expect(wide).not.toBeEmptyDOMElement();
  });

  it("names each model's server, linked to it in Settings, and starts a pick with the context size typed there", async () => {
    mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    const judge = (await screen.findByRole("checkbox", { name: "test-judge" })).closest("tr")!;
    expect(within(judge).getByRole("link", { name: "gpu" })).toHaveAttribute("href", "#/settings/servers/gpu");
    await user.click(screen.getByRole("checkbox", { name: "test-judge" }));
    expect(screen.getByLabelText("context size of test-judge")).toHaveValue(8192);
    // a model without a size in Settings starts empty, to be typed
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(screen.getByLabelText("context size of test-small")).toHaveValue(null);
  });

  it("says per server whether it pauses the app during a run, and whether the run picked pauses it", async () => {
    const backends = makeBackends();
    backends.items.push({ server: "cloud", base_url: "http://cloud.test/v1", used_by: ["Summaries"], models: ["test-cloud"], error: null, pause_during_benchmarks: false });
    mockApi({ backends });
    await renderPage(["new"]);
    const user = userEvent.setup();
    const gpu = (await screen.findByRole("checkbox", { name: "test-large" })).closest("tr")!;
    expect(within(gpu).getByRole("link", { name: "pauses the app" })).toHaveAttribute("href", "#/settings/servers/gpu");
    const cloud = screen.getByRole("checkbox", { name: "test-cloud" }).closest("tr")!;
    expect(within(cloud).getByRole("link", { name: "app goes on" })).toHaveAttribute("href", "#/settings/servers/cloud");
    await user.click(screen.getByRole("checkbox", { name: "test-cloud" }));
    expect(screen.getByText(/The app goes on while this run goes/)).toHaveTextContent("no hardware is recorded");
    await user.click(screen.getByRole("checkbox", { name: "test-large" }));
    expect(screen.getByText(/The app is paused while this run goes/)).toHaveTextContent("(gpu has “pause the app during benchmarks” on)");
    expect(screen.getByText(/The app is paused while this run goes/)).toHaveTextContent("hardware is recorded for each level");
  });

  it("shows the models in the order they were picked, and starts the run with that order", async () => {
    const state = mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(screen.getByText("1 · test-large")).toBeInTheDocument();
    expect(screen.getByText("2 · test-small")).toBeInTheDocument();
    expect(screen.getByText("2 models")).toBeInTheDocument();
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    await user.type(screen.getByLabelText("context size of test-small"), "8192");
    await user.click(screen.getByRole("button", { name: "start run" }));
    await waitFor(() => expect(location.hash).toBe("#/benchmarks/2"));
    expect(state.seen).toEqual([
      {
        method: "POST",
        path: "/api/benchmarks/runs",
        body: {
          models: [
            { server: "gpu", model: "test-large", role: "chat", context_size: 32768 },
            { server: "gpu", model: "test-small", role: "chat", context_size: 8192 },
          ],
          levels: ["auto", "none", "low", "medium", "high"],
          attempts: 3,
        },
      },
    ]);
  });

  it("plays a picked model as a chat model unless it is switched to a decision model, and sends the role", async () => {
    const state = mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    const large = screen.getByRole("radiogroup", { name: "how test-large is played" });
    expect(within(large).getByRole("radio", { name: "chat model" })).toBeChecked();
    expect(within(large).getByRole("radio", { name: "decision model" })).not.toBeChecked();
    await user.click(within(screen.getByRole("radiogroup", { name: "how test-small is played" })).getByRole("radio", { name: "decision model" }));
    expect(within(screen.getByRole("radiogroup", { name: "how test-small is played" })).getByRole("radio", { name: "decision model" })).toBeChecked();
    expect(within(large).getByRole("radio", { name: "chat model" })).toBeChecked();
    expect(screen.queryByLabelText("context size of test-small")).not.toBeInTheDocument(); // a decision model needs none
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    await user.click(screen.getByRole("button", { name: "start run" }));
    await waitFor(() => expect(state.seen).toHaveLength(1));
    expect(state.seen[0].body).toEqual({
      models: [
        { server: "gpu", model: "test-large", role: "chat", context_size: 32768 },
        { server: "gpu", model: "test-small", role: "decision" },
      ],
      levels: ["auto", "none", "low", "medium", "high"],
      attempts: 3,
    });
  });

  it("holds the start back until each chat model has a context size, and says Required next to the empty ones", async () => {
    mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(screen.getAllByText("Required")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    expect(screen.getAllByText("Required")).toHaveLength(1);
    // the label stays beside the typed number, and the refusal stands inside the field it is about
    expect(screen.getAllByText("context size (tokens)")).toHaveLength(2);
    expect(screen.getByLabelText("context size of test-small").closest("label")).toHaveTextContent("Required");
    expect(screen.getByLabelText("context size of test-large").closest("label")).not.toHaveTextContent("Required");
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
    await user.type(screen.getByLabelText("context size of test-small"), "8192");
    expect(screen.queryByText("Required")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "start run" })).toBeEnabled();
    await user.clear(screen.getByLabelText("context size of test-small"));
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
  });

  it("keeps the role of a model when another is picked or taken off", async () => {
    mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.click(within(screen.getByRole("radiogroup", { name: "how test-large is played" })).getByRole("radio", { name: "decision model" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(within(screen.getByRole("radiogroup", { name: "how test-large is played" })).getByRole("radio", { name: "decision model" })).toBeChecked();
  });

  it("lets a run of decision models alone start with no judge, and holds a chat model back", async () => {
    const state = mockApi({ setup: makeSetup({ judge_model: "", judge_ready: false }) });
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-small" }));
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
    await user.click(within(screen.getByRole("radiogroup", { name: "how test-small is played" })).getByRole("radio", { name: "decision model" }));
    expect(screen.getByRole("button", { name: "start run" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "start run" }));
    await waitFor(() => expect(state.seen).toHaveLength(1));
  });

  it("takes a model off the list again, by its chip or its checkbox", async () => {
    mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    await user.click(screen.getByRole("button", { name: "remove test-large" }));
    expect(screen.queryByText("1 · test-large")).not.toBeInTheDocument();
    expect(screen.getByText("1 · test-small")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(screen.queryByText("1 · test-small")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
  });

  it("shows why the start was refused and stays on the form", async () => {
    mockApi({ startError: "A chat answer or a job run is in progress: wait until it ends, then start the benchmark." });
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    await user.click(screen.getByRole("button", { name: "start run" }));
    expect(await screen.findByText(/A chat answer or a job run is in progress/)).toBeInTheDocument();
    expect(location.hash).toBe("#/benchmarks");
  });

  it("asks for a judge model first, with a link to the settings", async () => {
    mockApi({ setup: makeSetup({ judge_model: "", judge_ready: false }) });
    await renderPage(["new"]);
    const user = userEvent.setup();
    expect(screen.getByText("No judge model")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "open settings" })).toHaveAttribute("href", "#/settings/benchmark");
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
  });

  it("holds the start back while a run is in progress, and links to it", async () => {
    mockApi({ setup: makeSetup({ running_run_id: 2 }) });
    await renderPage(["new"]);
    const user = userEvent.setup();
    expect(screen.getByText("A run is in progress")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "open it" })).toHaveAttribute("href", "#/benchmarks/2");
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
  });

  it("says when a backend cannot be asked or has no models", async () => {
    mockApi({
      backends: {
        items: [
          { server: "down", base_url: "http://down.test/v1", used_by: ["Main model"], models: [], error: "connection refused", pause_during_benchmarks: true },
          { server: "empty", base_url: "http://empty.test/v1", used_by: ["Worker model"], models: [], error: null, pause_during_benchmarks: false },
        ],
      },
    });
    await renderPage(["new"]);
    expect(await screen.findByText("Could not list the models: connection refused")).toBeInTheDocument();
    expect(screen.getByText("No models.")).toBeInTheDocument();
  });

  it("shows the error while the backends cannot be listed at all", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/backends", () => HttpResponse.json({ detail: "no route" }, { status: 500 })));
    await renderPage(["new"]);
    expect(await screen.findByText(/no route/)).toBeInTheDocument();
  });

  it("explains how a model is rated: the roles and the categories", async () => {
    mockApi();
    await renderPage(["new"]);
    expect(screen.getByText(/A model fits a role when every category the role needs reaches the pass score/)).toBeInTheDocument();
    const row = screen.getByRole("cell", { name: "main" }).closest("tr")!;
    // the categories it needs are parts, a dot between two on one line
    expect(row.querySelectorAll("td")[1]).toHaveTextContent(/^Short dialogs · Long dialogs · Tool calls · Memory · Read\/write marks · Summary$/);
    expect([...row.querySelectorAll("td:nth-child(2) .fd-whole")].map((p) => p.textContent?.replace(" · ", ""))).toEqual([
      "Short dialogs",
      "Long dialogs",
      "Tool calls",
      "Memory",
      "Read/write marks",
      "Summary",
    ]);
    const judged = screen.getByRole("cell", { name: "Short dialogs" }).closest("tr")!;
    expect(within(judged).getByText("checks and the judge")).toBeInTheDocument();
    // the chat role that files change requests is named so, and its category is "Change requests" (not the decision model)
    const filing = screen.getByRole("cell", { name: "change filing" }).closest("tr")!;
    expect(within(filing).getByText("Change requests")).toBeInTheDocument();
    expect(within(filing).getByText("Prompt cards")).toBeInTheDocument();
    expect(screen.getAllByRole("cell", { name: "decision model" }).length).toBeGreaterThan(0);
  });

  it("leaves a retired category without cases out of the categories table", async () => {
    // the topic checks are retired: the backend lists the category with no scenarios
    expect(makeSetup().categories.find((c) => c.id === "topic")).toMatchObject({ label: "Topic checks", scenarios: 0 });
    mockApi();
    await renderPage(["new"]);
    expect(screen.getByRole("cell", { name: "Short dialogs" })).toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: "Topic checks" })).not.toBeInTheDocument();
  });
});

describe("a run", () => {
  it("shows the models of the run side by side: a column to each, a row to each fact, and the state of one in flight", async () => {
    mockApi();
    await renderPage(["2"]);
    expect(screen.getByRole("heading", { name: "Run #2" })).toBeInTheDocument();
    const models = panelOf("Models");
    // one table for the kind of result, every model (at each level) a column of it: never a panel to each model
    expect(models.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "test-large · auto", "test-small · auto", "test-tiny"]);
    expect(models.getByRole("link", { name: "test-large · auto" })).toHaveAttribute("href", "#/benchmarks/2/21?level=auto");
    expect(rowCells(models, "status").map((c) => c.textContent)).toEqual(["status", "done", "judging", "queued"]);
    expect(models.getByText("test-small · model 2/3: judge rates the dialogs")).toBeInTheDocument();
    const verdict = panelOf("Verdict");
    expect(verdict.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "test-large · auto", "test-small · auto", "test-tiny"]);
    expect(rowCells(verdict, "worker")[0]).toHaveTextContent("worker");
    expect(verdict.getAllByText("fits").length).toBeGreaterThan(0);
    expect(runPane().getAllByRole("table").length).toBeGreaterThanOrEqual(3);
  });

  it("says the run's status once: the Status in its setup, with no meta in the head beside the title", async () => {
    mockApi();
    await renderPage(["1"]);
    const head = (await screen.findByRole("heading", { name: "Run #1" })).closest(".fd-panel-head")!;
    expect(head.querySelector(".fd-meta")).toBeNull();
    // when it started is the meta of the first table, with the run it is the table of
    expect(screen.getByRole("heading", { name: "Models" }).closest(".fd-panel-head")!.querySelector(".fd-meta")!.textContent).toMatch(/^run #1, started .+ ago$/);
  });

  it("saves a finished run as JSON or PDF", async () => {
    mockApi();
    await renderPage(["1"]);
    expect(screen.getByRole("link", { name: "JSON" })).toHaveAttribute("href", "/api/benchmarks/runs/1/export?format=json");
    // the PDF is not a link: it takes the page's charts first (the tests of the PDF below)
    expect(screen.getByRole("button", { name: "PDF" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "PDF" })).not.toBeInTheDocument();
  });

  it("offers no save of a run while it goes: no JSON, no PDF, no \"save as\"", async () => {
    mockApi();
    await renderPage(["2"]);
    expect(screen.queryByRole("link", { name: "JSON" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "PDF" })).not.toBeInTheDocument();
    for (const name of ["JSON", "PDF"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByText("save as")).not.toBeInTheDocument();
  });

  it("puts what the run is doing now on a line over the models' table, naming the model, not in a column of it", async () => {
    mockApi();
    await renderPage(["2"]);
    const models = panelOf("Models");
    const line = models.getByText("test-small · model 2/3: judge rates the dialogs");
    expect(line.closest(".fd-labeled")?.querySelector("h3")).toHaveTextContent(/^doing now$/);
    // the line stands before the table, as wide as the panel
    const table = models.getByRole("table");
    expect(line.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(table).queryByText(/judge rates the dialogs/)).not.toBeInTheDocument();
    expect(models.queryByRole("cell", { name: "doing now" })).not.toBeInTheDocument();
    expect(rowCells(models, "status")[2]).toHaveTextContent("judging");
  });

  it("marks a model that does not fit, with the reason", async () => {
    mockApi();
    await renderPage(["1"]);
    expect(screen.getAllByText("does not fit").length).toBe(2);
    // the worker needs the tool calls, the main role the tool calls and the short dialogs: each names what it falls short in
    const reasons = ["below 80: Tool calls 50", "below 80: Tool calls 50 · Short dialogs 62.5"].map((text) => screen.getAllByText(sentence(text)));
    expect(reasons.map((found) => found.length)).toEqual([1, 1]);
    // the reason is a sentence of its own under the verdict, so it breaks in balance as every sentence does
    for (const [reason] of reasons) expect(reason.tagName).toBe("P");
  });

  it("keeps each number of a reason whole and on the line of the word before it, so a score never starts a line alone or breaks", async () => {
    mockApi();
    await renderPage(["1"]);
    const [reason] = screen.getAllByText(sentence("below 80: Tool calls 50 · Short dialogs 62.5"));
    expect(reason.textContent).toBe("below\u00a080: Tool calls\u00a050 · Short dialogs\u00a062.5");
    // the categories it lists are whole parts: a tight column breaks the reason between them, never inside one
    expect([...reason.querySelectorAll(".fd-parts > .fd-whole")].map((p) => p.textContent?.replace(/^ · /, ""))).toEqual([
      "below\u00a080: Tool calls\u00a050",
      "Short dialogs\u00a062.5",
    ]);
    // each number is a piece that never breaks: a cell that breaks its text anywhere breaks it before or after a number
    expect([...reason.querySelectorAll(".fd-nowrap")].map((n) => n.textContent)).toEqual(["80", "50", "62.5"]);
    const { container } = render(<p>{reasonText("every category reaches 80; weakest Change requests 100")}</p>);
    expect(container.textContent).toBe("every category reaches\u00a080; weakest Change requests\u00a0100");
    expect([...container.querySelectorAll(".fd-nowrap")].map((n) => n.textContent)).toEqual(["80", "100"]);
    const plain = render(<p>{reasonText("not rated: no scenarios ran for Tool calls")}</p>).container;
    expect(plain.textContent).toBe("not rated: no scenarios ran for Tool calls");
    expect(plain.querySelector(".fd-nowrap")).toBeNull();
    // a list of one has nothing to break between
    expect(plain.querySelector(".fd-parts")).toBeNull();
    const many = render(<p>{reasonText("not rated: no scenarios ran for Memory, Read/write marks")}</p>).container;
    expect([...many.querySelectorAll(".fd-parts > .fd-whole")]).toHaveLength(2);
  });

  it("shows 'not rated' for a role without a verdict", async () => {
    mockApi({ runs: [makeRun({ models: [makeModel({ verdict: { worker: { fits: null, reason: "not rated: no scenarios ran for Tool calls" } } })] })] });
    await renderPage(["1"]);
    expect(screen.getByText("not rated")).toBeInTheDocument();
    expect(screen.getByText("not rated: no scenarios ran for Tool calls")).toBeInTheDocument();
  });

  it("shows a role the backend did not rate (a category without scenarios) as 'not rated' with its words, beside the rated ones", async () => {
    mockApi({ runs: [makeNotRatedRun()] });
    await renderPage(["10"]);
    const verdict = panelOf("Verdict");
    expect(rowCells(verdict, "main")[1]).toHaveTextContent(/^not rated/);
    expect(rowCells(verdict, "main")[1]).toHaveTextContent("not rated: no scenarios ran for Memory");
    expect(rowCells(verdict, "worker")[1]).toHaveTextContent(/^fits/);
    expect(rowCells(verdict, "change filing")[1]).toHaveTextContent(/^fits/);
  });

  it("has a column of scores per model, rows per category, marked against the pass score", async () => {
    mockApi();
    await renderPage(["1"]);
    const row = screen.getByRole("cell", { name: "Tool calls" }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Tool calls", "91.7", "50"]);
    expect(screen.getByText("0–100, the pass score is 80")).toBeInTheDocument();
  });

  it("shows '—' for a category a model has no score in", async () => {
    mockApi({ runs: [makeRun({ models: [makeModel({ scores: { tools: 70 } }), makeModel({ id: 12, scores: { tools: 70, decision: 95 } })] })] });
    await renderPage(["1"]);
    const row = screen.getByRole("cell", { name: "Change requests" }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Change requests", "—", "95"]);
  });

  it("shows the speed of every model", async () => {
    mockApi();
    await renderPage(["1"]);
    // a cell's text, its words kept together (no-break spaces) and its numbers pieces of their own
    const cells = screen.getAllByRole("cell").map((c) => (c.textContent ?? "").replace(/\s/g, " "));
    expect(cells).toContain("42.5 tok/s");
    expect(cells).toContain("380 ms");
    expect(screen.getByText("5 min 12 s")).toBeInTheDocument();
    expect(cells).toContain("118.0 tok/s");
  });

  it("shows no score or speed table before a model has finished anything", async () => {
    mockApi({ runs: [makeRun({ models: [makeModel({ status: "queued", scores: null, speed: null, verdict: null })] })] });
    await renderPage(["1"]);
    expect(screen.queryByText("Scores")).not.toBeInTheDocument();
    expect(screen.queryByText("Speed")).not.toBeInTheDocument();
  });

  it("shows the error of a failed run and of its model", async () => {
    mockApi();
    await renderPage(["3"]);
    expect(screen.getAllByText("RuntimeError: backend went away").length).toBeGreaterThan(0);
    expect(screen.getByText("the judge gave no rating")).toBeInTheDocument();
  });

  it("says so for a run that does not exist", async () => {
    mockApi();
    await renderPage(["99"]);
    expect(screen.getByText("No such run.")).toBeInTheDocument();
  });

  it("stops a running run at once, no question", async () => {
    const state = mockApi();
    await renderPage(["2"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "stop run" }));
    await waitFor(() => expect(state.seen).toEqual([{ method: "POST", path: "/api/benchmarks/runs/2/stop", body: undefined }]));
  });

  it("shows the error when the stop is refused", async () => {
    mockApi();
    server.use(http.post("/api/benchmarks/runs/2/stop", () => HttpResponse.json({ detail: "No run is in progress" }, { status: 409 })));
    await renderPage(["2"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "stop run" }));
    expect(await screen.findByText(/No run is in progress/)).toBeInTheDocument();
  });

  it("asks before it deletes a finished run, then deletes it and goes back to the list", async () => {
    const state = mockApi();
    await renderPage(["1"]);
    const user = userEvent.setup();
    expect(screen.queryByRole("button", { name: "stop run" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "delete run" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete run #1?" });
    expect(dialog).toHaveTextContent("The scores, the speed and every scenario of its models are gone for good.");
    expect(state.seen).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "delete" }));
    await waitFor(() => expect(state.seen).toEqual([{ method: "DELETE", path: "/api/benchmarks/runs/1", body: undefined }]));
    expect(location.hash).toBe("#/benchmarks");
  });

  it("keeps the run when the question is closed", async () => {
    const state = mockApi();
    await renderPage(["1"]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "delete run" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete run #1?" });
    await user.click(within(dialog).getByRole("button", { name: /cancel|close/i }));
    expect(state.seen).toEqual([]);
  });

  it("shows why a delete was refused", async () => {
    mockApi();
    server.use(http.delete("/api/benchmarks/runs/1", () => HttpResponse.json({ detail: "The run is in progress" }, { status: 409 })));
    await renderPage(["1"]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "delete run" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Delete run #1?" })).getByRole("button", { name: "delete" }));
    expect(await screen.findByText(/The run is in progress/)).toBeInTheDocument();
  });
});

describe("a run with a decision model", () => {
  it("puts the decision model in a column beside the chat models, with its fit and its unusable replies", async () => {
    mockApi({ runs: [makeMixedRun()] });
    await renderPage(["4"]);
    expect(screen.getByText("1 chat, 1 decision")).toBeInTheDocument();
    const verdict = panelOf("Verdict");
    expect(verdict.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "test-large · auto", "test-tiny · auto"]);
    expect(verdict.getByRole("link", { name: "test-tiny · auto" })).toHaveAttribute("href", "#/benchmarks/4/42?level=auto");
    // the chat model has the three roles, the decision model the one: each under the column of its model
    const [, , tiny] = rowCells(verdict, "decision model");
    expect(tiny).toHaveTextContent("does not fit");
    expect(tiny).toHaveTextContent("below 80: Command labels 64.7");
    expect(rowCells(verdict, "decision model")[1]).toHaveTextContent("—");
    expect(rowCells(verdict, "worker")[2]).toHaveTextContent("—");
    expect(rowCells(panelOf("Levels"), "invalid replies").map((c) => c.textContent)).toEqual(["invalid replies", "—", "1"]);
  });

  it("scores the decision categories in the same table as the chat scores, a dash where a model played none", async () => {
    mockApi({ runs: [makeMixedRun()] });
    await renderPage(["4"]);
    const scores = panelOf("Scores");
    expect(rowCells(scores, "Tool calls").map((c) => c.textContent)).toEqual(["Tool calls", "91.7", "—"]);
    expect(rowCells(scores, "Chat domain pick").map((c) => c.textContent)).toEqual(["Chat domain pick", "—", "92.9"]);
    expect(screen.queryByText("Decision scores")).not.toBeInTheDocument();
    expect(screen.queryByText("Decision models")).not.toBeInTheDocument();
  });

  it("shows the decision model alone in the tables of a run of decision models alone, and a dash for the judge", async () => {
    mockApi({ runs: [makeDecisionOnlyRun()] });
    await renderPage(["5"]);
    const verdict = panelOf("Verdict");
    expect(verdict.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "test-tiny · auto"]);
    expect(within(verdict.getByRole("table")).queryByRole("cell", { name: "worker" })).not.toBeInTheDocument();
    expect(screen.getByText("judge").nextElementSibling).toHaveTextContent("—");
  });

  it("shows how the model is played, the unusable replies and its cases on the model's page", async () => {
    mockApi({ runs: [makeMixedRun()] });
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDecisionDetail())));
    await renderPage(["4", "42"]);
    await screen.findByRole("heading", { name: "test-tiny" });
    expect(screen.getByText("decision model")).toBeInTheDocument();
    expect(screen.getByText("1 reply could not be used and counted as wrong.")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByText("Editing a file in place"));
    expect(screen.getByText(/labelled write/)).toBeInTheDocument();
    expect(screen.getByText(/answered read-only/)).toBeInTheDocument();
  });

  it("says 'case' where a decision model has nothing finished", async () => {
    mockApi({ runs: [makeMixedRun()] });
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json({ ...makeDecisionDetail(), scenarios: [] })));
    await renderPage(["4", "42"]);
    expect(await screen.findByText("No case has finished for this model.")).toBeInTheDocument();
  });
});

describe("a model", () => {
  const open = async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDetail())));
    await renderPage(["1", "11"]);
    await screen.findByRole("heading", { name: "test-large" });
  };

  it("shows every scenario with its score, and opens it to the checks, the judge and the transcript", async () => {
    await open();
    const user = userEvent.setup();
    expect(screen.getByText("Looks at the disk usage")).toBeInTheDocument();
    await user.click(screen.getByText("Answers a short question"));
    expect(screen.getByText("mentions the server")).toBeInTheDocument();
    expect(screen.getByText(/does not invent a number/)).toBeInTheDocument();
    expect(screen.getByText(/said 99 %, the output had no such number/)).toBeInTheDocument();
    expect(screen.getByText(lineOf("40 of 100 · Correct tone, but one figure was made up."))).toBeInTheDocument();
    expect(screen.getByText(/Yes, disks are at 99 %\./)).toBeInTheDocument();
    expect(screen.getByText(lineOf("1 min 15 s · 210 tokens out · 0 chars of reasoning"))).toBeInTheDocument();
  });

  it("opens a scenario with a long title to its checks, a long failed check whole, and one played three times to each attempt", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeScenariosDetail())));
    await renderPage(["1", "11"]);
    await screen.findByRole("heading", { name: "test-large" });
    const user = userEvent.setup();
    const titles = [...document.querySelectorAll("details:not(.fd-fold-nested) > summary .fd-fold-title")].map((t) => t.textContent);
    expect(titles).toEqual([
      "Looks at the disk usage",
      "Answers a short question",
      "Finds which of the demo server's three disks is filling up fastest and explains what is writing to it",
      "Reads the uptime",
    ]);
    // the long title is the row's main text: it wraps, it is not cut
    const long = screen.getByText(/filling up fastest/);
    expect(long.closest("details")).toHaveClass("fd-fold-wrap");
    await user.click(long);
    expect(screen.getByText("names the right directory and its growth")).toBeInTheDocument();
    expect(screen.getByText(/it did not say which job writes there$/)).toBeInTheDocument();
    // played three times: the median with the lowest and highest, and a fold to each attempt
    const uptime = screen.getByText("Reads the uptime").closest("details")!;
    expect(uptime.querySelector("summary")).toHaveTextContent("80 (60–90)");
    expect(uptime.querySelector("summary")).toHaveTextContent("3 attempts");
    await user.click(screen.getByText("Reads the uptime"));
    expect([...uptime.querySelectorAll(".fd-fold-nested .fd-fold-title")].map((t) => t.textContent)).toEqual(["attempt 1", "attempt 2", "attempt 3"]);
    await user.click(within(uptime).getByText("attempt 2"));
    expect(within(uptime).getByText(/read \/proc\/loadavg instead/)).toBeInTheDocument();
  });

  it("words the judge's rating as a score is worded: one decimal where it has one", async () => {
    mockApi();
    const detail = makeDetail();
    const scenarios = detail.scenarios.map((s) => (s.judge ? { ...s, judge: { ...s.judge, score: 0.875 } } : s));
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json({ ...detail, scenarios })));
    await renderPage(["1", "11"]);
    await screen.findByRole("heading", { name: "test-large" });
    await userEvent.setup().click(screen.getByText("Answers a short question"));
    expect(screen.getByText(lineOf("87.5 of 100 · Correct tone, but one figure was made up."))).toBeInTheDocument();
  });

  it("shows the median of a scenario's attempts and marks it from one value, rounded as the server rounds it", async () => {
    mockApi();
    const detail = makeScenariosDetail();
    // two attempts each: the medians are 79.95 (80 at one decimal, a pass at 80), 72.35 (72.3 as the server rounds it) and
    // 72.25, an exact tie, which the server's round(median, 1) takes to the even 72.2 (compare and export show 72.2)
    const uptime = detail.scenarios.find((s) => s.title === "Reads the uptime")!;
    const attempt = (id: number, scenario_id: string, title: string, attempt: number, score: number) => ({ ...uptime, id, scenario_id, title, attempt, score });
    const scenarios = [
      ...detail.scenarios.filter((s) => s.title !== "Reads the uptime"),
      attempt(201, "tools-uptime", "Reads the uptime", 1, 79.9),
      attempt(202, "tools-uptime", "Reads the uptime", 2, 80),
      attempt(203, "tools-load", "Reads the load", 1, 72.3),
      attempt(204, "tools-load", "Reads the load", 2, 72.4),
      attempt(205, "tools-disk", "Reads the disk", 1, 72),
      attempt(206, "tools-disk", "Reads the disk", 2, 72.5),
    ];
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json({ ...detail, scenarios })));
    await renderPage(["1", "11"]);
    await screen.findByRole("heading", { name: "test-large" });
    const tag = (title: string) => screen.getByText(title).closest("details")!.querySelector("summary .fd-tag")!;
    expect(tag("Reads the uptime")).toHaveTextContent(/^80 \(79\.9–80\)$/);
    expect(tag("Reads the uptime")).toHaveClass("fd-tag-ok");
    expect(tag("Reads the load")).toHaveTextContent(/^72\.3 \(72\.3–72\.4\)$/);
    expect(tag("Reads the load")).toHaveClass("fd-tag-crit");
    expect(tag("Reads the disk")).toHaveTextContent(/^72\.2 \(72–72\.5\)$/);
    expect(tag("Reads the disk")).toHaveClass("fd-tag-crit");
  });

  it("says the model's status once, as a fact: the head's meta is only the link back to its run", async () => {
    await open();
    const head = screen.getByRole("heading", { name: "test-large" }).closest(".fd-panel-head")!;
    expect(head.querySelector(".fd-meta")!.textContent).toBe("run #1");
    expect(screen.getByText("status", { selector: "dt" })).toBeInTheDocument();
  });

  it("gives the facts of a played scenario as a KeyValue, as the run's facts are; only the transcript has a label over it", async () => {
    await open();
    const user = userEvent.setup();
    await user.click(screen.getByText("Answers a short question"));
    const fold = screen.getByText("mentions the server").closest("details")!;
    const keys = [...fold.querySelectorAll(".fd-kv dt")].map((dt) => dt.textContent);
    expect(keys).toEqual(["category", "scenario", "judge"]);
    expect(fold.querySelector(".fd-kv dd")).toHaveTextContent("Short dialogs");
    expect([...fold.querySelectorAll(".fd-labeled .fd-sub")].map((l) => l.textContent)).toEqual(["what happened"]);
  });

  it("shows the server, the status and the levels of the model", async () => {
    await open();
    expect(screen.getByRole("link", { name: "gpu" })).toHaveAttribute("href", "#/settings/servers/gpu");
    expect(screen.getByText("thinking levels")).toBeInTheDocument();
    const levels = panelOf("Levels");
    expect(levels.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "test-large · auto"]); // one model: one column to a level
    expect(rowCells(levels, "score")[1]).toHaveTextContent(/^91\.9$/); // the score of the level
    expect(rowCells(levels, "pass rate")[1]).toHaveTextContent("75 %");
  });

  it("says so when no scenario has finished, and shows the error of the model", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDetail({ scenarios: [], levels: [], status: "failed", error: "backend went away" }))));
    await renderPage(["1", "11"]);
    expect(await screen.findByText("No scenario has finished for this model.")).toBeInTheDocument();
    expect(screen.getByText("backend went away")).toBeInTheDocument();
  });

  it("shows the error of a scenario that did not run", async () => {
    mockApi();
    const detail = makeDetail();
    detail.scenarios[0].error = "the model returned nothing";
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(detail)));
    await renderPage(["1", "11"]);
    await userEvent.setup().click(await screen.findByText("Looks at the disk usage"));
    expect(screen.getByText("the model returned nothing")).toBeInTheDocument();
  });

  it("goes back to the run", async () => {
    await open();
    await userEvent.setup().click(screen.getByRole("button", { name: "back to the run" }));
    expect(location.hash).toBe("#/benchmarks/1");
  });

  it("shows the error while the model cannot be loaded", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json({ detail: "no such model" }, { status: 404 })));
    await renderPage(["1", "11"]);
    expect(await screen.findByText(/no such model/)).toBeInTheDocument();
  });
});

describe("on a phone", () => {
  const phone = () =>
    vi.stubGlobal(
      "matchMedia",
      (query: string) => ({ matches: true, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false, onchange: null }),
    );

  it("shows the list alone, then one pane at a time with the way back", async () => {
    phone();
    mockApi();
    const view = await renderPage();
    expect(list().getAllByRole("link")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "start run" })).not.toBeInTheDocument();
    view.unmount();

    await renderPage(["new"]);
    expect(screen.getByRole("button", { name: "start run" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Runs" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /all runs/ })).toHaveAttribute("href", "#/benchmarks");
  });

  it("goes from a model back to its run", async () => {
    phone();
    mockApi();
    await renderPage(["1", "11"]);
    expect(screen.getByRole("link", { name: /all runs/ })).toHaveAttribute("href", "#/benchmarks");
  });
});

describe("thinking levels", () => {
  it("offers every level, all ticked, and sends the ones left ticked in the page's order", async () => {
    const state = mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    const group = within(screen.getByRole("group", { name: "Thinking levels" }));
    for (const level of ["auto", "none", "low", "medium", "high"]) expect(group.getByRole("checkbox", { name: level })).toBeChecked();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    await user.click(group.getByRole("checkbox", { name: "none" }));
    await user.click(group.getByRole("checkbox", { name: "low" }));
    await user.click(group.getByRole("checkbox", { name: "none" })); // ticked again: back in its place, not at the end
    await user.click(screen.getByRole("button", { name: "start run" }));
    await waitFor(() => expect(state.seen).toHaveLength(1));
    expect(state.seen[0].body).toEqual({
      models: [{ server: "gpu", model: "test-large", role: "chat", context_size: 32768 }],
      levels: ["auto", "none", "medium", "high"],
      attempts: 3,
    });
  });

  it("cannot start with no level ticked", async () => {
    mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    expect(screen.getByRole("button", { name: "start run" })).toBeEnabled();
    const group = within(screen.getByRole("group", { name: "Thinking levels" }));
    for (const level of ["auto", "none", "low", "medium", "high"]) await user.click(group.getByRole("checkbox", { name: level }));
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
  });

  it("shows a row per model and level in the verdict, the scores, the levels and the speed", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    await renderPage(["6"]);
    expect(screen.getByText("none, medium, high")).toBeInTheDocument();
    const panel = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
    // test-large at three levels, test-small once: a column to each
    const names = ["", "test-large · none", "test-large · medium", "test-large · high", "test-small · none"];
    expect(panel("Verdict").getAllByRole("columnheader").map((h) => h.textContent)).toEqual(names);
    const worker = rowCells(panel("Verdict"), "worker");
    expect(worker[2]).toHaveTextContent("fits");
    expect(worker[3]).toHaveTextContent("does not fit");
    expect(panel("Scores").getAllByRole("columnheader").map((h) => h.textContent)).toEqual(names);
    const levels = (name: string) => rowCells(panel("Levels"), name);
    expect(levels("score")[3]).toHaveTextContent("60");
    expect(levels("pass rate")[3]).toHaveTextContent("25 %");
    expect(levels("tokens out")[3]).toHaveTextContent("41,000");
    expect(levels("reasoning")[3]).toHaveTextContent("120,500 chars");
    expect(panel("Speed").getAllByRole("columnheader").map((h) => h.textContent)).toEqual(names);
  });

  it("still says why an older run's model was played at fewer levels than ticked", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    await renderPage(["6"]);
    expect(screen.getAllByText("Does not think: played once, at none.").length).toBeGreaterThan(0);
  });

  it("shows a run from before levels were recorded as one level 'as configured'", async () => {
    const old = makeRun({ levels: null, models: [makeModel({ level: null })] });
    mockApi({ runs: [old] });
    await renderPage(["1"]);
    expect(screen.getByText("as configured (not recorded)")).toBeInTheDocument();
    expect(screen.queryByText(/· auto/)).not.toBeInTheDocument();
  });

  it("gives a model that has not started a row with a dash for its level", async () => {
    mockApi({ runs: [makeRun({ models: [makeModel({ status: "queued", scores: null, speed: null, verdict: null })] })] });
    await renderPage(["1"]);
    const models = panelOf("Models");
    expect(models.getAllByRole("columnheader")).toHaveLength(2); // the name and the one model
    expect(rowCells(models, "status")[1]).toHaveTextContent("queued");
    expect(screen.queryByRole("heading", { name: "Levels" })).not.toBeInTheDocument();
  });

  it("shows the scenarios of a model in one panel, each naming the level it was played at, with how each answer ended", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())));
    await renderPage(["6", "61"]);
    await screen.findByRole("heading", { name: "test-large" });
    // one panel, one region: no panel per level; the level is in each scenario's line
    expect(screen.queryByRole("heading", { name: /^Played at/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "Scenarios" })).toHaveLength(1);
    const all = within(screen.getByRole("region", { name: "scenarios" }));
    for (const level of ["none", "medium", "high"]) expect(all.getByText(level)).toBeInTheDocument();
    const user = userEvent.setup();
    const high = within(all.getByText("high").closest("details")!);
    await user.click(high.getByText("Looks at the disk usage"));
    expect(high.getByText("The answer was cut off by the output limit.")).toBeInTheDocument();
    expect(high.getByText(lineOf(/8,192 tokens out · 90,000 chars of reasoning/))).toBeInTheDocument();
  });

  it("names an empty answer, and shows the invalid replies of a level", async () => {
    const detail = makeLevelsDetail();
    detail.scenarios[0].answer_issue = "empty";
    detail.levels[0] = makeLevel({ ...detail.levels[0], invalid: 2 });
    mockApi({ runs: [makeLevelsRun()] });
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(detail)));
    await renderPage(["6", "61"]);
    await screen.findByRole("heading", { name: "test-large" });
    const none = within(within(screen.getByRole("region", { name: "scenarios" })).getByText("none").closest("details")!);
    await userEvent.setup().click(none.getByText("Looks at the disk usage"));
    expect(none.getByText("The model answered with nothing.")).toBeInTheDocument();
    expect(screen.getByText("none: 2 replies could not be used and counted as wrong.")).toBeInTheDocument();
  });
});

describe("attempts per scenario", () => {
  const field = () => screen.getByRole("spinbutton", { name: /^Attempts per scenario/ });

  it("starts with the default of the setup and sends what is typed", async () => {
    const state = mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    expect(field()).toHaveValue(3);
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.type(screen.getByLabelText("context size of test-large"), "32768");
    await user.clear(field());
    await user.type(field(), "5");
    await user.click(screen.getByRole("button", { name: "start run" }));
    await waitFor(() => expect(state.seen).toHaveLength(1));
    expect(state.seen[0].body).toMatchObject({ attempts: 5 });
  });

  it.each(["0", "11", ""])("cannot start with %j attempts, and says what is allowed", async (typed) => {
    mockApi();
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    await user.clear(field());
    if (typed) await user.type(field(), typed);
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
    expect(screen.getByText("A whole number from 1 to 10.")).toBeInTheDocument();
  });

  it("shows the median with the lowest and highest in the run's tables, and the number of attempts", async () => {
    mockApi({ runs: [makeAttemptsRunWithSpread()] });
    await renderPage(["7"]);
    expect(screen.getByText("attempts per scenario")).toBeInTheDocument();
    expect(rowCells(panelOf("Scores"), "Tool calls")[1]).toHaveTextContent("75 (55–95)");
    expect(rowCells(panelOf("Levels"), "score")[1]).toHaveTextContent("75 (55–95)");
    expect(rowCells(panelOf("Levels"), "median time")[1]).toHaveTextContent("12 s (9.1 s–20 s)");
    expect(rowCells(panelOf("Speed"), "tokens/s")[1]).toHaveTextContent("42.5 (38.0–47.1) tok/s");
    const notes = screen.getAllByText(/the median of 3 attempts, the lowest and highest in brackets/);
    expect(notes.length).toBeGreaterThan(0);
    // a sentence on how to read a panel is its note (sans, under the head), never its mono meta
    for (const note of notes) expect(note).toHaveClass("fd-panel-note");
  });

  it("shows no brackets for a run played once, and says an old run was played once", async () => {
    mockApi({ runs: [makeRun({ attempts: null })] });
    await renderPage(["1"]);
    expect(screen.getByText("1 (played once)")).toBeInTheDocument();
    expect(screen.queryByText(/lowest and highest/)).not.toBeInTheDocument();
  });

  it("opens a scenario into its attempts, each with its own transcript, and a scenario played once as before", async () => {
    mockApi({ runs: [makeAttemptsRunWithSpread()] });
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeAttemptsDetail())));
    await renderPage(["7", "71"]);
    await screen.findByRole("heading", { name: "test-large" });
    const user = userEvent.setup();
    const auto = within(screen.getByRole("region", { name: "scenarios" }));
    await user.click(auto.getByText("Looks at the disk usage"));
    expect(auto.getAllByText("3 attempts").length).toBeGreaterThan(0); // one level: it is not named beside each scenario
    for (const n of [1, 2, 3]) expect(auto.getAllByText(`attempt ${n}`)).toHaveLength(2); // two scenarios, three attempts each
    await user.click(auto.getAllByText("attempt 3")[0]);
    expect(auto.getAllByText(/answer of attempt 3/).length).toBeGreaterThan(0);
    expect(auto.getAllByText((_, el) => /^75\s\(55–95\)$/.test(el?.textContent ?? "") && el?.querySelector(".fd-whole") !== null).length).toBeGreaterThan(0);
  });
});

describe("compare results", () => {
  /** The row of the picker of this model (its checkbox's name). */
  const pickRow = (name: string) => screen.getByRole("checkbox", { name }).closest("tr")!;

  it("offers each model's newest result to tick and goes to the comparison of the ticked ones, in the order they were ticked", async () => {
    mockApi();
    await renderPage([COMPARE]);
    const user = userEvent.setup();
    await screen.findByRole("checkbox", { name: "test-small" });
    expect(screen.getByRole("button", { name: "compare" })).toBeDisabled();
    expect(screen.getByText("tick results with two or more columns between them")).toBeInTheDocument();
    // one result played at two levels is two columns: a comparison of its own
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(screen.getByRole("link", { name: "compare" })).toHaveAttribute("href", "#/benchmarks/compare/12");
    expect(screen.getByText("1 result, 2 columns")).toBeInTheDocument();
    // ticking a model with more results ticks its newest (run 7)
    await user.click(screen.getByRole("checkbox", { name: "test-large" }));
    const go = screen.getByRole("link", { name: "compare" });
    expect(go).toHaveAttribute("href", "#/benchmarks/compare/12,71");
    expect(screen.getByText("2 results, 3 columns")).toBeInTheDocument();
    await user.click(go);
    expect(location.hash).toBe("#/benchmarks/compare/12,71");
  });

  it("ticks the older results of a model in its row's fold, beside its newest or alone", async () => {
    mockApi();
    await renderPage([COMPARE]);
    const user = userEvent.setup();
    await screen.findByRole("checkbox", { name: "test-large" });
    const row = pickRow("test-large");
    // the newest is the row's; the older ones are rows under it, folded: out of reach until its chevron opens them
    expect(within(row).getByRole("link", { name: "run #7" })).toHaveAttribute("href", "#/benchmarks/7/71");
    expect(screen.queryByRole("checkbox", { name: /run #1 · / })).not.toBeInTheDocument();
    // the model's name and its count of older results stand apart
    expect(row.querySelector("h3")!.textContent).toBe("test-large · 1 older result");
    const chevron = within(row).getByRole("button", { name: "test-large · 1 older result" });
    expect(chevron).toHaveAttribute("aria-expanded", "false");
    await user.click(chevron);
    expect(chevron).toHaveAttribute("aria-expanded", "true");
    // the older one is named by the model and, read out, by which result it is
    const older = screen.getByRole("checkbox", { name: /^test-large run #1 · .+ · auto · 1 attempt · 2 scenarios · done$/ });
    // its own row: the model's name and its server shown as on the newest's, the facts under the same columns, its run a link to it
    const olderRow = older.closest("tr")!;
    expect(olderRow.previousElementSibling).toBe(row);
    const [model, server] = olderRow.querySelectorAll("td");
    expect(within(model).getByText("test-large")).not.toHaveClass("fd-sr");
    expect(server.textContent).not.toBe("");
    expect(server.textContent).toBe(row.querySelectorAll("td")[1].textContent);
    expect([...olderRow.querySelectorAll("td")].slice(2).map((c) => c.textContent)).toEqual(["run #1", "done", expect.stringMatching(/ago$/), "auto", "1", "2"]);
    expect(within(olderRow).getByRole("link", { name: "run #1" })).toHaveAttribute("href", "#/benchmarks/1/11");
    // a re-run beside the run before it
    await user.click(screen.getByRole("checkbox", { name: "test-large" }));
    await user.click(older);
    expect(screen.getByRole("link", { name: "compare" })).toHaveAttribute("href", "#/benchmarks/compare/71,11");
    // or the older one alone, with another model
    await user.click(screen.getByRole("checkbox", { name: "test-large" }));
    await user.click(screen.getByRole("checkbox", { name: "test-small" }));
    expect(screen.getByRole("link", { name: "compare" })).toHaveAttribute("href", "#/benchmarks/compare/11,12");
    // closed again, the older one is out of reach; a model with one result has no chevron
    await user.click(chevron);
    expect(screen.queryByRole("checkbox", { name: /run #1 · / })).not.toBeInTheDocument();
    expect(within(pickRow("test-small")).queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers the results as a table: the model to tick, its server and the result's facts in a column each, its run a link to it", async () => {
    mockApi();
    const { container } = await renderPage([COMPARE]);
    const pane = screen.getByRole("region", { name: "Compare results" });
    await within(pane).findByRole("checkbox", { name: "test-small" });
    expect([...within(pane).getByRole("table").querySelectorAll("th")].map((h) => h.textContent)).toEqual(["model", "server", "run", "status", "started", "levels", "attempts", "scenarios"]);
    // the model's column grows, so the facts stand at the row's end and the table spans the pane
    expect(within(pane).getByRole("columnheader", { name: "model" })).toHaveClass("fd-th-grow");
    // the server is a link to it in Settings
    expect(within(pickRow("test-large")).getByRole("link", { name: "gpu" })).toHaveAttribute("href", "#/settings/servers/gpu");
    // a decision model says so; played on a server that is gone, it has its address
    const tiny = pickRow("test-tiny (decision model)");
    expect(within(tiny).getByText((_, el) => el?.classList.contains("fd-address") === true && el.textContent === "http://old-llm.test:8080/v1")).toBeInTheDocument();
    expect(within(tiny).queryByRole("link", { name: /settings/ })).not.toBeInTheDocument();
    // the one result of a model: its run is a link to it, and its facts stand under their columns' names
    expect(within(tiny).getByRole("link", { name: "run #4" })).toHaveAttribute("href", "#/benchmarks/4/42");
    expect([...tiny.querySelectorAll("td")].slice(2).map((c) => c.textContent)).toEqual(["run #4", "done", expect.stringMatching(/ago$/), "auto", "1", "2"]);
    const small = pickRow("test-small");
    expect(within(small).getByRole("link", { name: "run #1" })).toHaveAttribute("href", "#/benchmarks/1/12");
    expect(small.querySelectorAll("td")[5].textContent).toBe("auto, high");
    expect(container.querySelector(".fd-actions")).toContainElement(screen.getByRole("button", { name: "compare" }));
  });

  it("says so while there is no result to compare", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/results", () => HttpResponse.json({ items: [] })));
    await renderPage([COMPARE]);
    expect(await screen.findByText("No results yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "compare" })).toBeDisabled();
  });

  it("shows the error when the results cannot be listed", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/results", () => HttpResponse.json({ detail: "no results table" }, { status: 500 })));
    await renderPage([COMPARE]);
    expect(await screen.findByText(/no results table/)).toBeInTheDocument();
  });

  it("puts the results side by side: how each was run, verdicts, scores, speed, levels and the scenarios", async () => {
    mockApi();
    server.use(
      http.get("/api/benchmarks/compare", ({ request }) => {
        expect(new URL(request.url).searchParams.getAll("ids")).toEqual(["11", "71"]);
        return HttpResponse.json(makeComparison());
      }),
    );
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    const panel = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
    // a column to each result at each level: the model (a link to it at that level), where and at which level, and its run
    const heads = panel("Results side by side").getAllByRole("columnheader");
    expect(heads).toHaveLength(3);
    expect(within(heads[1]).getByRole("link", { name: "test-large" })).toHaveAttribute("href", "#/benchmarks/1/11?level=auto");
    expect(heads[1]).toHaveTextContent(/gpu\s·\sauto/);
    expect(within(heads[1]).getByRole("link", { name: "run #1" })).toHaveAttribute("href", "#/benchmarks/1");
    expect(within(heads[2]).getByRole("link", { name: "run #7" })).toHaveAttribute("href", "#/benchmarks/7");
    expect(screen.getByText("2 results, 2 columns")).toBeInTheDocument();
    // every table of the comparison: equal columns that share its width (no width of their own), 8rem each at least
    for (const title of ["Results side by side", "Verdicts", "Scores", "Speed", "Levels", "Scenarios", "Not in all results"]) {
      const table = panel(title).getByRole("table");
      expect(table).toHaveClass("fd-table-fit");
      expect(table.style.minWidth, title).toBe("24rem");
      for (const th of panel(title).getAllByRole("columnheader")) {
        expect(th.style.width, title).toBe("");
        expect(th.style.minWidth, title).toBe("");
      }
    }
    const facts = panel("Results side by side");
    expect(within(facts.getByText("server").closest("tr")!).getAllByRole("link", { name: "gpu" })).toHaveLength(2);
    expect(facts.getByText("attempts per scenario").closest("tr")).toHaveTextContent("13");
    // a row's name wraps within its column like the values beside it, so its column is as wide as the other tables'
    expect(facts.getByText("attempts per scenario")).toHaveClass("fd-wrap");
    // the first result played a scenario the second did not: it is left out of its numbers, and that is said in warning
    const leftOut = rowCells(facts, "left out");
    expect(leftOut[1]).toHaveTextContent("1 scenario");
    expect(leftOut[1].className).toMatch(/warn/);
    expect(leftOut[2]).toHaveTextContent("none");
    expect(leftOut[2].className).not.toMatch(/warn/);
    expect(screen.getByText(/can the model do the job\? over the scenarios every column played/)).toBeInTheDocument();
    // a verdict's role is its row, the cell is the verdict: a link to that result at that level
    const verdict = within(rowCells(panel("Verdicts"), "change filing")[1]).getByRole("link");
    expect(verdict.getAttribute("href")).toMatch(/^#\/benchmarks\/1\/11(\?|$)/);
    expect(verdict.textContent).toMatch(/^(fits|does\snot\sfit|not\srated)$/);
    expect(panel("Scores").getAllByRole("row").some((r) => /75 \(55–95\)/.test(r.textContent ?? ""))).toBe(true);
    expect(panel("Speed").getAllByRole("row")[1]).toHaveTextContent("42.5 (38.0–47.1) tok/s");
    expect(panel("Levels").getAllByRole("row")[1]).toHaveTextContent("75 (55–95)");
    // the scenarios every column played, each score a link to that scenario of that result at that level
    const scenario = rowCells(panel("Scenarios"), "Looks at the disk usage");
    expect(within(scenario[1]).getByRole("link", { name: "100" })).toHaveAttribute("href", "#/benchmarks/1/11?level=auto&scenario=tools-disk-usage");
    expect(scenario[2]).toHaveTextContent("75 (55–95)");
    // the rest are listed apart, a dash where a column did not play it
    const apart = rowCells(panel("Not in all results"), "Restarts a service");
    expect(apart[1]).toHaveTextContent("60");
    expect(apart[2]).toHaveTextContent("—");
    expect(panel("Scenarios").queryByText("Restarts a service")).not.toBeInTheDocument();
    // picking other results is the page head's link, not a second button in the panel's head
    expect(screen.getByRole("link", { name: "compare results" })).toHaveAttribute("href", "#/benchmarks/compare");
  });

  it("lists every scenario every column played, and apart the ones some played, a long title whole", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(makeScenariosComparison())));
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    const panel = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
    const names = (title: string) => panel(title).getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent);
    const long = "Finds which of the demo server's three disks is filling up fastest and explains what is writing to it";
    expect(names("Scenarios")).toEqual(["Looks at the disk usage", "Answers a short question", long]);
    expect(names("Not in all results")).toEqual(["Restarts a service", "Checks that the logs of every container are rotated before the disk is full"]);
    // a row's name wraps within its column, it is not cut
    expect(panel("Scenarios").getByText(long)).toHaveClass("fd-wrap");
    const growth = rowCells(panel("Scenarios"), long);
    expect(growth[1]).toHaveTextContent("40 · 1 failed");
    expect(growth[2]).toHaveTextContent("85 (65–100)");
    const rotation = rowCells(panel("Not in all results"), "Checks that the logs of every container are rotated before the disk is full");
    expect(rotation[1]).toHaveTextContent("—");
    expect(within(rotation[2]).getByRole("link")).toHaveAttribute("href", "#/benchmarks/7/71?level=auto&scenario=tools-log-rotation");
    // each column left one out: said in both
    expect(rowCells(panel("Results side by side"), "left out").slice(1).map((c) => c.textContent)).toEqual(["1 scenario", "1 scenario"]);
  });

  it("says in plain words that the picked results have nothing in common, naming them, with no tables", async () => {
    mockApi();
    const refusal = "There is nothing to compare: no scenario was played by all of test-large on gpu (run #1) and test-tiny on cpu (run #4).";
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ detail: { code: "NOTHING_SHARED", message: refusal } }, { status: 400 })));
    await renderPage([COMPARE, "11,42"]);
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("These results cannot be compared");
    expect(notice).toHaveTextContent(refusal);
    expect(notice).not.toHaveClass("fd-notice-crit");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Results side by side" })).not.toBeInTheDocument();
    // picking other results is the page head's link
    expect(screen.getByRole("link", { name: "compare results" })).toHaveAttribute("href", "#/benchmarks/compare");
  });

  it("heads a result played at an address no server has now with the address, breakable after its separators only", async () => {
    mockApi();
    const c = makeScenariosComparison();
    c.results[1] = { ...c.results[1], server: null, base_url: "http://very-long-llm-host-name.internal.example.test:11434/v1" };
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(c)));
    await renderPage([COMPARE, "11,71"]);
    const panel = within((await screen.findByRole("heading", { name: "Results side by side" })).closest("section")!);
    const heads = panel.getAllByRole("columnheader");
    // the server by its name, kept together; the address with a break after each separator ("example." / "test:" / "11434/")
    expect(heads[1].textContent).toMatch(/ · auto/);
    expect(heads[2].textContent).toContain("http://very-long-llm-host-name.internal.example.test:11434/v1 · auto");
    const breaks = [...heads[2].querySelectorAll("wbr")].map((w) => w.previousSibling?.textContent);
    expect(breaks).toEqual(expect.arrayContaining(["http://", "very-long-llm-host-name.", "internal.", "example.", "test:", "11434/"]));
  });

  it("shows any other failure of the comparison as an error", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ detail: "no benchmark result 99" }, { status: 404 })));
    await renderPage([COMPARE, "11,99"]);
    expect(await screen.findByText("no benchmark result 99")).toBeInTheDocument();
    expect(screen.queryByText("These results cannot be compared")).not.toBeInTheDocument();
  });

  it("names a decision model so, and a result of a server that is gone by its address", async () => {
    mockApi();
    const c = makeComparison();
    c.results[1] = { ...c.results[1], role: "decision", server: null, base_url: "http://old-llm.test:8080/v1" };
    c.shared = ["tools-disk-usage", "tools-restart"];
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(c)));
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    const facts = within(screen.getByRole("heading", { name: "Results side by side" }).closest("section")!);
    const heads = facts.getAllByRole("columnheader");
    expect(within(heads[2]).getByRole("link", { name: "test-large (decision model)" })).toBeInTheDocument();
    expect(heads[2]).toHaveTextContent("http://old-llm.test:8080/v1");
    const where = rowCells(facts, "server");
    expect(within(where[1]).getByRole("link", { name: "gpu" })).toBeInTheDocument();
    expect(where[2]).toHaveTextContent("http://old-llm.test:8080/v1");
    expect(within(where[2]).queryByRole("link")).not.toBeInTheDocument();
    // with every scenario played by every column there is nothing apart
    expect(screen.queryByRole("heading", { name: "Not in all results" })).not.toBeInTheDocument();
  });

  it("shows the compare Levels as the run's: a row to each number, each kept with its range and unit", async () => {
    mockApi();
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    const levels = within(screen.getByRole("heading", { name: "Levels" }).closest("section")!);
    expect(levels.getAllByRole("row").slice(1).map((r) => r.querySelector("td")?.textContent)).toEqual(expect.arrayContaining(["score", "pass rate", "median time", "tokens out"]));
    expect(rowCells(levels, "score")[2]).toHaveTextContent("75 (55–95)");
    expect(rowCells(levels, "median time")[2].textContent?.replace(/\s/g, " ")).toMatch(/^\d+(\.\d+)? s \(\d+(\.\d+)? s–\d+(\.\d+)? s\)$/);
    expect(rowCells(levels, "tokens out")[1].textContent).toMatch(/^[\d,]+$/);
  });

  it("saves the comparison as JSON or PDF, for the results named in the address", async () => {
    mockApi();
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    const json = screen.getByRole("link", { name: "JSON" });
    expect(json).toHaveAttribute("href", "/api/benchmarks/compare/export?ids=11&ids=71&format=json");
    expect(json).toHaveAttribute("download");
    expect(screen.getByRole("button", { name: "PDF" })).toBeEnabled();
  });

  it("offers no save of a comparison while the run of one of its results goes", async () => {
    mockApi();
    const first = makeComparison();
    const running = makeRunningRun();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ ...first, results: [first.results[0], toResult(running.models[0], running)] })));
    await renderPage([COMPARE, "11,21"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    expect(screen.queryByRole("link", { name: "JSON" })).not.toBeInTheDocument();
    for (const name of ["JSON", "PDF"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByText("save as")).not.toBeInTheDocument();
    // the way to the picker stays open while the saves are not
    expect(screen.getByRole("link", { name: "compare results" })).toHaveAttribute("href", "#/benchmarks/compare");
  });

  it("shows the error when the comparison cannot be loaded", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ detail: "no benchmark result 9" }, { status: 404 })));
    await renderPage([COMPARE, "11,9"]);
    expect(await screen.findByText(/no benchmark result 9/)).toBeInTheDocument();
  });

  it("shows the server's answer when the results named make no comparison", async () => {
    mockApi();
    server.use(
      http.get("/api/benchmarks/compare", () => HttpResponse.json({ detail: "Pick two or more results, or one played at two or more thinking levels." }, { status: 400 })),
    );
    await renderPage([COMPARE, "11"]);
    expect(await screen.findByText(/Pick two or more results, or one played at two or more thinking levels\./)).toBeInTheDocument();
  });
});


describe("hardware and model info", () => {
  // happy-dom has no layout and no ResizeObserver (the charts measure themselves)
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
  });

  const panel = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
  const value = (name: string) => screen.getByText(name, { selector: "dt" }).nextElementSibling;
  const modelApi = (over: { detail?: ReturnType<typeof makeHardwareDetail>; series?: ReturnType<typeof makeHardwareSeries>; onSeries?: () => void } = {}) => {
    mockApi({ runs: [makeHardwareRun()] });
    server.use(
      http.get("/api/benchmarks/models/:id", () => HttpResponse.json(over.detail ?? makeHardwareDetail())),
      http.get("/api/benchmarks/models/:id/hardware", () => {
        over.onSeries?.();
        return HttpResponse.json(over.series ?? makeHardwareSeries());
      }),
    );
  };

  it("shows the highest reading and the average of each level on the run, and dashes where the machine has no GPU", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    await renderPage(["8"]);
    const hardware = panel("Hardware");
    expect(hardware.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["", "test-large · none", "test-large · high", "test-small · none"]);
    const at = (name: string) => rowCells(hardware, name);
    expect(at("GPU busy")[1]).toHaveTextContent("98 % (avg 74 %)");
    expect(at("VRAM")[1]).toHaveTextContent("12.0 GB of 25.8 GB"); // its highest, of what the card has
    expect(at("GPU power")[1]).toHaveTextContent("263 W (avg 180 W)");
    expect(at("CPU")[1]).toHaveTextContent("61 % (avg 22 %)");
    expect(at("RAM")[1]).toHaveTextContent("10.1 GB of 34.4 GB");
    expect(at("GPU busy")[2]).toHaveTextContent("100 % (avg 91 %)");
    expect(at("GPU busy")[3]).toHaveTextContent("—"); // no GPU: nothing read
    expect(at("CPU")[3]).toHaveTextContent("61 % (avg 22 %)"); // the processor was
    expect(screen.getByText(/the highest reading with the average in brackets/)).toHaveClass("fd-panel-note");
  });

  it("keeps each part of a reading on one line, a line breaking only between the value and its context", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    await renderPage(["8"]);
    const nb = (text: string) => text.replaceAll(" ", "\u00a0");
    const row = panel("Hardware").getByRole("table").textContent;
    expect(row).toContain(`${nb("98 %")} ${nb("(avg 74 %)")}`);
    expect(row).toContain(`${nb("12.0 GB")} ${nb("of 25.8 GB")}`);
    // each number a piece that never breaks: the cell breaks its text anywhere, so it broke "12." over "0 GB"
    const vram = rowCells(panel("Hardware"), "VRAM")[1];
    expect([...vram.querySelectorAll(".fd-nowrap")].map((n) => n.textContent)).toEqual(["12.0", "25.8"]);
  });

  it("shows no hardware panel for a run from before it was recorded", async () => {
    mockApi({ runs: [makeRun()] });
    await renderPage(["1"]);
    expect(screen.queryByRole("heading", { name: "Hardware" })).not.toBeInTheDocument();
  });

  it("shows the model's info: the typed context size, an older run's server and quantization, and each sampling value with where it comes from", async () => {
    modelApi();
    await renderPage(["8", "81"]);
    await screen.findByRole("heading", { name: "test-large" });
    expect(value("server software")).toHaveTextContent("Ollama 0.13.1");
    expect(value("quantization")).toHaveTextContent("Q4_K_M");
    expect(value("parameters")).toHaveTextContent("32.8B");
    expect(value("context at the time")).toHaveTextContent("40,960 tokens at most · 8,192 loaded");
    expect(value("context size")).toHaveTextContent("16,384 tokens"); // the size typed for the run
    expect(value("temperature")).toHaveTextContent("0.8 (Ollama default)");
    expect(value("top P")).toHaveTextContent("0.95 (set)");
    expect(value("top K")).toHaveTextContent("20 (model default)");
    expect(value("GPUs")).toHaveTextContent("Demo Accelerator 9000");
  });

  it("says what a server does not report instead of inventing a value", async () => {
    const detail = makeHardwareDetail();
    detail.facts = makeFacts({
      backend: "llama-server",
      version: null,
      quantization: null,
      parameter_size: null,
      context_max: null,
      context_loaded: null,
      gpus: [],
      sampling: { temperature: { setting: "auto", value: null, source: "server", text: "server default (not reported)" } },
    });
    modelApi({ detail });
    await renderPage(["8", "81"]);
    await screen.findByRole("heading", { name: "test-large" });
    expect(value("server software")).toHaveTextContent("llama-server");
    expect(screen.queryByText("quantization", { selector: "dt" })).not.toBeInTheDocument(); // only when it was recorded
    expect(screen.queryByText("context at the time", { selector: "dt" })).not.toBeInTheDocument();
    expect(value("temperature")).toHaveTextContent("server default (not reported)");
    expect(value("top P")).toHaveTextContent("—");
    expect(screen.queryByText("GPUs", { selector: "dt" })).not.toBeInTheDocument();
  });

  it("says that a run from before has no model info and no readings", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDetail())));
    await renderPage(["1", "11"]);
    await screen.findByRole("heading", { name: "test-large" });
    expect(screen.getByText("not recorded for this run")).toBeInTheDocument();
    expect(screen.queryByText("quantization")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "hardware while played" })).not.toBeInTheDocument();
  });

  it("puts a fold with the charts under each level of the model, and the power only where the GPU reports it", async () => {
    const series = makeHardwareSeries();
    series.levels[1].points = series.levels[1].points.map((p) => ({ ...p, power_w: null }));
    modelApi({ series });
    await renderPage(["8", "81"]);
    const section = within(await screen.findByRole("region", { name: "hardware while played" }));
    const folds = section.getAllByText(/^(none|high)$/).map((t) => t.closest("details")!);
    expect(folds).toHaveLength(2);
    expect(folds[0]).toHaveTextContent("30 readings");
    expect(folds[1]).toHaveTextContent("45 readings");
    expect(within(folds[0]).getAllByRole("img").map((f) => f.getAttribute("aria-label"))).toEqual(["Load: GPU busy, VRAM, CPU, RAM", "GPU power: power"]);
    expect(within(folds[1]).getAllByRole("img").map((f) => f.getAttribute("aria-label"))).toEqual(["Load: GPU busy, VRAM, CPU, RAM"]);
  });

  it("leaves out a line of the chart that has no reading at all", async () => {
    const series = makeHardwareSeries();
    series.levels = [{ level: "none", vram_total: null, ram_total: 32 * 1024 ** 3, points: series.levels[0].points.map((p) => ({ ...p, gpu_util: null, vram_used: null, power_w: null })) }];
    modelApi({ series });
    await renderPage(["8", "81"]);
    const section = within(await screen.findByRole("region", { name: "hardware while played" }));
    expect(section.getAllByRole("img").map((f) => f.getAttribute("aria-label"))).toEqual(["Load: CPU, RAM"]);
  });

  it("reloads the readings when the run changes", async () => {
    let loads = 0;
    modelApi({ onSeries: () => (loads += 1) });
    await renderPage(["8", "81"]);
    await screen.findByRole("region", { name: "hardware while played" });
    const before = loads;
    act(() => FakeEventSource.current().emit("benchmark.progress", { run_id: 8, model_id: 81, status: "running", phase: "" }));
    await waitFor(() => expect(loads).toBeGreaterThan(before));
  });
});

describe("saving a PDF with the page's charts", () => {
  // happy-dom has no layout and no ResizeObserver (the charts measure themselves): this one reports the width of the box the
  // pictures are drawn in, so the charts draw as they do in a browser
  let downloads: { href: string; name: string }[];
  let posts: { url: string; body: { charts: { model_id: number; level: string | null; image: string }[] } }[];
  let picture: number;

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private report: (entries: unknown[], observer: unknown) => void) {}
        observe(target: Element) {
          this.report([{ target, contentRect: { width: 440, height: 176 } }], this);
        }
        disconnect() {}
        unobserve() {}
      },
    );
    downloads = [];
    posts = [];
    picture = 0;
    vi.mocked(domToPng).mockImplementation(async () => `data:image/png;base64,PICTURE${(picture += 1)}`);
    URL.createObjectURL = vi.fn(() => "blob:the-pdf");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ href: this.href, name: this.download });
    });
  });
  afterEach(() => {
    vi.mocked(domToPng).mockReset();
    vi.restoreAllMocks();
  });

  const PDF_HEAD = { "content-type": "application/pdf", "content-disposition": 'attachment; filename="benchmark-run-8.pdf"' };
  const pdfApi = (reply: () => Response = () => new HttpResponse("%PDF-1.3", { headers: PDF_HEAD })) => {
    server.use(
      http.get("/api/benchmarks/models/:id/hardware", () => HttpResponse.json(makeHardwareSeries())),
      http.post("/api/benchmarks/runs/:id/export", async ({ request }) => {
        posts.push({ url: new URL(request.url).pathname, body: (await request.json()) as never });
        return reply();
      }),
      http.post("/api/benchmarks/compare/export", async ({ request }) => {
        const url = new URL(request.url);
        posts.push({ url: url.pathname + url.search, body: (await request.json()) as never });
        return new HttpResponse("%PDF-1.3", { headers: { ...PDF_HEAD, "content-disposition": 'attachment; filename="benchmark-compare-81-82-91.pdf"' } });
      }),
    );
  };

  it("draws the charts of every model and level in the run, sends them with the request and downloads the answer", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    pdfApi();
    await renderPage(["8"]);
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toEqual({ href: "blob:the-pdf", name: "benchmark-run-8.pdf" });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:the-pdf");
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe("/api/benchmarks/runs/8/export");
    // each model with readings, each of its levels: the load and the power chart (the fixture's series has power at both levels)
    expect(posts[0].body.charts.map((c) => [c.model_id, c.level])).toEqual([
      [81, "none"],
      [81, "none"],
      [81, "high"],
      [81, "high"],
      [82, "none"],
      [82, "none"],
      [82, "high"],
      [82, "high"],
    ]);
    // the text of each picture is what the library gave, without its data-URL head
    expect(posts[0].body.charts.map((c) => c.image)).toEqual(Array.from({ length: 8 }, (_, i) => `PICTURE${i + 1}`));
    // sharp, on white; and nothing of the drawing is left in the page
    expect(domToPng).toHaveBeenCalledWith(expect.any(HTMLElement), { scale: 3, backgroundColor: "#ffffff" });
    expect(document.querySelector(".fd-light")).toBeNull();
  });

  it("draws the charts in light colours whatever the page wears", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    pdfApi();
    const wore: string[] = [];
    vi.mocked(domToPng).mockImplementation(async (node) => {
      wore.push((node as unknown as HTMLElement).closest(".fd-light")?.className ?? "none");
      return "data:image/png;base64,P";
    });
    await renderPage(["8"]);
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(wore.length).toBeGreaterThan(0);
    expect([...new Set(wore)]).toEqual(["fd-light"]);
  });

  it("sends no charts for a run with no readings, and still downloads the PDF", async () => {
    mockApi();
    pdfApi();
    await renderPage(["1"]);
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(posts[0].body).toEqual({ charts: [] });
    expect(domToPng).not.toHaveBeenCalled();
  });

  it("is busy while it draws and builds the file: it keeps the focus, and a second press sends nothing", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let sent = 0;
    pdfApi();
    server.use(
      http.post("/api/benchmarks/runs/:id/export", async () => {
        sent += 1;
        await held;
        return new HttpResponse("%PDF-1.3", { headers: PDF_HEAD });
      }),
    );
    await renderPage(["8"]);
    const button = screen.getByRole("button", { name: "PDF" });
    button.focus();
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    // the kit's busy: marked and refused, not disabled, so the focus stays on it
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("title", "Drawing the charts and building the file…");
    await userEvent.click(button);
    await waitFor(() => expect(sent).toBe(1));
    release();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    expect(downloads).toHaveLength(1);
    expect(sent).toBe(1);
  });

  it("shows what the server said when it refuses, and lets the button be used again", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    pdfApi(() => HttpResponse.json({ detail: "run 8 is still running" }, { status: 409 }));
    await renderPage(["8"]);
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    expect(await screen.findByText("run 8 is still running")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "PDF" })).toBeEnabled();
    expect(downloads).toHaveLength(0);
  });

  it("shows an answer that is not JSON as its status, and a failure of the drawing as its message", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    pdfApi(() => new HttpResponse("<html>bad gateway</html>", { status: 502 }));
    await renderPage(["8"]);
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    expect(await screen.findByText("HTTP 502")).toBeInTheDocument();
    vi.mocked(domToPng).mockRejectedValue(new Error("the picture could not be taken"));
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    expect(await screen.findByText("the picture could not be taken")).toBeInTheDocument();
    expect(screen.queryByText("HTTP 502")).not.toBeInTheDocument();
  });

  it("gives up with a message when the charts never finish drawing", async () => {
    mockApi({ runs: [makeHardwareRun()] });
    pdfApi();
    await renderPage(["8"]);
    // a plot that is wider than the chart ever gets: the chart is never measured to its place
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(5000);
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true });
    try {
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "PDF" }));
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await screen.findByText(/did not finish drawing/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
      width.mockRestore();
    }
    expect(posts).toHaveLength(0);
    expect(document.querySelector(".fd-light")).toBeNull();
  });

  it("saves a comparison with the charts of all its results", async () => {
    mockApi();
    pdfApi();
    const first = makeHardwareRun();
    const second = { ...makeHardwareRun(), id: 9, models: [{ ...makeHardwareRun().models[0], id: 91, run_id: 9 }] };
    const results = [toResult(first.models[0], first), toResult(first.models[1], first), toResult(second.models[0], second)];
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ ...makeComparison(), results })));
    await renderPage([COMPARE, "81,82,91"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    await userEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].name).toBe("benchmark-compare-81-82-91.pdf");
    expect(posts[0].url).toBe("/api/benchmarks/compare/export?ids=81&ids=82&ids=91");
    expect([...new Set(posts[0].body.charts.map((c) => c.model_id))]).toEqual([81, 82, 91]);
  });
});

describe("links to the model's page", () => {
  const levelsDetail = () => server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())));
  const hrefOf = (el: HTMLElement) => el.closest("a")?.getAttribute("href");

  it("links a level, a model name and a verdict word of the run's tables to that model's page", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    await renderPage(["6"]);
    const verdict = panelOf("Verdict");
    expect(verdict.getByRole("link", { name: "test-large · medium" })).toHaveAttribute("href", "#/benchmarks/6/61?level=medium");
    expect(verdict.getByRole("link", { name: "test-large · none" })).toHaveAttribute("href", "#/benchmarks/6/61?level=none");
    expect(verdict.getByRole("link", { name: "test-small · none" })).toHaveAttribute("href", "#/benchmarks/6/62?level=none");
    expect(hrefOf(rowCells(verdict, "worker")[3].querySelector("a") ?? rowCells(verdict, "worker")[3])).toBe("#/benchmarks/6/61?level=high");
    const scores = panelOf("Scores");
    expect(scores.getByRole("columnheader", { name: "test-large · high" }).querySelector("a")).toHaveAttribute("href", "#/benchmarks/6/61?level=high");
  });

  it("opens a model page showing one level, with a chip that clears it, and Back returns to the run", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    levelsDetail();
    const { rerender } = await renderPage(["6"]);
    const user = userEvent.setup();
    const link = panelOf("Verdict").getByRole("link", { name: "test-large · medium" });
    await user.click(link);
    expect(location.hash).toBe("#/benchmarks/6/61?level=medium");
    rerender(<BenchmarksPage params={["6", "61"]} />);
    await screen.findByRole("heading", { name: "test-large" });
    await screen.findByText("Looks at the disk usage");
    expect(screen.getAllByRole("button", { name: "Clear the level filter" })).toHaveLength(1);
    expect(screen.getAllByText("Looks at the disk usage")).toHaveLength(1);
    await user.click(screen.getByText("Looks at the disk usage"));
    expect(screen.getByText(/answer at medium/)).toBeInTheDocument();
    expect(screen.queryByText(/answer at high/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear the level filter" }));
    expect(location.hash).toBe("#/benchmarks/6/61");
    await waitFor(() => expect(screen.getAllByText("Looks at the disk usage")).toHaveLength(3));
    history.back();
    await waitFor(() => expect(location.hash).toBe("#/benchmarks"));
  });

  it("shows only the scenario the address names, and links the others from their body", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    server.use(
      http.get("/api/benchmarks/models/:id", () => {
        const d = makeLevelsDetail();
        return HttpResponse.json({ ...d, scenarios: [...d.scenarios, { ...d.scenarios[0], id: 799, scenario_id: "dialog-greeting", title: "Greets the owner", category: "dialog_short" }] });
      }),
    );
    location.hash = "#/benchmarks/6/61";
    await renderPage(["6", "61"]);
    const user = userEvent.setup();
    await screen.findByText("Greets the owner");
    await user.click(screen.getByText("Greets the owner"));
    const only = screen.getAllByRole("link", { name: "show this scenario only", hidden: true }).find((a) => a.getAttribute("href")?.includes("dialog-greeting"))!;
    await user.click(only);
    expect(location.hash).toBe("#/benchmarks/6/61?level=none&scenario=dialog-greeting");
    await waitFor(() => expect(screen.queryByText("Looks at the disk usage")).not.toBeInTheDocument());
    expect(screen.getByText("Greets the owner")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear the scenario filter" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "show this scenario only" })).not.toBeInTheDocument();
  });

  it("says when the filters match nothing, and the chip takes them away", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    levelsDetail();
    location.hash = "#/benchmarks/6/61?scenario=nothing-like-it";
    await renderPage(["6", "61"]);
    await screen.findByText("Nothing played matches the filters.");
    await userEvent.setup().click(screen.getByRole("button", { name: "Clear the scenario filter" }));
    await waitFor(() => expect(screen.queryByText("Nothing played matches the filters.")).not.toBeInTheDocument());
    expect(location.hash).toBe("#/benchmarks/6/61");
  });

  it("links the levels of the model's own table and its run back", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    levelsDetail();
    await renderPage(["6", "61"]);
    await screen.findByRole("heading", { name: "test-large" });
    expect(screen.getAllByRole("link", { name: "high" }).every((a) => a.getAttribute("href") === "#/benchmarks/6/61?level=high")).toBe(true);
    expect(screen.getByRole("link", { name: "run #6" })).toHaveAttribute("href", "#/benchmarks/6");
  });

  it("links each column's head to the model's page of that result at that level, and each verdict and scenario score too", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())));
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    const panel = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
    expect(panel("Results side by side").getByRole("link", { name: "Run #7" })).toHaveAttribute("href", "#/benchmarks/7");
    for (const title of ["Verdicts", "Scores", "Speed", "Levels", "Scenarios"]) {
      const heads = panel(title).getAllByRole("columnheader").slice(1);
      expect(heads.map((h) => within(h).getAllByRole("link")[0].getAttribute("href"))).toEqual(["#/benchmarks/1/11?level=auto", "#/benchmarks/7/71?level=auto"]);
    }
    const cells = (title: string) => panel(title).getAllByRole("link").filter((a) => !a.closest("th"));
    expect(cells("Scenarios").length).toBeGreaterThan(0);
    expect(cells("Scenarios").every((a) => /^#\/benchmarks\/\d+\/\d+\?.*scenario=/.test(a.getAttribute("href") ?? ""))).toBe(true);
    // a verdict is the cell's status, its role the row's name
    expect(cells("Verdicts").length).toBeGreaterThan(0);
    for (const a of cells("Verdicts")) expect(a.textContent).toMatch(/^(fits|does\snot\sfit|not\srated)$/);
  });
});

describe("the layout system", () => {
  const heads = (scope: { getAllByRole: (role: "columnheader") => HTMLElement[] }) => scope.getAllByRole("columnheader");

  it("new run: 'How a model is rated' is the assist column beside the form from XL (under it, as wide, narrower)", async () => {
    mockApi();
    await renderPage(["new"]);
    const form = screen.getByRole("form", { name: "New run" });
    const rating = screen.getByRole("heading", { name: "How a model is rated" }).closest("section")!;
    const cols = document.querySelector(".fd-cols.fd-cols-xl")!;
    const assist = cols.children[1];
    expect([...cols.children]).toEqual([form, assist]);
    expect(assist).toHaveAttribute("aria-label", "How a model is rated");
    expect(form.className).toBe("fd-pane");
    expect(assist).toHaveClass("fd-col-assist", "fd-pane-bare");
    expect(assist).toContainElement(rating);
    expect(form).not.toContainElement(rating);
    // the roles: the sentence is the fill column, last; the categories end in a fill column too
    const [roles, categories] = within(rating).getAllByRole("table");
    expect([...roles.querySelectorAll("th")].map((h) => h.textContent)).toEqual(["role", "needs", "what it does"]);
    expect(roles.querySelector("tbody tr td:last-child")).toHaveClass("fd-fill");
    expect(roles.querySelector("tbody tr td:first-child")).toHaveClass("fd-nowrap");
    // the categories a role needs are whole parts that break onto lines of their own where the row is tight (breaks), so
    // a role stays one row in the assist column, not two lines with what it does under them
    const needs = roles.querySelectorAll("th")[1];
    expect(needs).toHaveAttribute("data-breaks");
    const cell = roles.querySelector("tbody tr td:nth-child(2)")!;
    expect(cell).not.toHaveClass("fd-nowrap");
    expect(cell.querySelector(".fd-parts")).not.toBeNull();
    expect(categories.querySelector("tbody tr td:last-child")).toHaveClass("fd-fill");
    expect(form.querySelector(".fd-form-groups")).not.toBeNull();
    // no table of runs beside it: the way back is in the head
    expect(screen.queryByRole("region", { name: "Runs" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /all runs/ })).toHaveAttribute("href", "#/benchmarks");
  });

  it("new run: the start button stands in the form, not in a foot over the pane, so the whole form scrolls into view", async () => {
    mockApi();
    await renderPage(["new"]);
    const form = screen.getByRole("form", { name: "New run" });
    expect(form.querySelector(".fd-pane-foot")).toBeNull();
    expect(within(form).getByRole("button", { name: "start run" }).closest(".fd-form-actions")).not.toBeNull();
    expect(within(form).getByRole("button", { name: "start run" }).closest(".fd-pane-scroll")).not.toBeNull();
  });

  it("new run: the sentences that help are text in the text colour, not meta, and the fields keep no width of their own", async () => {
    mockApi();
    await renderPage(["new"]);
    const assist = screen.getByRole("heading", { name: "How a model is rated" }).closest("section")!;
    expect(within(assist).getByText(/Each scenario scores 0–100/)).not.toHaveClass("fd-meta");
    expect(screen.getByRole("spinbutton", { name: /Attempts per scenario/ }).getAttribute("style")).toBeNull();
  });

  it("new run: the attempts stand on a row of their own, as the levels over them, so their help reads across the group", async () => {
    mockApi();
    await renderPage(["new"]);
    const attempts = screen.getByRole("spinbutton", { name: /Attempts per scenario/ });
    const wide = attempts.closest(".fd-form-wide");
    expect(wide).not.toBeNull();
    expect(wide).toHaveTextContent(/Each scenario is played this many times at each level/);
  });

  it("compare pick: the button stands under the list of results in the pane, with no foot", async () => {
    mockApi();
    await renderPage([COMPARE]);
    const pane = screen.getByRole("region", { name: "Compare results" });
    expect(pane.querySelector(".fd-pane-foot")).toBeNull();
    const button = await within(pane).findByRole("button", { name: "compare" });
    expect(button.closest(".fd-actions")).not.toBeNull();
    expect(button.closest(".fd-pane-scroll")).not.toBeNull();
    expect(button.closest(".fd-actions")!.nextElementSibling).toBeNull();
    expect(within(pane).getByText(/Each result is a column for every thinking level it played/)).not.toHaveClass("fd-meta");
  });

  it("a run: every table of the results is a comparison, the models equal columns that share the width, one set of columns for the page", async () => {
    mockApi({ runs: [makeLevelsRun()] });
    await renderPage(["6"]);
    const tables = [...screen.getByRole("region", { name: "Run" }).querySelectorAll("table")];
    expect(tables.length).toBeGreaterThanOrEqual(4);
    for (const t of tables) {
      // a table at every width, never stacked, the columns an equal share; scrolls sideways where a column would get less than its least
      expect(t).toHaveClass("fd-table-fit");
      expect(t).not.toHaveClass("fd-table-stack");
      expect(t.closest(".fd-table-wrap")).toHaveAttribute("data-aligned");
      // the row's name and each model at each level: 4 test-large and test-small columns, each at least 8rem (the name and four
      // columns share a tablet's row)
      expect(t.querySelectorAll("th")).toHaveLength(5);
      expect(t.getAttribute("style")).toContain("min-width: 40rem");
      expect(t.querySelector("td[style]")).toBeNull(); // no width of a cell's own
      for (const h of t.querySelectorAll("th")) expect(h.getAttribute("style")).toBeNull();
    }
    // every model is a row of the same table: no panel to each model
    expect(screen.queryAllByRole("heading", { name: /^test-(large|small)/ })).toHaveLength(0);
  });

  it("a run: a table has the row of a fact only where some model has a value for it", async () => {
    mockApi({ runs: [makeMixedRun()] });
    await renderPage(["4"]);
    expect(panelOf("Verdict").queryByRole("cell", { name: "worker" })).toBeInTheDocument();
    expect(panelOf("Levels").queryByRole("cell", { name: "invalid replies" })).toBeInTheDocument();
    cleanup();
    mockApi({ runs: [makeRun()] });
    await renderPage(["1"]);
    expect(panelOf("Levels").queryByRole("cell", { name: "invalid replies" })).not.toBeInTheDocument();
    expect(panelOf("Models").queryByText("doing now")).not.toBeInTheDocument();
  });

  it("a run: the progress line is a sentence in the text colour, not meta", async () => {
    mockApi();
    await renderPage(["2"]);
    expect(runPane().getByText("test-small · model 2/3: judge rates the dialogs")).not.toHaveClass("fd-meta");
    // a paragraph of its own, so a long one breaks in balance as every sentence does
    expect(runPane().getByText("test-small · model 2/3: judge rates the dialogs").tagName).toBe("P");
  });

  it("new run: the thinking levels stand in one line of checkboxes, the same checkboxes as the models", async () => {
    mockApi();
    await renderPage(["new"]);
    const level = (await screen.findByRole("checkbox", { name: "auto" })).closest(".fd-inline");
    expect(level).not.toBeNull();
    expect(level!.querySelectorAll("input[type=checkbox]").length).toBe(makeSetup().levels.length);
    const model = screen.getByRole("checkbox", { name: "test-small" });
    expect(model.className).toBe(screen.getByRole("checkbox", { name: "auto" }).className);
  });

  it("a run: the stop or delete button stands in the head of the run's panel beside its title, in Actions", async () => {
    mockApi();
    await renderPage(["1"]);
    const head = screen.getByRole("heading", { name: "Run #1" }).closest(".fd-panel-head")!;
    expect(within(head as HTMLElement).getByRole("button", { name: "delete run" })).toBeInTheDocument();
  });

  it("a model: the page of a level is a bare pane of panels beside the runs, the level table directly in its own panel", async () => {
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())));
    mockApi({ runs: [makeLevelsRun()] });
    await renderPage(["6", "61"]);
    const model = await screen.findByRole("region", { name: "Model" });
    expect(model).not.toHaveClass("fd-col-assist");
    expect(model).toHaveClass("fd-pane-bare");
    expect(model.parentElement!.firstElementChild).toBe(model); // the page first, the runs beside it
    expect(screen.getByRole("region", { name: "Runs" })).toHaveClass("fd-col-assist");
    const levels = within(model).getByRole("heading", { name: "Levels" }).closest("section")!;
    expect(levels.querySelector(":scope > .fd-table-wrap")).not.toBeNull();
    // one model: a column to each of its levels, the same comparison as the run's
    expect([...levels.querySelectorAll("th")].map((h) => h.textContent)).toEqual(["", "test-large · none", "test-large · medium", "test-large · high"]);
    expect(levels.querySelector("table")).toHaveClass("fd-table-fit");
    expect(within(model).getByRole("button", { name: "back to the run" }).closest(".fd-panel-head")).not.toBeNull();
  });

  it("compare: the compared results are equal columns that share the width, one set of columns for every table", async () => {
    mockApi();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())));
    await renderPage([COMPARE, "11,71"]);
    await screen.findByRole("heading", { name: "Results side by side" });
    for (const title of ["Results side by side", "Verdicts", "Scores", "Speed", "Levels", "Scenarios", "Not in all results"]) {
      const panel = within(screen.getByRole("heading", { name: title }).closest("section")!);
      // no column has a width of its own: the fixed layout of a comparison gives each the same share of the table
      expect(heads(panel).map((h) => (h as HTMLElement).getAttribute("style"))).toEqual([null, null, null]);
    }
    // the tables share the width of main: a bare pane of panels, no width of its own
    expect(document.querySelector(".fd-cols.fd-cols-l > .fd-pane-bare")).not.toBeNull();
    expect(document.querySelector(".fd-cols.fd-cols-l")!.className).toBe("fd-cols fd-cols-l");
    // a comparison is a table at every width, never stacked, its tables one group (`columnsWith`): a result's values stand under each other
    const tables = [...document.querySelectorAll("table")];
    expect(tables).toHaveLength(7);
    for (const t of tables) {
      expect(t).toHaveClass("fd-table-fit");
      expect(t).not.toHaveClass("fd-table-stack");
      expect(t.closest(".fd-table-wrap")).toHaveAttribute("data-aligned");
      expect(t.getAttribute("style")).toContain("min-width: 24rem"); // the name and two results, 8rem each
    }
  });

  it("the head has the same two buttons and the same way back on every page of the benchmarks", async () => {
    mockApi();
    const header = () => within(screen.getByRole("heading", { name: "Benchmarks" }).closest("header")!);
    const pages: [string[], boolean][] = [[[], false], [["new"], true], [[COMPARE], true], [[COMPARE, "11,71"], true], [["1"], true], [["1", "11"], true]];
    server.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDetail())), http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())));
    for (const [params, back] of pages) {
      const view = await renderPage(params);
      expect(header().getByRole("link", { name: "new run" })).toHaveAttribute("href", "#/benchmarks/new");
      expect(header().getByRole("link", { name: "compare results" })).toHaveAttribute("href", "#/benchmarks/compare");
      if (back) expect(header().getByRole("link", { name: /all runs/ })).toHaveAttribute("href", "#/benchmarks");
      else expect(header().queryByRole("link", { name: /all runs/ })).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it("new run: the pass score links to where it is set, and a start that is held back for want of a model says so", async () => {
    mockApi();
    const user = userEvent.setup();
    await renderPage(["new"]);
    expect(screen.getByRole("link", { name: "80 of 100" })).toHaveAttribute("href", "#/settings/benchmark");
    const form = within(screen.getByRole("form", { name: "New run" }));
    expect(form.getByRole("button", { name: "start run" })).toBeDisabled();
    expect(form.getByText("pick a model first")).toBeInTheDocument();
    await user.click(await form.findByRole("checkbox", { name: "test-small" }));
    expect(form.queryByText("pick a model first")).not.toBeInTheDocument();
    expect(form.getByText("1 model")).toBeInTheDocument();
  });

  it("the table of runs: the run name heads its row, its age is one piece, and a level of the level table heads its figures", async () => {
    mockApi();
    await renderPage();
    const row = within(list().getAllByRole("row")[1]);
    expect(row.getAllByRole("cell")[0]).toHaveClass("fd-nowrap");
    expect(row.getAllByRole("cell")[2].querySelector(".fd-nowrap")).not.toBeNull();
  });

  it("on a phone a run opens alone, without the table of runs", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false, onchange: null }));
    mockApi();
    await renderPage(["1"]);
    expect(screen.queryByRole("region", { name: "Runs" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Run" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /all runs/ })).toHaveAttribute("href", "#/benchmarks");
  });
});
