// Rules: "if this, then that" on a check's runs. After every stored run of its check a rule tests its conditions (all must
// hold; none: every run) and, when they do, carries out its actions at once, in order. No LLM takes part.
import type { Schemas } from "./api";
import { STATUS_WORD } from "./jobs";
import { withQuery } from "./route";

export type Rule = Schemas["Rule"];
export type RuleCreate = Schemas["RuleCreate"];
export type Condition = Rule["conditions"][number];
export type Action = Rule["actions"][number];
export type Firing = Schemas["Firing"];
export type ActionResult = Schemas["ActionResult"];
export type RuleTestResult = Schemas["RuleTestResult"];
export type RunStatus = Schemas["StatusCondition"]["statuses"][number];
export type Compare = Schemas["PerfCondition"]["op"];

export const ruleHref = (id: number | string) => `#/rules/${id}`;
/** The editor of a new rule, for the check `check` when given. */
export const newRuleHref = (check?: string | null) => withQuery("#/rules/new", { check: check ?? "" });
export const rulesHref = (filters: Record<string, string | number | null | undefined> = {}) => withQuery("#/rules", filters);

export const RUN_STATUSES: RunStatus[] = ["ok", "warn", "crit", "error"];
export const COMPARES: Compare[] = ["<", "<=", "=", "!=", ">=", ">"];

export const CONDITION_WORD: Record<Condition["kind"], string> = { status: "status", perf: "number", text: "text" };
export const ACTION_WORD: Record<Action["kind"], string> = {
  telegram: "Telegram message",
  pause_llm: "pause the LLM",
  resume_llm: "resume the LLM",
  host_command: "host command",
  mcp_call: "MCP tool call",
};
export const SOURCE_WORD: Record<Schemas["TextCondition"]["source"], string> = { summary: "status text", output: "output", findings: "findings" };
export const TEXT_OP_WORD: Record<Schemas["TextCondition"]["op"], string> = { contains: "contains", not_contains: "does not contain" };
// every result in a lamp of full strength (the grey "off" lamp read as no colour on the dark theme): skipped is not a
// failure, but it was not done either (the rule was turned off or deleted while it fired)
export const RESULT_TONE: Record<ActionResult["status"], "ok" | "warn" | "crit" | "info"> = {
  pending: "info",
  ok: "ok",
  failed: "crit",
  dry_run: "info",
  suggested: "info",
  skipped: "warn",
  interrupted: "crit",
};
export const RESULT_WORD: Record<ActionResult["status"], string> = {
  pending: "waiting",
  ok: "done",
  failed: "failed",
  dry_run: "dry run",
  suggested: "suggested",
  skipped: "skipped",
  interrupted: "interrupted",
};
export const FIRING_TONE: Record<Firing["status"], "ok" | "crit" | "info"> = { running: "info", ok: "ok", failed: "crit" };
export const FIRING_WORD: Record<Firing["status"], string> = { running: "running", ok: "done", failed: "failed" };

/** One condition in words: "status is warning or critical", "battery < 50", "output contains AC off". */
export function conditionText(c: Condition): string {
  if (c.kind === "status") return `status is ${c.statuses.map((s) => STATUS_WORD[s]).join(" or ")}`;
  if (c.kind === "perf") return `${c.label} ${c.op} ${c.value}`;
  return `${SOURCE_WORD[c.source]} ${TEXT_OP_WORD[c.op]} “${c.text}”`;
}

/** The conditions in words, one line each, the lines after the first joined on by "and" (a list shows one fact a line,
 *  as it shows the actions); none: every run. */
export function conditionLines(conditions: Condition[]): string[] {
  return conditions.length === 0 ? ["every run"] : conditions.map((c, i) => (i > 0 ? `and ${conditionText(c)}` : conditionText(c)));
}

/** One action in words: its kind, and what it says or runs. */
export function actionText(a: Action): string {
  if (a.kind === "telegram") return `${ACTION_WORD.telegram}: ${a.text}`;
  if (a.kind === "host_command") return `${ACTION_WORD.host_command}: ${a.command}`;
  if (a.kind === "mcp_call") return `${ACTION_WORD.mcp_call}: ${a.server} · ${a.tool}`;
  return ACTION_WORD[a.kind];
}

/** A new condition of `kind`, its fields empty or at their first choice. */
export function blankCondition(kind: Condition["kind"]): Condition {
  if (kind === "status") return { kind, statuses: ["warn", "crit"] };
  if (kind === "perf") return { kind, label: "", op: "<", value: 0 };
  return { kind, source: "summary", op: "contains", text: "" };
}

/** A new action of `kind`, its fields empty. */
export function blankAction(kind: Action["kind"]): Action {
  if (kind === "telegram") return { kind, text: "" };
  if (kind === "host_command") return { kind, command: "" };
  if (kind === "mcp_call") return { kind, server: "", tool: "", arguments: {} };
  return { kind };
}

/** A rule the chat drafted (`rule_draft`), for the editor of a new rule: not saved, the editor reads it when it opens
 *  and then drops it (`setPendingRule(null)`), so the next new rule starts empty. */
let pending: RuleCreate | null = null;

export function setPendingRule(next: RuleCreate | null) {
  pending = next;
}

/** The draft waiting for the new rule's editor, if any. */
export function pendingRule(): RuleCreate | null {
  return pending;
}

/** Opens the editor of a new rule with the chat's draft in it. */
export function openRuleDraft(draft: RuleCreate) {
  pending = draft;
  location.hash = newRuleHref(draft.check_slug);
}

/** The rule a `rule_draft` call drafted (its arguments: an object live, their JSON in a stored thread), when the call
 *  checked it (a draft it refused has nothing to open). */
export function ruleDraftOf(name: string, ok: boolean | undefined, args: unknown): RuleCreate | null {
  if (name !== "rule_draft" || ok !== true) return null;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  const draft = args as Partial<RuleCreate> | null;
  if (!draft || typeof draft !== "object" || typeof draft.check_slug !== "string" || !Array.isArray(draft.actions)) return null;
  const conditions: unknown[] = Array.isArray(draft.conditions) ? draft.conditions : [];
  const actions: unknown[] = draft.actions;
  // one element the card or the editor cannot read makes the whole draft nothing to open, like a refused one: leaving a
  // condition out would make the rule fire on more runs than the model drafted, leaving an action out would drop a step
  if (!conditions.every(isCondition) || !actions.every(isAction)) return null;
  return {
    name: typeof draft.name === "string" ? draft.name : "",
    enabled: draft.enabled !== false,
    check_slug: draft.check_slug,
    conditions,
    // an MCP call drafted without arguments takes none: {} (the server's default too)
    actions: actions.map((a) => (a.kind === "mcp_call" && !isObject(a.arguments) ? { ...a, arguments: {} } : a)),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";
const oneOf = (words: Record<string, string>, v: unknown) => isString(v) && Object.hasOwn(words, v);

/** A condition with the fields its kind needs, of their types: what the words and the editor read. */
function isCondition(c: unknown): c is Condition {
  if (!isObject(c)) return false;
  if (c.kind === "status") return Array.isArray(c.statuses) && c.statuses.every((s) => RUN_STATUSES.includes(s as RunStatus));
  if (c.kind === "perf") return isString(c.label) && COMPARES.includes(c.op as Compare) && typeof c.value === "number";
  if (c.kind === "text") return oneOf(SOURCE_WORD, c.source) && oneOf(TEXT_OP_WORD, c.op) && isString(c.text);
  return false;
}

/** An action with the fields its kind needs, of their types (an MCP call's arguments are given {} when they are none). */
function isAction(a: unknown): a is Action {
  if (!isObject(a)) return false;
  if (a.kind === "telegram") return isString(a.text);
  if (a.kind === "host_command") return isString(a.command);
  if (a.kind === "mcp_call") return isString(a.server) && isString(a.tool);
  return a.kind === "pause_llm" || a.kind === "resume_llm";
}
