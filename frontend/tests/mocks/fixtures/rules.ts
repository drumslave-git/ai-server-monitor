// Rules on the dashboard's checks, one for each of the four kinds the owner asked for (a Telegram message on a low battery,
// a host command after many restarts, an MCP call on stalled downloads, pausing the LLM), and their firings. All values
// are invented; every time is relative to `now` (unix seconds).
import type { ApiResponse } from "../types";
import { nowSeconds } from "./dashboard";

export type RuleItem = ApiResponse<"/api/rules/{rule_id}">;
export type FiringItem = ApiResponse<"/api/rules/firings">["firings"][number];
export type RuleTestAnswer = ApiResponse<"/api/rules/test", "post">;

export function makeFiring(over: Partial<FiringItem> & Pick<FiringItem, "id" | "rule_id">, now = nowSeconds()): FiringItem {
  return {
    rule_name: "A rule",
    check_slug: "test:disk",
    run_id: 31,
    ts: now - 600,
    finished: now - 599,
    status: "ok",
    results: [{ kind: "telegram", status: "ok", detail: "sent to 1 chat", action_id: null }],
    ...over,
  };
}

export function makeRule(over: Partial<RuleItem> & Pick<RuleItem, "id">, now = nowSeconds()): RuleItem {
  return {
    name: "A rule",
    enabled: true,
    check_slug: "test:disk",
    conditions: [],
    actions: [{ kind: "telegram", text: "{check}: {summary}" }],
    created: now - 86_400,
    updated: now - 86_400,
    last_firing: null,
    ...over,
  };
}

/** The four rules: two on the disk check (one fired a minute ago, one firing now), one on services (its command failed),
 *  one switched off that never fired. */
export function rulesList(now = nowSeconds()): RuleItem[] {
  return [
    makeRule(
      {
        id: 1,
        name: "Battery low and discharging",
        conditions: [
          { kind: "perf", label: "battery", op: "<", value: 50 },
          { kind: "text", source: "summary", op: "contains", text: "discharging" },
        ],
        actions: [{ kind: "telegram", text: "{check}: battery at {perf.battery} %, discharging" }],
        last_firing: makeFiring({ id: 11, rule_id: 1, rule_name: "Battery low and discharging", ts: now - 60, finished: now - 59 }, now),
      },
      now,
    ),
    makeRule(
      {
        id: 2,
        name: "Stop a restarting container",
        check_slug: "test:services",
        conditions: [{ kind: "perf", label: "restarts", op: ">=", value: 10 }],
        actions: [{ kind: "host_command", command: "docker stop \"$(jq -r '.findings[0]')\"" }],
        last_firing: makeFiring(
          { id: 12, rule_id: 2, rule_name: "Stop a restarting container", check_slug: "test:services", run_id: 32, status: "failed", results: [{ kind: "host_command", status: "failed", detail: "exit 1: No such container", action_id: 7 }] },
          now,
        ),
      },
      now,
    ),
    makeRule(
      {
        id: 3,
        name: "Remove stalled downloads",
        enabled: false,
        check_slug: "test:solo",
        conditions: [{ kind: "text", source: "output", op: "contains", text: "stalled" }],
        actions: [{ kind: "mcp_call", server: "test-main", tool: "restart_service", arguments: { host: "{check}" } }],
      },
      now,
    ),
    makeRule(
      {
        id: 4,
        name: "Pause the LLM on battery",
        conditions: [{ kind: "status", statuses: ["warn", "crit"] }],
        actions: [{ kind: "pause_llm" }, { kind: "telegram", text: "LLM paused: {summary}" }],
        last_firing: makeFiring(
          {
            id: 13,
            rule_id: 4,
            rule_name: "Pause the LLM on battery",
            ts: now - 5,
            finished: null,
            status: "running",
            results: [
              { kind: "pause_llm", status: "ok", detail: "", action_id: null },
              { kind: "telegram", status: "pending", detail: "", action_id: null },
            ],
          },
          now,
        ),
      },
      now,
    ),
  ];
}

/** The firings, newest first: the last firing of each rule that fired, and an older one of the battery rule. */
export function firingsList(now = nowSeconds()): FiringItem[] {
  const last = rulesList(now).flatMap((r) => (r.last_firing ? [r.last_firing] : []));
  const older = makeFiring(
    { id: 9, rule_id: 1, rule_name: "Battery low and discharging", run_id: 21, ts: now - 7200, finished: now - 7199, results: [{ kind: "telegram", status: "dry_run", detail: "dry run: nothing sent", action_id: null }] },
    now,
  );
  return [...last, older].sort((a, b) => b.ts - a.ts);
}

/** What the test of the battery rule finds on the disk check's newest run: both conditions hold, the message is filled. */
export function ruleTestAnswer(over: Partial<RuleTestAnswer> = {}, now = nowSeconds()): RuleTestAnswer {
  return {
    run: { id: 31, status: "warn", started: now - 700, summary: "DISK WARNING - 91% used" },
    matches: true,
    conditions: [
      { holds: true, detail: "battery = 42" },
      { holds: true, detail: "the status text contains “discharging”" },
    ],
    actions: [{ kind: "telegram", text: "Disk: battery at 42 %, discharging", error: null }],
    ...over,
  };
}
