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

type SamplePerf = { label: string; value: number | null; uom: string };
type SampleFinding = { severity: string; title: string; detail: string; evidence?: string[] };

/** The run the mocked rule test reads (the disk check's newest run): a warning, its battery at 42 %, discharging; the UPS
 *  does not know its charge time while it discharges (a Nagios "U": a performance value without a number). */
export function sampleRun(now = nowSeconds()) {
  return {
    id: 31,
    status: "warn",
    started: now - 700,
    summary: "DISK WARNING - 91% used, the UPS on battery and discharging",
    perf: [
      { label: "battery", value: 42, uom: "%" },
      { label: "charge_time", value: null, uom: "s" },
    ] as SamplePerf[],
    output: "DISK WARNING - 91% used\nups: on battery, 42 %, discharging",
    findings: [{ severity: "warn", title: "Disk almost full", detail: "/data at 91 %" }] as SampleFinding[],
  };
}

type RuleTestBody = { check_slug: string; conditions?: RuleItem["conditions"]; actions?: RuleItem["actions"] };
type Sample = ReturnType<typeof sampleRun>;
// The server's words and rules, copied from rules/engine.py and rules/schemas.py: the mock answers the rule test as the
// server does, so what a test or a shot shows of it is what the app shows.
const OPS: Record<string, (a: number, b: number) => boolean> = { "<": (a, b) => a < b, "<=": (a, b) => a <= b, "=": (a, b) => a === b, "!=": (a, b) => a !== b, ">=": (a, b) => a >= b, ">": (a, b) => a > b };
const PLACEHOLDER = /(?<!\$)\{(check|status|summary|findings|output|perf\.[^{}]+)\}/g;
const ENV_OF: Record<string, string> = { check: "ASM_CHECK", status: "ASM_STATUS", summary: "ASM_SUMMARY", findings: "ASM_FINDINGS", output: "ASM_OUTPUT" };
const COMMAND_LIMIT = 4000;
const TOO_LONG = `with the references to the values the command is longer than ${COMMAND_LIMIT} characters`;

/** A text as Python's repr() writes it (the server words a label or a text so, `{x!r}`): in single quotes, in double quotes
 *  when it has a single quote and no double one. */
const pyRepr = (text: string) => {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const body = text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  return quote + (quote === "'" ? body.replace(/'/g, "\\'") : body) + quote;
};
/** A number as `number_text` writes it: 45.0 → "45", 12.5 → "12.5". */
const numberText = (n: number) => String(n);

/** A condition against the sample run, with what the run had, as the server's `holds` words it. */
function holds(c: RuleItem["conditions"][number], run: Sample): { holds: boolean; detail: string } {
  if (c.kind === "status") return { holds: c.statuses.includes(run.status as never), detail: `status is ${run.status}` };
  if (c.kind === "perf") {
    const item = run.perf.find((p) => p.label === c.label);
    if (!item) return { holds: false, detail: `no performance value ${pyRepr(c.label)}` };
    if (item.value === null) return { holds: false, detail: `${c.label} has no number` };
    return { holds: OPS[c.op](item.value, c.value), detail: `${c.label} = ${numberText(item.value)}${item.uom || ""}` };
  }
  const text =
    c.source === "summary" ? run.summary : c.source === "output" ? run.output : run.findings.flatMap((f) => [f.title || "", f.detail || "", ...(f.evidence ?? [])]).join("\n");
  const found = text.toLowerCase().includes(c.text.toLowerCase());
  return { holds: c.op === "contains" ? found : !found, detail: `${c.source} ${found ? "contains" : "does not contain"} ${pyRepr(c.text)}` };
}

/** A placeholder's value in the sample run, or why it has none (the server's MissingValue). */
function valueOf(name: string, run: Sample, slug: string): string {
  if (name === "check") return slug;
  if (name === "status") return run.status;
  if (name === "summary") return run.summary;
  if (name === "output") return run.output;
  if (name === "findings") return run.findings.map((f) => `${f.severity.toUpperCase()}: ${f.title}${f.detail ? ` — ${f.detail}` : ""}`).join("\n");
  const label = name.slice("perf.".length);
  const item = run.perf.find((p) => p.label === label);
  if (!item || item.value === null) throw new Error(`the run has no performance value ${pyRepr(label)}`);
  return numberText(item.value);
}

/** An MCP call's arguments with the placeholders filled in their strings (the server's `fill_args`). */
function fillArgs(value: unknown, fill: (text: string) => string): unknown {
  if (typeof value === "string") return fill(value);
  if (Array.isArray(value)) return value.map((v) => fillArgs(v, fill));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillArgs(v, fill)]));
  return value;
}

const HEREDOC = /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"]+))/y;
const COMMENT_AFTER = " \t\n;&|()";

/** How the shell reads the command at each position in `wanted` (the server's `_quote_states`, line for line): "none"
 *  (outside quotes), "double", "single" or "heredoc". */
function quoteStates(template: string, wanted: Set<number>): Map<number, string> {
  const states = new Map<number, string>();
  let state = "none";
  const pending: [string, boolean][] = [];
  let body: [string, boolean] | null = null;
  const outer: [string, string][] = [];
  let i = 0;
  const n = template.length;
  const move = (to: number, as: string) => {
    for (let k = i; k < to; k++) if (wanted.has(k)) states.set(k, as);
  };
  while (i < n) {
    if (body !== null) {
      let end = template.indexOf("\n", i);
      end = end < 0 ? n : end;
      move(end, "heredoc");
      const line = template.slice(i, end);
      if ((body[1] ? line.replace(/^\t+/, "") : line) === body[0]) body = pending.shift() ?? null;
      i = end + 1;
      continue;
    }
    const c = template[i];
    let step = 1;
    if (state === "single") {
      if (c === "'") {
        move(i + 1, state);
        state = "none";
      }
    } else if (c === "\\") step = 2;
    else if (c === "$" && template.startsWith("$(", i)) {
      outer.push([state, "("]);
      state = "none";
      step = 2;
    } else if (c === "`") {
      if (state === "none" && outer.length && outer[outer.length - 1][1] === "`") state = outer.pop()![0];
      else {
        outer.push([state, "`"]);
        state = "none";
      }
    } else if (c === '"') {
      move(i + 1, state);
      state = state === "double" ? "none" : "double";
    } else if (state === "double") {
      // inside double quotes nothing else opens or closes
    } else if (c === "(") outer.push([state, "("]);
    else if (c === ")") {
      if (outer.length && outer[outer.length - 1][1] === "(") state = outer.pop()![0];
    } else if (c === "'") {
      move(i + 1, state);
      state = "single";
    } else if (c === "#" && (i === 0 || COMMENT_AFTER.includes(template[i - 1]))) {
      const end = template.indexOf("\n", i);
      step = (end < 0 ? n : end) - i;
    } else if (c === "\n" && pending.length) body = pending.shift()!;
    else if (c === "<" && template.startsWith("<<", i) && !template.startsWith("<<<", i)) {
      HEREDOC.lastIndex = i;
      const m = HEREDOC.exec(template);
      if (m) {
        const [, strip, single, double, bare] = m;
        pending.push([[single, double, bare].find((d) => d !== undefined)!, Boolean(strip)]);
        step = m[0].length;
      } else step = 2;
    }
    move(i + step, state);
    i += step;
  }
  return states;
}

/** A rule's host command as it runs and the variables its references name (the server's `host_command`): each placeholder a
 *  reference to its variable (ASM_PERF_<n> counting the labels from 1), `"${VAR}"` outside quotes, `${VAR}` inside double
 *  quotes and in a heredoc, `'"${VAR}"'` inside single quotes. */
function hostCommand(command: string, run: Sample, slug: string): [string, Map<string, string>] {
  const found = [...command.matchAll(PLACEHOLDER)];
  const states = quoteStates(command, new Set(found.map((m) => m.index!)));
  const env = new Map<string, string>();
  const labels = new Map<string, string>();
  const text = command.replace(PLACEHOLDER, (_, name: string, at: number) => {
    if (name.startsWith("perf.") && !labels.has(name)) labels.set(name, `ASM_PERF_${labels.size + 1}`);
    const variable = labels.get(name) ?? ENV_OF[name];
    env.set(variable, valueOf(name, run, slug));
    const ref = `\${${variable}}`;
    const state = states.get(at);
    return state === "double" || state === "heredoc" ? ref : state === "single" ? `'"${ref}"'` : `"${ref}"`;
  });
  return [text, env];
}

/** What an action would send or run with the sample run, as the server's `preview` gives it: a message filled, a host
 *  command as it runs with its variables after it (and why it would not run when it is longer than the host command takes),
 *  an MCP call's arguments as JSON. */
function previewOf(action: RuleItem["actions"][number], run: Sample, slug: string): RuleTestAnswer["actions"][number] {
  const fill = (text: string) => text.replace(PLACEHOLDER, (_, name: string) => valueOf(name, run, slug));
  try {
    if (action.kind === "telegram") return { kind: action.kind, text: fill(action.text), error: null };
    if (action.kind === "host_command") {
      const [command, env] = hostCommand(action.command, run, slug);
      const text = command + [...env].map(([k, v]) => `\n\n${k}=${v}`).join("");
      // Python's len() counts characters, not UTF-16 units
      if ([...command].length > COMMAND_LIMIT) return { kind: action.kind, text, error: TOO_LONG };
      return { kind: action.kind, text, error: null };
    }
    if (action.kind === "mcp_call") return { kind: action.kind, text: JSON.stringify(fillArgs(action.arguments, fill)), error: null };
    return { kind: action.kind, text: null, error: null };
  } catch (e) {
    return { kind: action.kind, text: null, error: (e as Error).message };
  }
}

/** The answer of the rule test to the form it was sent (rules/engine.py `try_rule`): its own conditions tested and its own
 *  actions filled from the sample run, so a rule with a host command shows that command too. */
export function ruleTestAnswerFor(body: RuleTestBody, now = nowSeconds()): RuleTestAnswer {
  const run = sampleRun(now);
  const conditions = (body.conditions ?? []).map((c) => holds(c, run));
  return {
    run: { id: run.id, status: run.status, started: run.started, summary: run.summary },
    matches: conditions.every((c) => c.holds),
    conditions,
    actions: (body.actions ?? []).map((a) => previewOf(a, run, body.check_slug)),
  };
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
