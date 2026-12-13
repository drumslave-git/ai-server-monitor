// Rules as a table (RuleTable): the Rules page, a check's page and a draft of the chat show a rule as the same row. A host
// command keeps its lines (kit Code wrap); the rule's name takes the rest of the facts' line (TableColumn grow); a draft's
// name opens it in a new rule's editor.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuleDraftCard, RuleTable } from "../../../src/components/RuleTable";
import { jobHref } from "../../../src/components/EntityRefs";
import { pendingRule, setPendingRule, type Rule, type RuleCreate } from "../../../src/rules";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
afterEach(() => {
  setPendingRule(null);
  history.replaceState(null, "", "#/");
});

const COMMAND = "docker stop app\ndocker start app";
const RULE: Rule = {
  id: 7,
  name: "Restart the app",
  enabled: true,
  check_slug: "test:disk",
  conditions: [{ kind: "status", statuses: ["crit"] }],
  actions: [
    { kind: "host_command", command: COMMAND },
    { kind: "telegram", text: "restarted" },
  ],
  created: 1,
  updated: 1,
  last_firing: null,
} as Rule;
const DRAFT: RuleCreate = {
  name: "Pause on battery",
  enabled: true,
  check_slug: "test:disk",
  conditions: [{ kind: "text", source: "summary", op: "contains", text: "on battery" }],
  actions: [{ kind: "pause_llm" }],
} as RuleCreate;

describe("RuleTable", () => {
  it("shows a host command as code with its lines as written, under the action's word", () => {
    render(<RuleTable rules={[RULE]} />);
    const code = document.querySelector("code, pre.fd-code, .fd-code") as HTMLElement;
    expect(code).toHaveClass("fd-code-wrap");
    // the line break is kept: the command is not run into one line
    expect(code.textContent).toBe(COMMAND);
    expect(screen.getByText("host command:")).toBeInTheDocument();
    // the other actions are one line each, as before
    expect(screen.getByText("Telegram message: restarted")).toBeInTheDocument();
  });

  it("lets the rule's name take the rest of the facts' line, the other facts keeping their rooms", () => {
    render(<RuleTable rules={[RULE]} names={{ "test:disk": "Disk usage" }} onToggle={() => {}} firingsHref={() => "#/rules"} />);
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["on", "rule", "check", "last firing", "when", "then"]);
    expect(within(table).getByRole("columnheader", { name: "rule" })).toHaveClass("fd-th-grow");
    // on 5.5, rule 16, check 14 (a source), last firing 12, when and then 8
    expect(table).toHaveAttribute("data-rooms", "5.5 16 14 12 8 8");
  });

  it("names its check where it has the checks' names, and turns a rule on or off with its switch", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(<RuleTable rules={[RULE]} names={{ "test:disk": "Disk usage" }} onToggle={onToggle} />);
    expect(screen.getByRole("link", { name: "Disk usage" })).toHaveAttribute("href", jobHref("test:disk"));
    await user.click(screen.getByRole("switch", { name: "Restart the app enabled" }));
    expect(onToggle).toHaveBeenCalledWith(RULE, false);
  });

  it("stacks under 640px in the Rules list and on a check's page", () => {
    render(<RuleTable rules={[RULE]} />);
    expect(screen.getByRole("table")).toHaveClass("fd-table-stack");
    expect(screen.getByRole("table").closest(".fd-table-wrap")).not.toHaveAttribute("data-stack-over");
  });

  it("opens a draft in a new rule's editor from its name, unsaved", async () => {
    const user = userEvent.setup();
    render(<RuleTable rules={[DRAFT]} names={{ "test:disk": "Disk usage" }} />);
    const name = screen.getByRole("link", { name: "Pause on battery" });
    expect(name).toHaveAttribute("href", "#/rules/new?check=test%3Adisk");
    await user.click(name);
    expect(pendingRule()).toEqual(DRAFT);
  });
});

describe("RuleDraftCard", () => {
  it("is the row the draft will be in the Rules list, with its check's name, and the way to open it in the rule editor", async () => {
    const user = userEvent.setup();
    render(<RuleDraftCard draft={DRAFT} />);
    const card = screen.getByRole("heading", { level: 2, name: "Rule draft" }).closest("section")!;
    expect(within(card).getByText("not saved")).toBeInTheDocument();
    expect(within(card).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["rule", "check", "when", "then"]);
    // a table with its column names wherever the chat's column holds it (at 1280 it is under 640px wide), records only
    // where it is wider than its place (a phone)
    expect(card.querySelector(".fd-table-wrap")).toHaveAttribute("data-stack-over");
    expect(await within(card).findByRole("link", { name: "Disk usage" })).toHaveAttribute("href", jobHref("test:disk"));
    expect(within(card).getByText("status text contains “on battery”")).toBeInTheDocument();
    expect(within(card).getByText("pause the LLM")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "open in the rule editor" }));
    expect(location.hash).toBe("#/rules/new?check=test%3Adisk");
    expect(pendingRule()).toEqual(DRAFT);
  });
});
