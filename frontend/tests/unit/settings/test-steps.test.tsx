// src/components/TestSteps.tsx and the tests that use it: while a Settings test runs ("test connection", "load tools"),
// the line under its buttons names the step it is on and counts the seconds; the log under it keeps every step and
// stays after the result. Before the tools of an MCP server are loaded, a line says how many are on.
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Json, JsonObject, JsonSchema, TestStep } from "../../../src/api";
import { ObjectFields, type FormContext } from "../../../src/components/SchemaForm";
import { TestLog, TestRunning } from "../../../src/components/TestSteps";
import { SettingsPage } from "../../../src/pages/Settings";
import { liveStream } from "../../mocks/fixtures/chat";
import { llmTestOk, llmTestSteps, makeSettingsDoc, testStream } from "../../mocks/fixtures/settings";
import { server } from "../../mocks/server";

const str = (): JsonSchema => ({ type: "string" });
const STEPS: TestStep[] = [
  { t: 0, text: "Telegram getMe: sent, waiting for the answer" },
  { t: 0.31, text: "Telegram getMe: HTTP 200 in 310 ms" },
];
/** The text of the log under `scope`: its lines as written, spaces kept. */
const logText = (scope: HTMLElement) =>
  [...scope.querySelectorAll("details")].find((d) => d.querySelector("summary")?.textContent?.startsWith("log"))?.querySelector("pre")?.textContent;

describe("TestRunning", () => {
  afterEach(() => vi.useRealTimers());

  it("counts the seconds since the start beside its label, and names the last step", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const started = Date.now() / 1000;
    const { container, rerender } = render(<TestRunning label="loading…" steps={[]} started={started} />);
    expect(container).toHaveTextContent("loading… 0 s");
    act(() => vi.advanceTimersByTime(3_000));
    expect(container).toHaveTextContent("loading… 3 s");
    // the seconds are not read out: they change every second
    expect(screen.getByText("3 s")).toHaveAttribute("aria-hidden", "true");
    rerender(<TestRunning label="loading…" steps={STEPS} started={started} />);
    expect(screen.getByText("Telegram getMe: HTTP 200 in 310 ms")).toBeInTheDocument();
    expect(screen.queryByText("Telegram getMe: sent, waiting for the answer")).not.toBeInTheDocument();
  });
});

describe("TestLog", () => {
  it("is nothing without steps", () => {
    const { container } = render(<TestLog steps={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists every step with its time, open until it is closed", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<TestLog steps={STEPS.slice(0, 1)} />);
    expect(screen.getByText("1 step")).toBeInTheDocument();
    rerender(<TestLog steps={STEPS} />);
    expect(screen.getByText("2 steps")).toBeInTheDocument();
    const log = screen.getByRole("group");
    expect(log).toHaveAttribute("open");
    expect(logText(container)).toBe("+0.0 s  Telegram getMe: sent, waiting for the answer\n+0.3 s  Telegram getMe: HTTP 200 in 310 ms");
    await user.click(screen.getByText("log"));
    expect(log).not.toHaveAttribute("open");
    rerender(<TestLog steps={[...STEPS, { t: 1, text: "more" }]} />);
    expect(screen.getByRole("group")).not.toHaveAttribute("open");
  });
});

// ---- in a form: the connection test of a group, and the tools of an MCP server

function Harness({ schema, initial, ctx }: { schema: JsonSchema; initial: Json; ctx: FormContext }) {
  const [value, setValue] = useState<Json>(initial);
  return <ObjectFields schema={schema} value={value} path="" ctx={ctx} onChange={setValue} />;
}

function setup(properties: Record<string, JsonSchema>, initial: JsonObject, groups: FormContext["groups"]) {
  const ctx: FormContext = { defs: {}, errors: {}, groups };
  render(<Harness schema={{ type: "object", properties }} initial={initial} ctx={ctx} />);
  return userEvent.setup();
}

describe("a connection test followed as it runs", () => {
  const conn = { type: "object", properties: { api_url: str() }, test: "telegram" } as JsonSchema;
  const GROUPS = { conn: [{ title: "Connection", fields: ["api_url"], test: true }] };
  const group = () => screen.getByRole("region", { name: "Connection" });
  let live: ReturnType<typeof liveStream>;
  beforeEach(() => {
    live = liveStream();
    server.use(http.post("/api/settings/test/:kind", () => live.response()));
  });

  it("shows each step as it comes, then the result with the log of every step", async () => {
    const user = setup({ conn }, { conn: { api_url: "http://bot.test" } }, GROUPS);
    await user.click(screen.getByRole("button", { name: "test connection" }));
    live.send("log", STEPS[0]);
    expect(await within(group()).findByText(STEPS[0].text, { selector: ".fd-testline-step" })).toBeInTheDocument();
    expect(group()).toHaveTextContent(/testing… \d+ s/);
    live.send("log", STEPS[1]);
    expect(await within(group()).findByText(STEPS[1].text, { selector: ".fd-testline-step" })).toBeInTheDocument();
    expect(within(group()).getByText("2 steps")).toBeInTheDocument();

    live.send("done", { ok: true, message: "Bot is reachable.", details: {} });
    live.close();
    expect(await within(group()).findByText("Bot is reachable.")).toBeInTheDocument();
    expect(group()).not.toHaveTextContent(/testing…/);
    expect(logText(group())).toBe("+0.0 s  Telegram getMe: sent, waiting for the answer\n+0.3 s  Telegram getMe: HTTP 200 in 310 ms");
    // the log is not inside the part that is read out
    expect(within(group()).getByRole("status")).not.toHaveTextContent("Telegram getMe");

    // an edit makes the result and its log stale
    await user.type(screen.getByLabelText(/^api url/), "x");
    expect(within(group()).queryByRole("group")).not.toBeInTheDocument();
    expect(within(group()).queryByText("Bot is reachable.")).not.toBeInTheDocument();
  });

  it("a failed test keeps its log beside the error", async () => {
    const user = setup({ conn }, { conn: { api_url: "http://bot.test" } }, GROUPS);
    await user.click(screen.getByRole("button", { name: "test connection" }));
    live.send("log", STEPS[0]);
    live.send("failed", { status: 422, detail: "Unknown chat." });
    live.close();
    expect(await within(group()).findByText("The test could not run: Unknown chat.")).toBeInTheDocument();
    expect(within(group()).getByText("1 step")).toBeInTheDocument();
  });

  it("ignores the steps of a test an edit made stale", async () => {
    const user = setup({ conn }, { conn: { api_url: "http://bot.test" } }, GROUPS);
    await user.click(screen.getByRole("button", { name: "test connection" }));
    live.send("log", STEPS[0]);
    await within(group()).findByText("1 step");
    await user.type(screen.getByLabelText(/^api url/), "x");
    live.send("log", STEPS[1]);
    live.send("done", { ok: true, message: "Bot is reachable.", details: {} });
    live.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(within(group()).queryByText(/steps?$/)).not.toBeInTheDocument();
    expect(within(group()).queryByText("Bot is reachable.")).not.toBeInTheDocument();
  });
});

describe("the tools of an MCP server before they are loaded", () => {
  const list = {
    type: "array",
    items: {
      type: "object",
      properties: {
        name: str(),
        tool_filter: { type: "array", items: str() },
        tool_overrides: { type: "array", items: { type: "object", properties: { name: str(), policy: str(), kind: str() } } },
      },
    },
    test: "mcp",
  } as JsonSchema;
  const GROUPS = {
    "servers.*": [
      { title: "Connection", fields: ["name"], test: true },
      { title: "Tools", fields: [], tools: true },
    ],
  };
  const open = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "home", expanded: false }));
  const tools = () => screen.getByRole("region", { name: "Tools" });

  it("says how many are on and how many have a setting of their own", async () => {
    const user = setup({ servers: list }, { servers: [{ name: "home", tool_filter: ["list_things", "change_thing"], tool_overrides: [{ name: "change_thing", policy: "auto", kind: "auto" }] }] }, GROUPS);
    await open(user);
    expect(within(tools()).getByText("2 tools on")).toBeInTheDocument();
    expect(within(tools()).getByText("1 with a setting of its own. Load tools to see and change them.")).toBeInTheDocument();
  });

  it("says when none is on, and gives way to the picker once they are loaded", async () => {
    server.use(
      http.post("/api/settings/test/mcp", () =>
        HttpResponse.json({ ok: true, message: "Connected: 1 tool.", details: { tools: [{ name: "list_things", title: null, description: "List.", read_only: true }] } }),
      ),
    );
    const user = setup({ servers: list }, { servers: [{ name: "home", tool_filter: [], tool_overrides: [] }] }, GROUPS);
    await open(user);
    expect(within(tools()).getByText("no tool on")).toBeInTheDocument();
    expect(within(tools()).getByText("Load tools to choose them.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "load tools" }));
    expect(await within(tools()).findByText("0 of 1 tools on")).toBeInTheDocument();
    expect(within(tools()).queryByText("no tool on")).not.toBeInTheDocument();
  });

  it("counts one tool and several settings in their own words", async () => {
    const user = setup(
      { servers: list },
      { servers: [{ name: "home", tool_filter: ["list_things"], tool_overrides: [{ name: "a", policy: "auto", kind: "auto" }, { name: "b", policy: "auto", kind: "auto" }] }] },
      GROUPS,
    );
    await open(user);
    expect(within(tools()).getByText("1 tool on")).toBeInTheDocument();
    expect(within(tools()).getByText("2 with a setting of their own. Load tools to see and change them.")).toBeInTheDocument();
  });
});

// ---- on the Settings page

async function openPage(hash: string, heading: string) {
  history.replaceState(null, "", hash);
  server.use(http.get("/api/settings", () => HttpResponse.json(makeSettingsDoc())));
  const user = userEvent.setup();
  render(<SettingsPage />);
  await screen.findByRole("heading", { name: heading });
  return user;
}

describe("the Settings page", () => {
  beforeEach(() => vi.stubGlobal("scrollTo", vi.fn()));
  afterEach(() => {
    history.replaceState(null, "", "#");
    vi.unstubAllGlobals();
  });

  it("has no typed fields for the tools of an MCP server: the picker sets them", async () => {
    const user = await openPage("#/settings/mcp", "MCP servers");
    await user.click(screen.getByRole("button", { name: "test-server", expanded: false }));
    const group = screen.getAllByRole("region", { name: "Tools" })[0];
    expect(within(group).queryByLabelText(/^tool filter/)).not.toBeInTheDocument();
    expect(within(group).queryByLabelText(/^tool overrides/)).not.toBeInTheDocument();
    expect(within(group).getByLabelText(/^default policy/)).toBeInTheDocument();
    expect(within(group).getByText("1 tool on")).toBeInTheDocument();
  });

  it("follows the model test as it runs and keeps its log under the result", async () => {
    server.use(http.post("/api/settings/test-llm", () => testStream(llmTestSteps, { done: llmTestOk })));
    const user = await openPage("#/settings/llm", "Main model");
    await user.click(screen.getByRole("button", { name: "test connection" }));
    const group = screen.getByRole("region", { name: "Test connection" });
    expect(await within(group).findByText(/^Model replied/)).toBeInTheDocument();
    expect(within(group).getByText("6 steps")).toBeInTheDocument();
    expect(logText(group)).toContain("+1.4 s  The model called bash");
  });

  // lane 6 review: the main model's log named llm.example:8080 and test-model while the form showed gpu and test-main,
  // and an LLM server's log was an MCP server's ("mcp.example:8080 … It listed 2 tools"): the mocked test logs follow
  // what the form sends, as the backend's do
  it("logs the model test of the server and the model the form names", async () => {
    const user = await openPage("#/settings/llm", "Main model");
    await user.click(screen.getByRole("button", { name: "test connection" }));
    const group = screen.getByRole("region", { name: "Test connection" });
    expect(await within(group).findByText(/^Model replied/)).toBeInTheDocument();
    expect(logText(group)).toContain("Asking llm.test:11434 for its models");
    // the step the backend adds once the server listed its models (llm/check.py): the count, and whether the model is among them
    expect(logText(group)).toContain("It lists 4 models, test-main among them");
    expect(logText(group)).toContain("Asking test-main to run `echo check-ab12cd` with the bash tool");
  });

  it("logs an LLM server's test as the GET of its models at its own address, with no MCP step", async () => {
    const user = await openPage("#/settings/servers/gpu", "LLM servers");
    const models = screen.getByRole("region", { name: "Models" });
    await user.click(within(models).getByRole("button", { name: "list models" }));
    expect(await within(models).findByText("4 listed by gpu.")).toBeInTheDocument();
    // the log stands in the server's group with its test connection button
    const group = screen.getByRole("button", { name: "test connection" }).closest("section")!;
    expect(logText(group)).toContain("GET http://llm.test:11434/v1/models");
    expect(logText(group)).not.toMatch(/mcp|tools/i);
  });
});
