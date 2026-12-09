import { render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { McpToolsPage } from "../../../src/pages/McpTools";
import { type McpPage, mcpPage } from "../../mocks/fixtures/mcp";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { toolsAnswered, watchGets, type GetSpy } from "../tools-answer";

export const OPENED_KEY = "asm.mcp-tools.opened";
const UNSORTED = "(not sorted)";

let current: McpPage = mcpPage(); // what the last mockApi started from: its domains' names, for openAll
let getSpy: GetSpy; // calls through: only to see when the page has been answered

/** Every test starts with an empty browser storage and a <dialog> that behaves like a browser's. */
export function setupBrowser() {
  let dialogs: ReturnType<typeof installDialogBehaviour>;
  beforeEach(() => {
    getSpy = watchGets();
    localStorage.clear();
    dialogs = installDialogBehaviour();
  });
  afterEach(() => {
    dialogs.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}

export type Seen = { method: string; path: string; body: unknown };

/** The page is answered from `current.page` (change it to change what the next load shows); every request the
 *  page sends is recorded in `seen` (method, raw path, JSON body). The write calls answer with success. */
export function mockApi(initial: McpPage = mcpPage()) {
  current = initial;
  const state = { page: initial, seen: [] as Seen[], loads: 0 };
  const record = async (request: Request) => {
    const url = new URL(request.url);
    const text = await request.text();
    const body = text ? JSON.parse(text) : undefined;
    state.seen.push({ method: request.method, path: url.pathname, body });
    return body;
  };
  server.use(
    http.get("/api/mcp/tools", () => {
      state.loads += 1;
      return HttpResponse.json(state.page);
    }),
    http.post("/api/mcp/tools/switch", async ({ request }) => {
      await record(request);
      return HttpResponse.json(state.page);
    }),
    http.patch("/api/mcp/tools/*", async ({ request }) => {
      await record(request);
      return HttpResponse.json(state.page.tools[0]);
    }),
    http.post("/api/mcp/domains", async ({ request }) => {
      const body = (await record(request)) as { name: string; description: string };
      return HttpResponse.json({ id: 9, name: body.name, description: body.description, set_by: "owner", tools: 0, used_by: [] }, { status: 201 });
    }),
    http.put("/api/mcp/domains/:id", async ({ request, params }) => {
      const body = (await record(request)) as { name: string; description: string };
      return HttpResponse.json({ id: Number(params.id), name: body.name, description: body.description, set_by: "owner", tools: 0, used_by: [] });
    }),
    http.delete("/api/mcp/domains/:id", async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/mcp/sort", async ({ request }) => {
      await record(request);
      return HttpResponse.json({ sorted: 2, error: null, unreachable: {} });
    }),
  );
  return state;
}

/** Every section (each domain and "Not sorted") remembered as opened, as if the owner had opened them all. Sections start
 *  closed, so a test about what is inside them opens them first (renderLoaded does, unless told `collapsed`). */
export function openAll() {
  localStorage.setItem(OPENED_KEY, JSON.stringify([UNSORTED, ...current.domains.map((d) => d.name)]));
}

/** The page, rendered and loaded (its heading and the tool list are there). Every section is open, unless the test
 *  stored its own opened sections or asks for `collapsed` (the state a new visitor sees: the heads only). */
export async function renderLoaded({ collapsed }: { collapsed?: boolean } = {}) {
  if (!collapsed && localStorage.getItem(OPENED_KEY) === null) openAll();
  const view = render(<McpToolsPage />);
  await screen.findAllByRole("heading", { level: 3 });
  return view;
}

/** A domain (or "Not sorted") by its title: its rows of the tools table, the heading row and its tools under it (one tbody). */
export function panel(title: string) {
  const rows = screen.getByRole("heading", { level: 3, name: title }).closest("tbody");
  if (!rows) throw new Error(`no domain ${title}`);
  return within(rows);
}

/** The heading row of a domain (or "Not sorted"): its bulk buttons, its name and counts, its description, its rename button. */
export function groupRow(title: string) {
  const tr = screen.getByRole("heading", { level: 3, name: title }).closest("tr");
  if (!tr) throw new Error(`no domain ${title}`);
  return tr;
}

/** The table row of a tool, by the name the model sees (server_tool). */
export function row(name: string) {
  const tr = screen.getByRole("switch", { name: `${name} on` }).closest("tr");
  if (!tr) throw new Error(`no row ${name}`);
  return within(tr);
}

/** The button in a domain's heading row that opens and closes it (its title). */
export const header = (title: string) => screen.getByRole("heading", { level: 3, name: title }).querySelector("button")!;

/** The (method, path, body) of what the page sent, without the GETs. */
export const writes = (seen: Seen[]) => seen.map((s) => `${s.method} ${s.path}`);

/** Waits for the `n`-th load of the page: the request is answered and the page has taken the answer. */
export const waitForLoads = async (state: { loads: number }, n: number) => {
  await waitFor(() => expect(state.loads).toBe(n));
  await toolsAnswered(getSpy, n);
};
