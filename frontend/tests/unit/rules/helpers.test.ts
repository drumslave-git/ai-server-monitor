// The words and addresses of rules (src/rules.ts), and the draft the chat hands to a new rule's editor.
import { afterEach, describe, expect, it } from "vitest";
import {
  actionText,
  blankAction,
  blankCondition,
  conditionLines,
  conditionText,
  newRuleHref,
  openRuleDraft,
  pendingRule,
  ruleDraftOf,
  ruleHref,
  rulesHref,
  setPendingRule,
  type RuleCreate,
} from "../../../src/rules";

afterEach(() => {
  setPendingRule(null);
  history.replaceState(null, "", "#/");
});

describe("addresses", () => {
  it("point at the Rules page, one rule, and a new rule of a check", () => {
    expect(ruleHref(4)).toBe("#/rules/4");
    expect(rulesHref()).toBe("#/rules");
    expect(rulesHref({ check: "test:disk", rule: 2 })).toBe("#/rules?check=test%3Adisk&rule=2");
    expect(rulesHref({ check: "", rule: null })).toBe("#/rules");
    expect(newRuleHref()).toBe("#/rules/new");
    expect(newRuleHref(null)).toBe("#/rules/new");
    expect(newRuleHref("test:disk")).toBe("#/rules/new?check=test%3Adisk");
  });
});

describe("words", () => {
  it("say each kind of condition, and all of them joined by and", () => {
    expect(conditionText({ kind: "status", statuses: ["warn", "crit"] })).toBe("status is warning or critical");
    expect(conditionText({ kind: "perf", label: "battery", op: "<", value: 50 })).toBe("battery < 50");
    expect(conditionText({ kind: "text", source: "output", op: "not_contains", text: "AC on" })).toBe("output does not contain “AC on”");
    expect(conditionText({ kind: "text", source: "summary", op: "contains", text: "discharging" })).toBe("status text contains “discharging”");
    expect(conditionLines([])).toEqual(["every run"]);
    // one line each, as a list shows them, the lines after the first joined on by "and"
    expect(
      conditionLines([
        { kind: "perf", label: "battery", op: "<", value: 50 },
        { kind: "text", source: "findings", op: "contains", text: "discharging" },
        { kind: "status", statuses: ["crit"] },
      ]),
    ).toEqual(["battery < 50", "and findings contains “discharging”", "and status is critical"]);
  });

  it("say each kind of action and what it sends or runs", () => {
    expect(actionText({ kind: "telegram", text: "{check} is low" })).toBe("Telegram message: {check} is low");
    expect(actionText({ kind: "host_command", command: "docker stop app" })).toBe("host command: docker stop app");
    expect(actionText({ kind: "mcp_call", server: "qbit", tool: "delete_torrents", arguments: {} })).toBe("MCP tool call: qbit · delete_torrents");
    expect(actionText({ kind: "pause_llm" })).toBe("pause the LLM");
    expect(actionText({ kind: "resume_llm" })).toBe("resume the LLM");
  });
});

describe("blanks", () => {
  it("start each condition and action empty or at its first choice", () => {
    expect(blankCondition("status")).toEqual({ kind: "status", statuses: ["warn", "crit"] });
    expect(blankCondition("perf")).toEqual({ kind: "perf", label: "", op: "<", value: 0 });
    expect(blankCondition("text")).toEqual({ kind: "text", source: "summary", op: "contains", text: "" });
    expect(blankAction("telegram")).toEqual({ kind: "telegram", text: "" });
    expect(blankAction("host_command")).toEqual({ kind: "host_command", command: "" });
    expect(blankAction("mcp_call")).toEqual({ kind: "mcp_call", server: "", tool: "", arguments: {} });
    expect(blankAction("pause_llm")).toEqual({ kind: "pause_llm" });
    expect(blankAction("resume_llm")).toEqual({ kind: "resume_llm" });
  });
});

describe("the chat's draft", () => {
  const draft: RuleCreate = {
    name: "Battery low",
    enabled: true,
    check_slug: "test:disk",
    conditions: [{ kind: "perf", label: "battery", op: "<", value: 50 }],
    actions: [{ kind: "telegram", text: "low" }],
  };

  it("is read from a rule_draft call that the tool checked, live (an object) or stored (its JSON)", () => {
    expect(ruleDraftOf("rule_draft", true, draft)).toEqual(draft);
    expect(ruleDraftOf("rule_draft", true, JSON.stringify(draft))).toEqual(draft);
  });

  it("fills what the model left out: no name, no conditions, on", () => {
    expect(ruleDraftOf("rule_draft", true, { check_slug: "test:disk", actions: [{ kind: "pause_llm" }] })).toEqual({
      name: "",
      enabled: true,
      check_slug: "test:disk",
      conditions: [],
      actions: [{ kind: "pause_llm" }],
    });
    expect(ruleDraftOf("rule_draft", true, { ...draft, enabled: false })?.enabled).toBe(false);
  });

  it("gives an MCP call drafted without arguments, or with arguments that are no object, none: {}", () => {
    const call = { kind: "mcp_call", server: "qbit", tool: "delete_torrents" };
    for (const args of [undefined, null, "x", [1]]) {
      expect(ruleDraftOf("rule_draft", true, { check_slug: "test:disk", actions: [{ ...call, arguments: args }] })?.actions).toEqual([{ ...call, arguments: {} }]);
    }
    // arguments it has stay as they are, and the other actions are not touched
    expect(ruleDraftOf("rule_draft", true, { check_slug: "test:disk", actions: [{ ...call, arguments: { hashes: "{findings}" } }, { kind: "pause_llm" }] })?.actions).toEqual([
      { ...call, arguments: { hashes: "{findings}" } },
      { kind: "pause_llm" },
    ]);
  });

  it("is nothing for another tool, a draft the tool refused, or arguments that are not a rule", () => {
    expect(ruleDraftOf("check_test", true, draft)).toBeNull();
    expect(ruleDraftOf("rule_draft", false, draft)).toBeNull();
    expect(ruleDraftOf("rule_draft", undefined, draft)).toBeNull();
    expect(ruleDraftOf("rule_draft", true, "{not json")).toBeNull();
    expect(ruleDraftOf("rule_draft", true, null)).toBeNull();
    expect(ruleDraftOf("rule_draft", true, { name: "no check", actions: [] })).toBeNull();
    expect(ruleDraftOf("rule_draft", true, { check_slug: "test:disk", actions: "telegram" })).toBeNull();
  });

  it("is nothing when one action or condition is not one the card and the editor can read, instead of throwing", () => {
    const base = { check_slug: "test:disk", conditions: draft.conditions, actions: draft.actions };
    const badActions: unknown[] = [
      null,
      "telegram",
      7,
      [],
      {},
      { kind: "email", to: "x" },
      { kind: "telegram" },
      { kind: "telegram", text: 5 },
      { kind: "host_command", command: null },
      { kind: "mcp_call", server: "qbit" },
      { kind: "mcp_call", server: 1, tool: "x" },
    ];
    for (const bad of badActions) {
      expect(() => ruleDraftOf("rule_draft", true, { ...base, actions: [{ kind: "pause_llm" }, bad] })).not.toThrow();
      expect(ruleDraftOf("rule_draft", true, { ...base, actions: [{ kind: "pause_llm" }, bad] })).toBeNull();
    }
    const badConditions: unknown[] = [
      null,
      "battery < 50",
      { kind: "status" },
      { kind: "status", statuses: ["warn", "running"] },
      { kind: "perf", label: "battery", op: "<", value: "50" },
      { kind: "perf", label: "battery", op: "~", value: 50 },
      { kind: "text", source: "summary", op: "contains" },
      { kind: "text", source: "title", op: "contains", text: "x" },
      { kind: "text", source: "summary", op: "matches", text: "x" },
      { kind: "uptime" },
    ];
    for (const bad of badConditions) {
      expect(() => ruleDraftOf("rule_draft", true, { ...base, conditions: [bad] })).not.toThrow();
      expect(ruleDraftOf("rule_draft", true, { ...base, conditions: [bad] })).toBeNull();
    }
    // every kind, written right, is read
    const all = {
      ...base,
      conditions: [
        { kind: "status", statuses: ["warn", "crit"] },
        { kind: "perf", label: "battery", op: "<=", value: 50 },
        { kind: "text", source: "findings", op: "not_contains", text: "ok" },
      ],
      actions: [
        { kind: "telegram", text: "low" },
        { kind: "host_command", command: "uptime" },
        { kind: "mcp_call", server: "qbit", tool: "list", arguments: {} },
        { kind: "pause_llm" },
        { kind: "resume_llm" },
      ],
    };
    expect(ruleDraftOf("rule_draft", true, all)).toEqual({ ...all, name: "", enabled: true });
  });

  it("opens the editor of a new rule of its check and waits there until the editor drops it", () => {
    expect(pendingRule()).toBeNull();
    openRuleDraft(draft);
    expect(location.hash).toBe("#/rules/new?check=test%3Adisk");
    expect(pendingRule()).toEqual(draft);
    // reading it does not drop it (the editor drops it once it holds it)
    expect(pendingRule()).toEqual(draft);
    setPendingRule(null);
    expect(pendingRule()).toBeNull();
  });
});
