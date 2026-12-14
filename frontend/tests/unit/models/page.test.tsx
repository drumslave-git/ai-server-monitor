// The Models page: a row per server and model with its purposes under it (calls, tokens, cache reuse, speed, first token,
// errors, the calls and errors linking to the call log), the period picked in the address, a chart of speed per model, and
// the empty and failed answers.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelsPage } from "../../../src/pages/Models";
import { makeModelStats, modelStatsOf, totals } from "../../mocks/fixtures/models";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();

beforeEach(() => {
  window.location.hash = "#/models";
});

afterEach(() => {
  cleanup();
  installFakeEventSource();
  window.location.hash = "";
});

const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
// A model's group row, found by its fold button (the chart's legend names the model too).
const modelRow = async (name: string) => (await screen.findByRole("button", { name })).closest("tr") as HTMLElement;

describe("the Models page", () => {
  it("has a row per server and model, its purposes under it, with the numbers of the period", async () => {
    render(<ModelsPage />);
    const model = await modelRow("rig-one · test-main");
    expect(model.className).toContain("fd-group");
    expect(within(model).getByRole("link", { name: "14" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one&model=test-main");
    expect(within(model).getByText("52,000 → 3,100")).toBeTruthy();
    // the thinking tokens of the calls whose server reported them: the model's are its purposes' 300 + 300 (lane 6 review)
    expect(within(model).getByText("600")).toBeTruthy();
    // its cache reuse, speed and first token are those of all its calls: 24,000 cached of 34,000; 9 calls at 41.5 and 3 at 30.2
    expect(within(model).getByText("70.6 %")).toBeTruthy();
    expect(within(model).getByText("38.7")).toBeTruthy();
    expect(within(model).getByText("465 ms")).toBeTruthy();
    expect(within(model).getByRole("link", { name: "2" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one&model=test-main&status=error");

    const chat = row("Chat");
    expect(within(chat).getByRole("link", { name: "9" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one&model=test-main&purpose=chat");
    expect(within(chat).getByText("36,000 → 2,400")).toBeTruthy();
    expect(within(chat).getAllByText("300")).toHaveLength(1);
    expect(within(chat).getByText("0")).toBeTruthy();
    const job = row("Job");
    expect(within(job).getByText("16,000 → 700")).toBeTruthy();
    expect(within(job).getByText("50 %")).toBeTruthy();
    expect(within(job).getByText("30.2")).toBeTruthy();
    expect(within(job).getByText("600 ms")).toBeTruthy();
    expect(within(job).getByRole("link", { name: "2" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one&model=test-main&purpose=job&status=error");
  });

  it("says in whole sentences what the numbers count (lane 6 review: the intro read cut at 390)", async () => {
    render(<ModelsPage />);
    await modelRow("rig-one · test-main");
    expect(
      screen.getByText(
        "tokens count the calls whose server reported them (thinking: the reply tokens spent thinking); speed and first token come from the calls that finished",
      ),
    ).toBeTruthy();
  });

  it("links the server and the model of a row's name to their calls, beside the button that folds the row (v0.22.0 review)", async () => {
    render(<ModelsPage />);
    const toggle = await screen.findByRole("button", { name: "rig-one · test-main" });
    const model = toggle.closest("tr") as HTMLElement;
    // a link cannot stand in a button: the button is the chevron, named by the name that stands after it
    expect(toggle.querySelector("a")).toBeNull();
    const head = within(model).getByRole("heading", { level: 3 });
    expect(within(head).getByRole("link", { name: "rig-one" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one");
    expect(within(head).getByRole("link", { name: "test-main" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one&model=test-main");
    // calls from before servers were recorded have no server to open: the model's link names the model only
    const old = (await screen.findByRole("button", { name: "no server recorded · old-small" })).closest("tr") as HTMLElement;
    const oldHead = within(old).getByRole("heading", { level: 3 });
    expect(within(oldHead).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["old-small", "#/logs/llm?model=old-small"]]);
  });

  it("stands every number at the right under its column's name, and has the model's totals as its group's facts", async () => {
    render(<ModelsPage />);
    const model = await modelRow("rig-one · test-main");
    // stacked on a phone, the group row of facts stands as a record does, each total under its column's name
    expect(model.className).toContain("fd-group-facts");
    for (const tr of [model, row("Chat")]) {
      const [name, ...numbers] = [...tr.children];
      expect(name.className).not.toContain("fd-right");
      expect(numbers).toHaveLength(7);
      for (const td of numbers) expect(td.className).toContain("fd-right");
    }
  });

  it("gives the room to the names where the table is tight: its number columns are as wide as what they hold (lane 6 shots)", async () => {
    render(<ModelsPage />);
    const model = await modelRow("rig-one · test-main");
    const table = model.closest("table") as HTMLElement;
    // the names' column grows, so the table lists its rooms, and each figure's column says it holds a number: the kit.css
    // rule below applies to every one of them
    expect(table.dataset.rooms).toBe("14 10 10 10 10 10 10 10");
    const heads = [...table.querySelectorAll("thead th")];
    expect(heads[0].className).toContain("fd-th-grow");
    for (const th of heads.slice(1)) expect(th.className).toContain("fd-th-number");
    // the long column names break between their words where the table is tight, the short ones are one word
    const wraps = heads.slice(1).map((th) => th.classList.contains("fd-th-wrap"));
    expect(wraps).toEqual([false, true, false, true, false, true, false]);
    // at 1280 the seven figures at the number measure (10rem each) left a model's name 160px and it broke after "test-"
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    expect(kit).toContain(".fd-table-wrap[data-tight]:not([data-crowded]) > .fd-table[data-rooms] th.fd-th-number { width: auto; min-width: 0; }");
  });

  it("names calls from before servers were recorded, and shows a dash for what their server did not report", async () => {
    render(<ModelsPage />);
    const old = await modelRow("no server recorded · old-small");
    expect(within(old).getAllByText("—")).toHaveLength(5);
    expect(within(old).getByText("0")).toBeTruthy();
    // their calls have no server to filter by: the link names the model only
    expect(within(old).getByRole("link", { name: "3" }).getAttribute("href")).toBe("#/logs/llm?model=old-small");
  });

  it("links a model that two servers serve to the calls of each server", async () => {
    server.use(
      http.get("/api/models/stats", () => {
        const stats = makeModelStats();
        const other = { server: "rig-two", model: "test-main", total: totals({ calls: 4, errors: 1 }), purposes: [{ purpose: "test", ...totals({ calls: 4, errors: 1 }) }] };
        return HttpResponse.json({ ...stats, models: [stats.models[0], other] });
      }),
    );
    render(<ModelsPage />);
    const one = await modelRow("rig-one · test-main");
    const two = await modelRow("rig-two · test-main");
    expect(within(one).getByRole("link", { name: "14" }).getAttribute("href")).toBe("#/logs/llm?server=rig-one&model=test-main");
    expect(within(two).getByRole("link", { name: "4" }).getAttribute("href")).toBe("#/logs/llm?server=rig-two&model=test-main");
    expect(within(two).getByRole("link", { name: "1" }).getAttribute("href")).toBe("#/logs/llm?server=rig-two&model=test-main&status=error");
    const test = row("Connection test");
    expect(within(test).getByRole("link", { name: "4" }).getAttribute("href")).toBe("#/logs/llm?server=rig-two&model=test-main&purpose=test");
  });

  it("folds a model's purposes under its row and opens them again", async () => {
    const user = userEvent.setup();
    render(<ModelsPage />);
    const toggle = await screen.findByRole("button", { name: "rig-one · test-main" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(row("Chat").getAttribute("aria-hidden")).toBe("true");
    await user.click(toggle);
    expect(row("Chat").getAttribute("aria-hidden")).toBeNull();
  });

  it("asks for the period picked, which the address keeps", async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    server.use(
      http.get("/api/models/stats", ({ request }) => {
        const period = new URL(request.url).searchParams.get("period")!;
        asked.push(period);
        return HttpResponse.json(modelStatsOf(period as "24h"));
      }),
    );
    render(<ModelsPage />);
    await modelRow("rig-one · test-main");
    expect(asked).toEqual(["24h"]);
    expect(within(row("Chat")).getByRole("link", { name: "9" })).toBeTruthy();
    const picker = screen.getByRole("radiogroup", { name: "Period" });
    expect(within(picker).getAllByRole("radio").map((r) => r.textContent)).toEqual(["24 h", "7 days", "30 days", "all"]);
    await user.click(within(picker).getByRole("radio", { name: "7 days" }));
    await waitFor(() => expect(asked).toContain("7d"));
    expect(window.location.hash).toBe("#/models?period=7d");
    // the totals are those of the period asked for (the mock answers 7 times the calls of the 24 hours)
    await waitFor(() => expect(within(row("Chat")).getByRole("link", { name: "63" })).toBeTruthy());
    await user.click(within(picker).getByRole("radio", { name: "24 h" }));
    await waitFor(() => expect(window.location.hash).toBe("#/models"));
  });

  it("opens on the period in the address, and takes an unknown one for 24 hours", async () => {
    const asked: string[] = [];
    server.use(
      http.get("/api/models/stats", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("period")!);
        return HttpResponse.json(makeModelStats());
      }),
    );
    window.location.hash = "#/models?period=all";
    render(<ModelsPage />);
    await modelRow("rig-one · test-main");
    expect(asked).toEqual(["all"]);
    expect(screen.getByRole("radio", { name: "all" }).getAttribute("aria-checked")).toBe("true");
    cleanup();
    window.location.hash = "#/models?period=year";
    render(<ModelsPage />);
    await modelRow("rig-one · test-main");
    expect(asked.at(-1)).toBe("24h");
  });

  it("draws the speed of each model that finished a call, hour by hour", async () => {
    render(<ModelsPage />);
    expect(await screen.findByRole("img", { name: "rig-one · test-main (tok/s): 3 readings" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /old-small/ })).toBeNull();
  });

  it("says when no call finished with a first token, and when the period had no calls", async () => {
    server.use(
      http.get("/api/models/stats", () => {
        const stats = makeModelStats();
        return HttpResponse.json({ ...stats, models: stats.models.slice(1), speed: stats.speed.slice(3) });
      }),
    );
    render(<ModelsPage />);
    expect(await screen.findByText("No call finished with a first token in this period.")).toBeTruthy();
    cleanup();
    server.use(http.get("/api/models/stats", () => HttpResponse.json(makeModelStats({ models: [], speed: [] }))));
    render(<ModelsPage />);
    expect(await screen.findByText("No LLM calls in this period.")).toBeTruthy();
  });

  it("shows a failed answer", async () => {
    server.use(http.get("/api/models/stats", () => HttpResponse.json({ detail: "database is locked" }, { status: 500 })));
    render(<ModelsPage />);
    expect(await screen.findByText(/database is locked/)).toBeTruthy();
  });

  it("asks again when a call is logged", async () => {
    let loads = 0;
    server.use(
      http.get("/api/models/stats", () => {
        loads += 1;
        return HttpResponse.json(makeModelStats());
      }),
    );
    render(<ModelsPage />);
    await modelRow("rig-one · test-main");
    const before = loads;
    act(() => FakeEventSource.current().emit("llm.call", { id: 1 }));
    await waitFor(() => expect(loads).toBeGreaterThan(before));
  });
});
