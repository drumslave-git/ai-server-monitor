// The Rules page (`#/rules`): the rules with their last firing, the switch that turns one on or off, the check and rule
// filters in the address, the firings; and a rule's editor (`#/rules/new`, `#/rules/<id>`): create, save, discard,
// delete, the test on the newest run, the fields that are wrong, the MCP selects, and the draft the chat hands over.
import { EditorView } from "@codemirror/view";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RulesPage } from "../../../src/pages/Rules";
import { pendingRule, setPendingRule } from "../../../src/rules";
import { makeJob, makeRun, nowSeconds } from "../../mocks/fixtures/dashboard";
import { RESTART_SCHEMA, makeServer, makeTool, mcpPage } from "../../mocks/fixtures/mcp";
import { firingsList, ruleTestAnswer, rulesList } from "../../mocks/fixtures/rules";
import { server } from "../../mocks/server";
import { capture } from "../jobs/support";
import { installDialogBehaviour } from "../kit/part1-support";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
afterEach(async () => {
  await settle();
  // a poll clock a failed test left behind
  vi.restoreAllMocks();
  dialogs.remove();
  setPendingRule(null);
  history.replaceState(null, "", "#/");
});

/** The page at `hash`, with the params the app's router would hand it. */
function open(hash = "#/rules") {
  history.replaceState(null, "", hash);
  const path = hash.replace(/^#\/rules\/?/, "").split("?")[0];
  return render(<RulesPage params={path ? path.split("/") : []} />);
}

/** The code editor named `name` (jsdom cannot type into CodeMirror; its own change is what typing makes). */
const editorView = (name: string | RegExp) => EditorView.findFromDOM(screen.getByRole("textbox", { name }))!;
const editorText = (name: string | RegExp) => editorView(name).state.doc.toString();
function setEditor(name: string | RegExp, text: string) {
  const view = editorView(name);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}

/** The editor's 60 s poll of its rule, fired on demand: setInterval is watched and its 60 s callbacks kept; every timer
 *  still runs as it would (the page's other waits stay real). */
function installPollClock() {
  const real = globalThis.setInterval;
  const polls: (() => void)[] = [];
  const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number) => {
    if (ms === 60_000) polls.push(fn);
    return real(fn, ms);
  }) as typeof globalThis.setInterval);
  return { fire: () => polls.forEach((poll) => poll()), restore: () => spy.mockRestore() };
}

/** The chip of the filter `label` in the page head. */
const chip = (label: string) => screen.getByRole("button", { name: `Clear the ${label} filter` }).closest(".fd-chip");

/** The row of the rules table (or of the firings) that names `text`. */
const row = (text: string | RegExp, table: "Rules" | "Firings" = "Rules") => {
  const panel = screen.getByRole("heading", { level: 2, name: table }).closest("section")!;
  return within(panel).getByText(text).closest("tr")!;
};

describe("the list", () => {
  it("shows every rule: on or off, its check, when, then, and its last firing", async () => {
    open();
    expect(await screen.findByRole("link", { name: "Battery low and discharging" })).toHaveAttribute("href", "#/rules/1");
    const battery = row("Battery low and discharging");
    expect(within(battery).getByRole("switch", { name: "Battery low and discharging enabled" })).toHaveAttribute("aria-checked", "true");
    // one condition a line, as the actions
    expect(within(battery).getByText("battery < 50")).toBeInTheDocument();
    expect(within(battery).getByText("and status text contains “discharging”")).toBeInTheDocument();
    expect(within(battery).getByText("Telegram message: {check}: battery at {perf.battery} %, discharging")).toBeInTheDocument();
    expect(within(battery).getByRole("link", { name: /done/ })).toHaveAttribute("href", "#/rules?rule=1");
    expect(await within(battery).findByRole("link", { name: /Disk usage/ })).toHaveAttribute("href", "#/jobs/test%3Adisk");

    const command = row("Stop a restarting container");
    expect(within(command).getByText("restarts >= 10")).toBeInTheDocument();
    expect(within(command).getByRole("link", { name: /failed/ })).toBeInTheDocument();

    const off = row("Remove stalled downloads");
    expect(within(off).getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(within(off).getByText("never")).toBeInTheDocument();
    expect(within(off).getByText("MCP tool call: test-main · restart_service")).toBeInTheDocument();

    const pause = row("Pause the LLM on battery");
    expect(within(pause).getByText("status is warning or critical")).toBeInTheDocument();
    expect(within(pause).getByText("pause the LLM")).toBeInTheDocument();
    expect(within(pause).getByRole("link", { name: /running/ })).toBeInTheDocument();
    expect(screen.getByText("4 rules")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "new rule" })).toHaveAttribute("href", "#/rules/new");
    // the short facts first, the two texts last (a table's text column stands last, and takes the room that is left)
    const panel = screen.getByRole("heading", { level: 2, name: "Rules" }).closest("section")!;
    expect(within(panel).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["on", "rule", "check", "last firing", "when", "then"]);
  });

  it("says an action that was skipped, and why: the rule was switched off after it fired", async () => {
    const firing = firingsList()[0];
    server.use(
      http.get("/api/rules/firings", () =>
        HttpResponse.json({
          firings: [{ ...firing, status: "ok", results: [{ kind: "telegram", status: "skipped", detail: "skipped: the rule was switched off", action_id: null }] }],
        }),
      ),
    );
    open();
    await screen.findByText("1 firing");
    const panel = screen.getByRole("heading", { level: 2, name: "Firings" }).closest("section")!;
    expect(within(panel).getAllByRole("row")[1]).toHaveTextContent(/skipped.*Telegram message.*skipped: the rule was switched off/);
  });

  it("lists the firings newest first, with the run and how each action went", async () => {
    open();
    await screen.findByText("4 firings");
    const panel = screen.getByRole("heading", { level: 2, name: "Firings" }).closest("section")!;
    const rows = within(panel).getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getAllByRole("link")[0].textContent)).toEqual([
      "Pause the LLM on battery",
      "Battery low and discharging",
      "Stop a restarting container",
      "Battery low and discharging",
    ]);
    expect(rows[0]).toHaveTextContent(/running/);
    expect(rows[0]).toHaveTextContent(/done.*pause the LLM/);
    expect(rows[0]).toHaveTextContent(/waiting.*Telegram message/);
    expect(rows[2]).toHaveTextContent(/failed.*host command.*exit 1: No such container/);
    expect(rows[3]).toHaveTextContent(/dry run.*Telegram message.*dry run: nothing sent/);
    expect(within(rows[2]).getByRole("link", { name: "#32" })).toHaveAttribute("href", "#/jobs/test%3Aservices/runs/32");
  });

  it("turns a rule on with its switch and reads the list again", async () => {
    const user = userEvent.setup();
    const seen = capture("patch", "/api/rules/:id", () => HttpResponse.json({ ...rulesList()[2], enabled: true }));
    let reads = 0;
    server.use(
      http.get("/api/rules", () => {
        reads += 1;
        return HttpResponse.json({ rules: rulesList() });
      }),
    );
    open();
    await user.click(await screen.findByRole("switch", { name: "Remove stalled downloads enabled" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].url.pathname).toBe("/api/rules/3");
    expect(seen[0].body).toEqual({ enabled: true });
    await waitFor(() => expect(reads).toBe(2));
  });

  it("says why a switch did nothing", async () => {
    const user = userEvent.setup();
    server.use(http.patch("/api/rules/:id", () => HttpResponse.json({ detail: "the check is gone" }, { status: 409 })));
    open();
    await user.click(await screen.findByRole("switch", { name: "Battery low and discharging enabled" }));
    expect(await screen.findByText("the check is gone")).toBeInTheDocument();
  });

  it("filters by check and by rule through the address, and clears each filter", async () => {
    const user = userEvent.setup();
    open("#/rules?check=test%3Aservices");
    expect(await screen.findByText("1 rule")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Stop a restarting container" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Battery low and discharging" })).not.toBeInTheDocument();
    expect(await screen.findByText("1 firing")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "new rule" })).toHaveAttribute("href", "#/rules/new?check=test%3Aservices");
    // the chip names the check by its name, once the checks are read
    await waitFor(() => expect(chip("check")).toHaveTextContent("Services"));
    await user.click(screen.getByRole("button", { name: "Clear the check filter" }));
    expect(location.hash).toBe("#/rules");
    expect(await screen.findByText("4 rules")).toBeInTheDocument();

    // a rule's last firing opens its firings
    await user.click(within(row("Battery low and discharging")).getByRole("link", { name: /done/ }));
    expect(location.hash).toBe("#/rules?rule=1");
    expect(await screen.findByText("2 firings")).toBeInTheDocument();
    expect(chip("rule")).toHaveTextContent("Battery low and discharging");
    await user.click(screen.getByRole("button", { name: "Clear the rule filter" }));
    expect(location.hash).toBe("#/rules");
  });

  it("names a rule filter by its number when the rule is not in the list", async () => {
    open("#/rules?rule=77");
    expect(chip("rule")).toHaveTextContent("#77");
    expect(await screen.findByText(/No firings yet/)).toBeInTheDocument();
  });

  it("says when there are no rules, and on a check that has none, and offers to write one", async () => {
    server.use(http.get("/api/rules", () => HttpResponse.json({ rules: [] })));
    const view = open();
    expect(await screen.findByText(/No rules\./)).toHaveTextContent("ask the chat to draft one");
    expect(screen.getByRole("link", { name: "Write one" })).toHaveAttribute("href", "#/rules/new");
    view.unmount();
    open("#/rules?check=test%3Afresh");
    expect(await screen.findByText(/No rule on this check/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Write one" })).toHaveAttribute("href", "#/rules/new?check=test%3Afresh");
  });

  it("says when the backend cannot be reached, and when the firings cannot be read", async () => {
    server.use(http.get("/api/rules", () => HttpResponse.error()));
    const view = open();
    expect(await screen.findByText(/Backend unreachable/)).toBeInTheDocument();
    view.unmount();
    server.use(
      http.get("/api/rules", () => HttpResponse.json({ rules: rulesList() })),
      http.get("/api/rules/firings", () => HttpResponse.json({ detail: "the firings are gone" }, { status: 500 })),
    );
    open();
    expect(await screen.findByText("the firings are gone")).toBeInTheDocument();
  });

  it("reads the rules and the firings again when a rule fires", async () => {
    let rules = 0;
    let firings = 0;
    server.use(
      http.get("/api/rules", () => {
        rules += 1;
        return HttpResponse.json({ rules: rulesList() });
      }),
      http.get("/api/rules/firings", () => {
        firings += 1;
        return HttpResponse.json({ firings: firingsList() });
      }),
    );
    open();
    await screen.findByText("4 firings");
    expect([rules, firings]).toEqual([1, 1]);
    act(() => FakeEventSource.current().emit("rule.fired", { firing_id: 14, rule_id: 1, check_slug: "test:disk", status: "running" }));
    await waitFor(() => expect([rules, firings]).toEqual([2, 2]));
  });
});

describe("a new rule", () => {
  it("starts with the check of the address and a Telegram message, and is created from the form", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules", () =>
      HttpResponse.json({ ...rulesList()[0], id: 99, name: "Battery", updated: nowSeconds() }, { status: 201 }),
    );
    open("#/rules/new?check=test%3Adisk");
    expect(await screen.findByRole("heading", { level: 1, name: "New rule" })).toBeInTheDocument();
    const check = screen.getByRole("combobox", { name: /^check/ });
    await waitFor(() => expect(check).toHaveDisplayValue("Disk usage"));
    // only checks are offered, no summary
    expect(within(check).queryByRole("option", { name: "Example daily" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "name" }), "Battery");
    await user.click(screen.getByRole("button", { name: "number" }));
    await user.type(screen.getByRole("textbox", { name: /^number \(perf label\)/ }), "battery");
    await user.selectOptions(screen.getByRole("combobox", { name: "is" }), "<=");
    await user.type(screen.getByRole("textbox", { name: /^value/ }), "50");
    await user.click(screen.getByRole("button", { name: "text" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "text of" }), "output");
    await user.selectOptions(screen.getByRole("combobox", { name: "if it" }), "not_contains");
    await user.type(screen.getByRole("textbox", { name: "text" }), "AC on");
    await user.click(screen.getByRole("button", { name: "status" }));
    await user.click(screen.getByRole("checkbox", { name: "error" }));
    await user.click(screen.getByRole("checkbox", { name: "warning" }));
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "{{check} is low");
    await user.click(screen.getByRole("switch", { name: "rule enabled" }));
    expect(screen.getByText("off: fires on nothing")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "create rule" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].body).toEqual({
      name: "Battery",
      enabled: false,
      check_slug: "test:disk",
      conditions: [
        { kind: "perf", label: "battery", op: "<=", value: 50 },
        { kind: "text", source: "output", op: "not_contains", text: "AC on" },
        { kind: "status", statuses: ["crit", "error"] },
      ],
      actions: [{ kind: "telegram", text: "{check} is low" }],
    });
    expect(location.hash).toBe("#/rules/99");
  });

  it("refuses a number condition without a number, and a rule without an action, before it sends anything", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules");
    open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    await user.type(screen.getByRole("textbox", { name: "name" }), "Bad");
    await user.click(screen.getByRole("button", { name: "number" }));
    await user.type(screen.getByRole("textbox", { name: /^number \(perf label\)/ }), "battery");
    await user.type(screen.getByRole("textbox", { name: /^value/ }), "half");
    // a field's error shows from the first save or test on: a line just added is empty, not wrong
    expect(screen.queryByText("a number")).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "low");
    await user.click(screen.getByRole("button", { name: "create rule" }));
    expect(await screen.findByText("Fix the fields marked in red first.")).toBeInTheDocument();
    // with its field: in the value's field, under the value and its remove, not under the number's label
    const error = screen.getByText("a number");
    const field = error.closest(".fd-field");
    expect(field).toContainElement(screen.getByRole("textbox", { name: /^value/ }));
    expect(field).toContainElement(screen.getByRole("button", { name: "remove the number condition" }));
    expect(field).not.toContainElement(screen.getByRole("textbox", { name: /^number \(perf label\)/ }));
    expect(screen.getByRole("textbox", { name: /^value/ })).toHaveAttribute("aria-invalid", "true");
    // the test refuses it the same way
    await user.click(screen.getByRole("button", { name: "test" }));
    expect(await screen.findAllByText("Fix the fields marked in red first.")).toHaveLength(2);
    await user.clear(screen.getByRole("textbox", { name: /^value/ }));
    await user.type(screen.getByRole("textbox", { name: /^value/ }), "50");
    await user.click(screen.getByRole("button", { name: "remove the Telegram message action" }));
    await user.click(screen.getByRole("button", { name: "create rule" }));
    expect(await screen.findByText("A rule needs at least one action.")).toBeInTheDocument();
    expect(seen).toHaveLength(0);
  });

  it("asks for at least one status, and takes every kind of action", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules", () => HttpResponse.json({ ...rulesList()[0], id: 98 }, { status: 201 }));
    open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    await user.type(screen.getByRole("textbox", { name: "name" }), "All");
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "hi");
    await user.click(screen.getByRole("button", { name: "status" }));
    await user.click(screen.getByRole("checkbox", { name: "warning" }));
    await user.click(screen.getByRole("checkbox", { name: "critical" }));
    expect(screen.queryByText("choose at least one")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "create rule" }));
    expect(await screen.findByText("choose at least one")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "remove the status condition" }));
    for (const kind of ["pause the LLM", "resume the LLM", "host command"]) await user.click(screen.getByRole("button", { name: kind }));
    // a command is asked for (a save was tried: the new line's error shows at once), and written in a bash editor
    expect(screen.getByText("a command")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "create rule" }));
    expect(await screen.findByText("a command")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "host command" }).closest(".fd-editor")).toHaveAttribute("data-language", "shell");
    // its help says where a value is safe and where it is not: a command that hands it on to another shell runs it
    expect(screen.getByText(/hands it on to another shell \(ssh, bash -c, eval, xargs sh -c\) or reads it in arithmetic/)).toBeInTheDocument();
    expect(screen.queryByText(/a value is never shell code/)).not.toBeInTheDocument();
    setEditor("host command", "x".repeat(4001));
    expect(screen.getByText("at most 4000 characters")).toBeInTheDocument();
    setEditor("host command", "docker stop app");
    await user.click(screen.getByRole("button", { name: "create rule" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].body).toMatchObject({
      conditions: [],
      actions: [{ kind: "telegram", text: "hi" }, { kind: "pause_llm" }, { kind: "resume_llm" }, { kind: "host_command", command: "docker stop app" }],
    });
  });

  it("is given up with discard: back to the rules, nothing made", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules");
    open("#/rules/new");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    expect(screen.getByRole("combobox", { name: /^check/ })).toHaveDisplayValue("choose a check");
    // with no check there is nothing to test on; a check chosen, there is
    expect(screen.getByRole("button", { name: "test" })).toBeDisabled();
    const check = screen.getByRole("combobox", { name: /^check/ });
    await waitFor(() => expect(within(check).getByRole("option", { name: "Disk usage" })).toBeInTheDocument());
    await user.selectOptions(check, within(check).getByRole("option", { name: "Disk usage" }));
    expect(check).toHaveValue("test:disk");
    expect(screen.getByRole("button", { name: "test" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "discard" }));
    expect(location.hash).toBe("#/rules");
    expect(seen).toHaveLength(0);
  });

  it("shows why the server refused it", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/rules", () => HttpResponse.json({ detail: [{ loc: ["body", "name"], msg: "String should have at most 200 characters" }] }, { status: 422 })));
    open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    await user.type(screen.getByRole("textbox", { name: "name" }), "x");
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "hi");
    await user.click(screen.getByRole("button", { name: "create rule" }));
    // a refusal that is not about a check or a name another rule has stands as the server says it, in the head's status
    const said = await screen.findByText("Name: String should have at most 200 characters");
    expect(said.closest(".fd-head-status")).not.toBeNull();
    expect(screen.getByRole("textbox", { name: "name" })).not.toHaveAttribute("aria-invalid");
  });

  it("says at the check that it was deleted, by the check's name, and that there is no such check by its slug", async () => {
    const user = userEvent.setup();
    let slug = "test:disk";
    server.use(
      http.post("/api/rules", () =>
        HttpResponse.json({ detail: [{ loc: ["body", "check_slug"], msg: `no check '${slug}'`, type: "value_error" }] }, { status: 422 }),
      ),
    );
    const view = open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    await user.type(screen.getByRole("textbox", { name: "name" }), "x");
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "hi");
    await user.click(screen.getByRole("button", { name: "create rule" }));
    const said = await screen.findByText("The check “Disk usage” was deleted: choose another.");
    const check = screen.getByRole("combobox", { name: /^check/ });
    expect(check).toHaveAttribute("aria-invalid", "true");
    expect(said.closest(".fd-field")).toBe(check.closest(".fd-field"));
    expect(document.querySelector(".fd-head-status")).toBeNull();
    // another check takes the word away
    await user.selectOptions(check, "test:solo");
    expect(screen.queryByText(/was deleted/)).not.toBeInTheDocument();
    expect(check).not.toHaveAttribute("aria-invalid");
    // a check this page never listed is named by its slug
    view.unmount();
    slug = "test:gone";
    setPendingRule({ name: "Gone", enabled: true, check_slug: "test:gone", conditions: [], actions: [{ kind: "pause_llm" }] });
    open("#/rules/new?check=test%3Agone");
    await screen.findByText(/Drafted in the chat/);
    await user.click(screen.getByRole("button", { name: "create rule" }));
    expect(await screen.findByText("There is no check test:gone: choose one.")).toBeInTheDocument();
  });

  it("says at the name that another rule has it, until the name changes", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/rules", () =>
        HttpResponse.json({ detail: [{ loc: ["body", "name"], msg: "a rule named 'x' exists", type: "value_error" }] }, { status: 409 }),
      ),
    );
    open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    const name = screen.getByRole("textbox", { name: "name" });
    await user.type(name, "x");
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "hi");
    await user.click(screen.getByRole("button", { name: "create rule" }));
    const said = await screen.findByText("Another rule has this name: choose another.");
    expect(said.closest(".fd-field")).toBe(name.closest(".fd-field"));
    expect(name).toHaveAttribute("aria-invalid", "true");
    await user.type(name, "y");
    expect(screen.queryByText("Another rule has this name: choose another.")).not.toBeInTheDocument();
    expect(name).not.toHaveAttribute("aria-invalid");
  });

  it("opens with the chat's draft once; the next new rule starts empty", async () => {
    setPendingRule({
      name: "Pause on battery",
      enabled: true,
      check_slug: "test:gone",
      conditions: [{ kind: "status", statuses: ["crit"] }],
      actions: [{ kind: "pause_llm" }],
    });
    const view = open("#/rules/new?check=test%3Agone");
    expect(await screen.findByText("Drafted in the chat: nothing is saved until you save it.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "name" })).toHaveValue("Pause on battery");
    // a check that is not in the list stands as its slug (the list is in first: before it, every check is "not in it")
    await screen.findByRole("option", { name: "Disk usage" });
    expect(screen.getByRole("combobox", { name: /^check/ })).toHaveDisplayValue("test:gone");
    expect(screen.getByRole("checkbox", { name: "critical" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "warning" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "remove the pause the LLM action" })).toBeInTheDocument();
    await waitFor(() => expect(pendingRule()).toBeNull());
    view.unmount();
    open("#/rules/new");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    expect(screen.queryByText(/Drafted in the chat/)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "name" })).toHaveValue("");
  });
});

describe("a rule that exists", () => {
  it("shows its fields and its firings, saves what changed and says so", async () => {
    const user = userEvent.setup();
    // the rule as stored: a save changes it, and the editor reads it again
    let stored = rulesList()[0];
    const seen: Record<string, unknown>[] = [];
    server.use(
      http.get("/api/rules/1", () => HttpResponse.json(stored)),
      http.patch("/api/rules/1", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        seen.push(body);
        stored = { ...stored, name: String(body.name), updated: stored.updated + 5 };
        return HttpResponse.json(stored);
      }),
    );
    open("#/rules/1");
    expect(await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" })).toBeInTheDocument();
    expect(screen.getByText(/^last fired/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^number \(perf label\)/ })).toHaveValue("battery");
    expect(screen.getByRole("textbox", { name: /^value/ })).toHaveValue("50");
    expect(screen.getByRole("textbox", { name: "text" })).toHaveValue("discharging");
    expect(await screen.findByText("2 firings")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "save" });
    expect(save).toBeDisabled();
    expect(screen.getByRole("button", { name: "discard" })).toBeDisabled();
    await user.clear(screen.getByRole("textbox", { name: "name" }));
    await user.type(screen.getByRole("textbox", { name: "name" }), "Battery very low");
    await user.click(save);
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toMatchObject({ name: "Battery very low", check_slug: "test:disk" });
    expect(await screen.findByText("saved")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Battery very low" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    // an edit after the save takes the word away
    await user.type(screen.getByRole("textbox", { name: "name" }), "!");
    expect(screen.queryByText("saved")).not.toBeInTheDocument();
  });

  it("keeps unsaved edits when the poll brings a newer version, and saves the form as it stands", async () => {
    const user = userEvent.setup();
    let stored = rulesList()[0];
    const seen: Record<string, unknown>[] = [];
    server.use(
      http.get("/api/rules/1", () => HttpResponse.json(stored)),
      http.patch("/api/rules/1", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        seen.push(body);
        stored = { ...stored, name: String(body.name), updated: stored.updated + 10 };
        return HttpResponse.json(stored);
      }),
    );
    // the poll's timer is the only one sped up: the page's other waits stay real
    const timers = installPollClock();
    open("#/rules/1");
    const name = await screen.findByRole("textbox", { name: "name" });
    await user.clear(name);
    await user.type(name, "Battery mine");
    // someone else saves the rule meanwhile, and the poll reads it
    stored = { ...stored, name: "Battery theirs", updated: stored.updated + 5 };
    await act(async () => timers.fire());
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Battery theirs" })).toBeInTheDocument());
    // the form was not opened anew over the edits
    expect(screen.getByRole("textbox", { name: "name" })).toHaveValue("Battery mine");
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toMatchObject({ name: "Battery mine", check_slug: "test:disk" });
    expect(await screen.findByRole("heading", { level: 1, name: "Battery mine" })).toBeInTheDocument();
    timers.restore();
  });

  it("opens anew with a newer version the poll brings while nothing is edited", async () => {
    let stored = rulesList()[0];
    server.use(http.get("/api/rules/1", () => HttpResponse.json(stored)));
    const timers = installPollClock();
    open("#/rules/1");
    expect(await screen.findByRole("textbox", { name: "name" })).toHaveValue("Battery low and discharging");
    stored = { ...stored, name: "Battery theirs", updated: stored.updated + 5 };
    await act(async () => timers.fire());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "name" })).toHaveValue("Battery theirs"));
    timers.restore();
  });

  it("gets its saved form back with discard", async () => {
    const user = userEvent.setup();
    open("#/rules/1");
    const name = await screen.findByRole("textbox", { name: "name" });
    await user.type(name, " now");
    expect(name).toHaveValue("Battery low and discharging now");
    await user.click(screen.getByRole("button", { name: "discard" }));
    expect(await screen.findByRole("textbox", { name: "name" })).toHaveValue("Battery low and discharging");
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
  });

  it("is deleted after the dialog, and goes back to the rules", async () => {
    const user = userEvent.setup();
    const seen = capture("delete", "/api/rules/:id", () => new HttpResponse(null, { status: 204 }));
    open("#/rules/2");
    await screen.findByRole("heading", { level: 1, name: "Stop a restarting container" });
    await user.click(screen.getByRole("button", { name: "delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete the rule Stop a restarting container?");
    expect(dialog).toHaveTextContent("Its firings are deleted too. This cannot be undone.");
    await user.click(within(dialog).getByRole("button", { name: "delete" }));
    await waitFor(() => expect(location.hash).toBe("#/rules"));
    expect(seen[0].url.pathname).toBe("/api/rules/2");
  });

  it("says why it could not be deleted", async () => {
    const user = userEvent.setup();
    server.use(http.delete("/api/rules/:id", () => HttpResponse.json({ detail: "the database is locked" }, { status: 500 })));
    open("#/rules/2");
    await screen.findByRole("heading", { level: 1, name: "Stop a restarting container" });
    await user.click(screen.getByRole("button", { name: "delete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "delete" }));
    expect(await screen.findByText("the database is locked")).toBeInTheDocument();
  });

  it("says when it does not exist", async () => {
    open("#/rules/404");
    expect(await screen.findByText("Rule not found")).toBeInTheDocument();
  });

  it("picks its MCP server and tool from the lists, and checks its arguments are a JSON object", async () => {
    const user = userEvent.setup();
    const seen = capture("patch", "/api/rules/:id", () => HttpResponse.json({ ...rulesList()[2], updated: nowSeconds() + 5 }));
    open("#/rules/3");
    await screen.findByRole("heading", { level: 1, name: "Remove stalled downloads" });
    const serverSelect = screen.getByRole("combobox", { name: "MCP server" });
    await waitFor(() => expect(within(serverSelect).getByRole("option", { name: "test-extra" })).toBeInTheDocument());
    expect(serverSelect).toHaveDisplayValue("test-main");
    expect(screen.getByRole("combobox", { name: "tool" })).toHaveDisplayValue("restart_service");
    expect(editorText("arguments (JSON)")).toBe('{\n  "host": "{check}"\n}');
    // what the tool takes stands beside its arguments, as its server listed it
    expect(JSON.parse(editorText("input schema of restart_service"))).toEqual(RESTART_SCHEMA);
    expect(screen.getByRole("textbox", { name: "input schema of restart_service" })).toHaveAttribute("contenteditable", "false");
    // another server: its own tools, and no tool chosen yet
    await user.selectOptions(serverSelect, "test-extra");
    const tool = screen.getByRole("combobox", { name: "tool" });
    expect(tool).toHaveDisplayValue("choose a tool");
    expect(within(tool).getAllByRole("option").map((o) => o.textContent)).toEqual(["choose a tool", "purge_cache"]);
    expect(screen.queryByRole("group", { name: /^input schema/ })).not.toBeInTheDocument();
    await user.selectOptions(tool, "purge_cache");
    // a tool its server listed before the schemas were kept: none to show until the next listing
    expect(within(screen.getByRole("group", { name: "input schema of purge_cache" })).getByText(/^None stored/)).toBeInTheDocument();
    setEditor("arguments (JSON)", "[1]");
    expect(screen.queryByText("a JSON object, such as {}")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("Fix the fields marked in red first.")).toBeInTheDocument();
    // with its field: under the arguments, not under the schema that may stand under them
    const field = screen.getByText("a JSON object, such as {}").closest(".fd-field");
    expect(field).toContainElement(screen.getByRole("textbox", { name: "arguments (JSON)" }));
    expect(field).not.toContainElement(screen.getByRole("group", { name: "input schema of purge_cache" }));
    setEditor("arguments (JSON)", "");
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].body).toMatchObject({ actions: [{ kind: "mcp_call", server: "test-extra", tool: "purge_cache", arguments: {} }] });
  });

  it("opens a drafted MCP call that came without arguments with none: {}, and saves it", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules", () => HttpResponse.json({ ...rulesList()[2], id: 97 }, { status: 201 }));
    // as the stored chat hands it over: no arguments at all (an older draft, or a model that left them out)
    setPendingRule({ name: "Purge", enabled: true, check_slug: "test:disk", conditions: [], actions: [{ kind: "mcp_call", server: "test-extra", tool: "purge_cache" } as never] });
    open("#/rules/new?check=test%3Adisk");
    expect(await screen.findByText("Drafted in the chat: nothing is saved until you save it.")).toBeInTheDocument();
    expect(editorText("arguments (JSON)")).toBe("{}");
    await user.click(screen.getByRole("button", { name: "create rule" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].body).toMatchObject({ actions: [{ kind: "mcp_call", server: "test-extra", tool: "purge_cache", arguments: {} }] });
  });

  it("keeps a drafted server and tool the list does not have, and offers none while the list cannot be read", async () => {
    server.use(http.get("/api/mcp/tools", () => HttpResponse.json({ detail: "down" }, { status: 500 })));
    setPendingRule({ name: "qBit", enabled: true, check_slug: "test:solo", conditions: [], actions: [{ kind: "mcp_call", server: "qbit", tool: "delete_torrents", arguments: { hashes: "{findings}" } }] });
    open("#/rules/new?check=test%3Asolo");
    const serverSelect = await screen.findByRole("combobox", { name: "MCP server" });
    await waitFor(() => expect(within(serverSelect).getByRole("option", { name: "choose a server" })).toBeInTheDocument());
    expect(within(serverSelect).getAllByRole("option").map((o) => o.textContent)).toEqual(["choose a server", "qbit"]);
    expect(screen.getByRole("combobox", { name: "tool" })).toHaveDisplayValue("delete_torrents");
    // a tool the list does not have: nothing to show of what it takes
    expect(screen.queryByRole("group", { name: /^input schema/ })).not.toBeInTheDocument();
  });

  it("offers the perf labels of the check's last finished run, and takes any other", async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    server.use(
      // the check as its page reads it: its last run is its newest finished one (a run still going is not it)
      http.get("/api/jobs/:slug", ({ params, request }) => {
        asked.push(`${new URL(request.url).pathname}${new URL(request.url).search}`);
        const perf = (label: string) => ({ label, value: 1, uom: "", warn: null, crit: null, warn_value: null, crit_value: null, min: null, max: null });
        return HttpResponse.json(makeJob({ slug: String(params.slug), name: "Disk usage", last_run: makeRun({ id: 39, job_slug: String(params.slug), perf: [perf("battery"), perf("input_watts")] }) }));
      }),
    );
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    const label = screen.getByRole("textbox", { name: /^number \(perf label\)/ });
    await waitFor(() => expect(label).toHaveAttribute("list"));
    const options = [...document.querySelectorAll(`datalist#${CSS.escape(label.getAttribute("list")!)} option`)].map((o) => o.getAttribute("value"));
    expect(options).toEqual(["battery", "input_watts"]);
    expect(screen.getByText("The perf label as the check prints it; its last run printed battery, input_watts.")).toBeInTheDocument();
    // one read of the check, with no number of runs of its own
    expect(asked).toEqual(["/api/jobs/test%3Adisk"]);
    // a label the run did not print is taken as written
    await user.clear(label);
    await user.type(label, "soc");
    expect(label).toHaveValue("soc");
  });

  it("offers no labels while the check cannot be read", async () => {
    server.use(http.get("/api/jobs/:slug", () => HttpResponse.json({ detail: "down" }, { status: 500 })));
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await screen.findByText("The perf label as the check prints it, such as battery.");
    await settle();
    expect(screen.getByRole("textbox", { name: /^number \(perf label\)/ })).not.toHaveAttribute("list");
    expect(document.querySelector("datalist")).toBeNull();
  });
});

describe("the editor's reads that overlap", () => {
  const perf = (label: string) => ({ label, value: 1, uom: "", warn: null, crit: null, warn_value: null, crit_value: null, min: null, max: null });
  const checkWith = (slug: string, labels: string[]) => makeJob({ slug, name: "Disk usage", last_run: makeRun({ id: 39, job_slug: slug, perf: labels.map(perf) }) });
  /** The first request to `path` waits for `release` and then answers `older`; the later ones answer `newer` at once. */
  function slowFirst(path: string, older: () => Response, newer: () => Response) {
    let asked = 0;
    let landed = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get(path, async () => {
        asked += 1;
        if (asked > 1) return newer();
        await gate;
        landed = true;
        return older();
      }),
    );
    return { asked: () => asked, release, landed: () => landed };
  }
  const labelOptions = () => {
    // with a list it is a combobox, without one a textbox
    const label = screen.getByLabelText(/^number \(perf label\)/);
    const list = label.getAttribute("list");
    return list ? [...document.querySelectorAll(`datalist#${CSS.escape(list)} option`)].map((o) => o.getAttribute("value")) : [];
  };
  /** The number condition taken away and put back while the first read of the labels is still out: the form asks again. */
  async function askLabelsAgain(user: ReturnType<typeof userEvent.setup>, read: { asked: () => number }) {
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await waitFor(() => expect(read.asked()).toBe(1));
    await user.click(screen.getByRole("button", { name: "remove the number condition" }));
    await user.click(screen.getByRole("button", { name: "number" }));
    await waitFor(() => expect(labelOptions()).toEqual(["fresh_label"]));
  }

  it("keeps the labels of the newest read of the check when an older, slower one lands after it", async () => {
    const user = userEvent.setup();
    const read = slowFirst("/api/jobs/:slug", () => HttpResponse.json(checkWith("test:disk", ["stale_label"])), () => HttpResponse.json(checkWith("test:disk", ["fresh_label"])));
    await askLabelsAgain(user, read);
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(labelOptions()).toEqual(["fresh_label"]);
  });

  it("does not drop the labels when the older read of the check fails after the newer one answered", async () => {
    const user = userEvent.setup();
    const read = slowFirst("/api/jobs/:slug", () => HttpResponse.json({ detail: "down" }, { status: 500 }), () => HttpResponse.json(checkWith("test:disk", ["fresh_label"])));
    await askLabelsAgain(user, read);
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(labelOptions()).toEqual(["fresh_label"]);
  });

  /** An MCP call added, taken away and added again while the first read of the tools is still out: the form asks again. */
  async function askToolsAgain(user: ReturnType<typeof userEvent.setup>, read: { asked: () => number }) {
    open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    await user.click(screen.getByRole("button", { name: "MCP tool call" }));
    await waitFor(() => expect(read.asked()).toBe(1));
    await user.click(screen.getByRole("button", { name: "remove the MCP tool call action" }));
    await user.click(screen.getByRole("button", { name: "MCP tool call" }));
    await waitFor(() => expect(read.asked()).toBe(2));
    const serverSelect = screen.getByRole("combobox", { name: "MCP server" });
    await waitFor(() => expect(within(serverSelect).getByRole("option", { name: "test-extra" })).toBeInTheDocument());
  }

  it("keeps the servers of the newest read of the MCP tools when an older, slower one lands after it", async () => {
    const user = userEvent.setup();
    const stale = mcpPage({ servers: [makeServer({ name: "stale-server" })], tools: [makeTool({ server: "stale-server", tool: "stale_tool" })] });
    const read = slowFirst("/api/mcp/tools", () => HttpResponse.json(stale), () => HttpResponse.json(mcpPage()));
    await askToolsAgain(user, read);
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    const serverSelect = screen.getByRole("combobox", { name: "MCP server" });
    expect(within(serverSelect).queryByRole("option", { name: "stale-server" })).not.toBeInTheDocument();
    expect(within(serverSelect).getByRole("option", { name: "test-extra" })).toBeInTheDocument();
  });

  it("does not empty the servers when the older read of the MCP tools fails after the newer one answered", async () => {
    const user = userEvent.setup();
    const read = slowFirst("/api/mcp/tools", () => HttpResponse.json({ detail: "down" }, { status: 500 }), () => HttpResponse.json(mcpPage()));
    await askToolsAgain(user, read);
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(within(screen.getByRole("combobox", { name: "MCP server" })).getByRole("option", { name: "test-extra" })).toBeInTheDocument();
  });
});

describe("the test", () => {
  it("tests the form as it stands on the newest run and shows what held and what would be sent", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules/test", () => HttpResponse.json(ruleTestAnswer()));
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await user.click(screen.getByRole("button", { name: "test" }));
    const pane = screen.getByRole("region", { name: "Test" });
    expect(await within(pane).findByText("the rule would fire on this run")).toBeInTheDocument();
    expect(seen[0].body).toEqual({ check_slug: "test:disk", conditions: rulesList()[0].conditions, actions: rulesList()[0].actions });
    expect(within(pane).getByRole("link", { name: "run #31" })).toHaveAttribute("href", "#/jobs/test%3Adisk/runs/31");
    expect(within(pane).getByText("warning")).toBeInTheDocument();
    const conditions = within(pane).getAllByRole("table")[0];
    expect(within(conditions).getByText("battery < 50").closest("tr")).toHaveTextContent(/yes.*battery = 42/);
    expect(within(pane).getByText("Disk: battery at 42 %, discharging")).toBeInTheDocument();
    // tables, each with the row's text last: what the run had, what the action would send or run once filled
    const heads = within(pane)
      .getAllByRole("table")
      .map((t) => within(t).getAllByRole("columnheader").map((th) => th.textContent));
    expect(heads).toEqual([
      ["condition", "holds", "the run had"],
      ["action", "filled from the run"],
    ]);
  });

  it("lists every action the rule has with what it would send or run: a host command beside the message (lane 6 review)", async () => {
    // the rule's test answers the form it was sent (the mock as the server: rules/engine.py `try_rule`); a fixed answer
    // listed only the message of a rule that also runs a host command
    const battery = rulesList()[0];
    const rule = { ...battery, actions: [...battery.actions, { kind: "host_command" as const, command: "wall {summary} at {perf.battery}" }] };
    server.use(http.get("/api/rules/1", () => HttpResponse.json(rule)));
    const user = userEvent.setup();
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await user.click(screen.getByRole("button", { name: "test" }));
    const pane = screen.getByRole("region", { name: "Test" });
    expect(await within(pane).findByText("the rule would fire on this run")).toBeInTheDocument();
    const actions = within(pane).getAllByRole("table")[1];
    const rows = within(actions).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.querySelector("td")?.textContent)).toEqual(["Telegram message", "host command"]);
    expect(rows[0]).toHaveTextContent("test:disk: battery at 42 %, discharging");
    // the command runs with references to its values, which stand after it
    expect(rows[1]).toHaveTextContent('wall "${ASM_SUMMARY}" at "${ASM_PERF_1}"');
    expect(rows[1]).toHaveTextContent("ASM_PERF_1=42");
  });

  it("says when the rule would not fire, when the check has no run, and what an action could not fill", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/rules/test", () =>
        HttpResponse.json(
          ruleTestAnswer({
            run: null,
            matches: false,
            conditions: [{ holds: false, detail: "no run" }, { holds: false, detail: "no run" }, { holds: false, detail: "extra" }],
            actions: [
              { kind: "host_command", text: null, error: "the command is 4012 characters long once filled; at most 4000" },
              { kind: "pause_llm", text: null, error: null },
            ],
          }),
        ),
      ),
    );
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await user.click(screen.getByRole("button", { name: "test" }));
    const pane = screen.getByRole("region", { name: "Test" });
    expect(await within(pane).findByText("the rule would not fire on this run")).toBeInTheDocument();
    expect(within(pane).getByText("This check has no finished run yet.")).toBeInTheDocument();
    expect(within(pane).getAllByText("no")).toHaveLength(3);
    // a condition the form does not have (any more) is named by its number
    expect(within(pane).getByText("condition 3")).toBeInTheDocument();
    expect(within(pane).getByText(/at most 4000/)).toBeInTheDocument();
    expect(within(pane).getByText("nothing to fill")).toBeInTheDocument();
  });

  it("marks an empty field it would send at the field, as a save does, and sends nothing; it needs no name", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/rules/test", () => HttpResponse.json(ruleTestAnswer()));
    open("#/rules/new?check=test%3Adisk");
    await screen.findByRole("heading", { level: 1, name: "New rule" });
    await user.click(screen.getByRole("button", { name: "text" }));
    await user.click(screen.getByRole("button", { name: "test" }));
    // the browser marks the empty text (the first empty field the test sends), not the test pane, and not the name
    expect(screen.getByRole("textbox", { name: /^text/ })).toBeInvalid();
    expect(within(screen.getByRole("region", { name: "Test" })).queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Fix the fields marked in red first.")).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: /^text/ }), "discharging");
    await user.click(screen.getByRole("button", { name: "test" }));
    expect(screen.getByRole("textbox", { name: /^Telegram message/ })).toBeInvalid();
    expect(seen).toHaveLength(0);
    await user.type(screen.getByRole("textbox", { name: /^Telegram message/ }), "low");
    // the name is still empty: the test does not send it
    expect(screen.getByRole("textbox", { name: "name" })).toBeInvalid();
    await user.click(screen.getByRole("button", { name: "test" }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].body).toMatchObject({ check_slug: "test:disk", conditions: [{ kind: "text", text: "discharging" }], actions: [{ kind: "telegram", text: "low" }] });
  });

  it("says why the test failed", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/rules/test", () => HttpResponse.json({ detail: "Check not found" }, { status: 404 })));
    open("#/rules/1");
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await user.click(screen.getByRole("button", { name: "test" }));
    expect(await screen.findByText("Check not found")).toBeInTheDocument();
    expect(screen.queryByText(/the rule would/)).not.toBeInTheDocument();
  });
});
