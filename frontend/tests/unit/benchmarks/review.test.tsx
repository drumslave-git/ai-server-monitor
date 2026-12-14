// The Benchmarks page after the v0.22.0 review: the judge as server + model and whether it can rate, the pause note of a run
// of two servers, the refusal of results with nothing in common told from any other 400, a server that is gone, and the
// ranges and reasons that never break inside themselves.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BenchmarksPage } from "../../../src/pages/Benchmarks";
import { makeAttemptsRunWithSpread, makeBackends, makeComparison, makeSetup, makeRun, makeFailedRun, makeRunningRun } from "../../mocks/fixtures/benchmarks";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
vi.mock("modern-screenshot", () => ({ domToPng: vi.fn() }));

const COMPARE = "compare";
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

function mock(over: { setup?: ReturnType<typeof makeSetup>; backends?: ReturnType<typeof makeBackends>; runs?: ReturnType<typeof makeRun>[] } = {}) {
  server.use(
    http.get("/api/benchmarks/setup", () => HttpResponse.json(over.setup ?? makeSetup())),
    http.get("/api/benchmarks/backends", () => HttpResponse.json(over.backends ?? makeBackends())),
    http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: over.runs ?? [makeRunningRun(), makeRun(), makeFailedRun()] })),
  );
}

async function renderPage(params: string[] = []) {
  render(<BenchmarksPage params={params} />);
  await screen.findByRole("heading", { name: "Benchmarks" });
  await waitFor(() => expect(screen.queryByText("Loading…")).not.toBeInTheDocument());
}

describe("the judge on the New run page", () => {
  it("names the judge's server and its model, each a link to where it is set", async () => {
    mock();
    await renderPage(["new"]);
    const row = screen.getByText("judge").closest("tr, div")!;
    expect(row).toHaveTextContent("gpu");
    expect(row).toHaveTextContent("test-judge");
    expect(screen.getAllByRole("link", { name: "gpu" }).some((a) => a.getAttribute("href") === "#/settings/servers/gpu")).toBe(true);
    expect(screen.getByRole("link", { name: "test-judge" })).toHaveAttribute("href", "#/settings/benchmark");
  });

  it("holds a chat model back when the judge is picked but its server or model is gone from Settings", async () => {
    mock({ setup: makeSetup({ judge_ready: false, judge_server: "gone" }) });
    await renderPage(["new"]);
    const user = userEvent.setup();
    expect(screen.getByText("The judge is not available")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "open settings" })).toHaveAttribute("href", "#/settings/benchmark");
    await user.click(await screen.findByRole("checkbox", { name: "test-large" }));
    expect(screen.getByRole("button", { name: "start run" })).toBeDisabled();
  });
});

describe("the pause note of a run over two servers", () => {
  it("says the app is paused when one of the picked servers pauses it, naming only that one", async () => {
    const backends = makeBackends();
    backends.items.push({ server: "cloud", base_url: "http://cloud.test/v1", used_by: ["Summaries"], models: ["test-cloud"], error: null, pause_during_benchmarks: false });
    mock({ backends });
    await renderPage(["new"]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "test-cloud" }));
    await user.click(screen.getByRole("checkbox", { name: "test-large" }));
    const note = screen.getByText(/The app is paused while this run goes/);
    expect(note).toHaveTextContent("(gpu has “pause the app during benchmarks” on)");
    expect(note).not.toHaveTextContent("cloud has");
    expect(screen.queryByText(/The app goes on while this run goes/)).not.toBeInTheDocument();
  });
});

describe("the refusal of results with nothing in common", () => {
  it("is a notice for the code NOTHING_SHARED, in the words of its message", async () => {
    mock();
    const message = "There is nothing to compare: no scenario was played by all of a and b.";
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ detail: { code: "NOTHING_SHARED", message } }, { status: 400 })));
    await renderPage([COMPARE, "11,42"]);
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("These results cannot be compared");
    expect(notice).toHaveTextContent(message);
  });

  it("is an error for any other 400, a proxy's or another refusal", async () => {
    mock();
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ detail: { code: "SOMETHING_ELSE", message: "no" } }, { status: 400 })));
    await renderPage([COMPARE, "11,42"]);
    await waitFor(() => expect(screen.queryByText("Loading…")).not.toBeInTheDocument());
    await screen.findByText(/HTTP 400/);
    expect(screen.queryByText("These results cannot be compared")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("a result of a server that was renamed or deleted", () => {
  it("shows the address and no link, where the server is no longer in Settings", async () => {
    mock();
    const c = makeComparison();
    c.results[1] = { ...c.results[1], server: "old-name", base_url: "http://old-llm.test:8080/v1" };
    server.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(c)));
    await renderPage([COMPARE, "11,71"]);
    const facts = within((await screen.findByRole("heading", { name: "Results side by side" })).closest("section")!);
    const cells = within(facts.getByText("server").closest("tr")!).getAllByRole("cell");
    expect(within(cells[1]).getByRole("link", { name: "gpu" })).toBeInTheDocument();
    expect(cells[2]).toHaveTextContent("http://old-llm.test:8080/v1");
    expect(within(cells[2]).queryByRole("link")).not.toBeInTheDocument();
    expect(facts.getAllByRole("columnheader")[2]).toHaveTextContent("http://old-llm.test:8080/v1");
    expect(facts.getAllByRole("columnheader")[2]).not.toHaveTextContent("old-name");
  });
});

describe("a range and a reason keep their words together", () => {
  // the range is one piece (Text whole): never broken at its dash where its cell holds it, and inside a cell narrower than it
  // (a long range in a comparison at 390) it breaks in itself instead of standing past the cell; its unit is a word apart
  it("puts a reading's range in one piece of its own, its unit after it", async () => {
    mock({ runs: [makeAttemptsRunWithSpread()] });
    await renderPage(["7"]);
    const speed = screen.getByRole("cell", { name: "tokens/s" }).closest("tr")!;
    const cell = within(speed).getAllByRole("cell")[1];
    expect(cell.querySelector(".fd-whole")?.textContent).toBe("(38.0–47.1)");
    // nothing longer than a number is kept from breaking: only the numbers are whole, each a piece of its own
    expect([...cell.querySelectorAll(".fd-nowrap")].map((n) => n.textContent)).toEqual([cell.textContent!.split(/\s/)[0], "38.0", "47.1"]);
    expect(cell.textContent).toMatch(/ \(38\.0–47\.1\) tok\/s$/);
    const score = within(screen.getByRole("heading", { name: "Scores" }).closest("section")!).getAllByRole("cell").find((c) => /55–95/.test(c.textContent ?? ""));
    expect(score?.querySelector(".fd-whole")?.textContent).toBe("(55–95)");
  });
});
