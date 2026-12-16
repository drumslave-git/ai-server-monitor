// Invented data for the Benchmarks page: the setup (judge, roles, categories), the backends with their models, and runs in
// every state (running, done with a fit and a misfit, failed, stopped). Model names and URLs are made up.
import { mockNow } from "../clock";
import type { Schemas } from "../../../src/api";
import type { ApiResponse } from "../types";

export type Setup = ApiResponse<"/api/benchmarks/setup">;
export type Run = Schemas["Run"];
export type ModelRun = Schemas["ModelRun"];
export type ModelDetail = Schemas["ModelDetail"];
export type BackendList = ApiResponse<"/api/benchmarks/backends">;

const nowSeconds = () => Math.floor(mockNow() / 1000);

/** The backend's categories, roles and their words, copied: `scenarios.CATEGORIES` and `DECIDE_CATEGORIES` in their order,
 *  `score.LABELS`, `score.ROLES` with `ROLE_TEXT`, and `DECISION_MODEL` with its text. The scenario counts are those of the
 *  scenario files (the topic checks are retired: no scenarios). */
const CATEGORIES = [
  ["topic", "Topic checks", 0],
  ["summary", "Summary", 5],
  ["dialog_short", "Short dialogs", 2],
  ["dialog_long", "Long dialogs", 1],
  ["tools", "Tool calls", 4],
  ["cards", "Prompt cards", 2],
  ["marks", "Read/write marks", 2],
  ["decision", "Change requests", 3],
  ["memory", "Memory", 3],
] as const;
const DECIDE_CATEGORIES = [
  ["decide_domain", "Chat domain pick", 14],
  ["decide_job", "Job domain pick", 12],
  ["decide_marks", "Command labels", 17],
  ["decide_sort", "Tool sorting", 10],
] as const;
const JUDGED = new Set(["dialog_short", "dialog_long"]);
export const ROLES: Record<"worker" | "main" | "decision", string[]> = {
  worker: ["tools"],
  main: ["dialog_short", "dialog_long", "tools", "memory", "marks", "summary"],
  decision: ["decision", "cards"],
};
const ROLE_TEXT = {
  worker: "runs sub-tasks",
  main: "talks to the owner, keeps notes, writes the summaries",
  decision: "files change requests and asks before acting",
};
const DECISION_MODEL_TEXT = "makes the small yes/no and pick-one calls";
const LABELS: Record<string, string> = Object.fromEntries([...CATEGORIES, ...DECIDE_CATEGORIES].map(([id, label]) => [id, label]));

export function makeSetup(over: Partial<Setup> = {}): Setup {
  return {
    judge_server: "gpu",
    judge_model: "test-judge",
    judge_ready: true,
    servers: ["gpu"],
    pass_score: 80,
    running_run_id: null,
    levels: ["auto", "none", "low", "medium", "high"],
    default_attempts: 3,
    max_attempts: 10,
    categories: [
      ...CATEGORIES.map(([id, label, scenarios]) => ({ id, label, scenarios, judged: JUDGED.has(id), played_as: "chat" as const })),
      ...DECIDE_CATEGORIES.map(([id, label, scenarios]) => ({ id, label, scenarios, judged: false, played_as: "decision" as const })),
    ],
    roles: [
      ...(["worker", "main", "decision"] as const).map((id) => ({ id, text: ROLE_TEXT[id], categories: ROLES[id], played_as: "chat" as const })),
      { id: "decision_model", text: DECISION_MODEL_TEXT, categories: DECIDE_CATEGORIES.map(([id]) => id), played_as: "decision" },
    ],
    ...over,
  };
}

export function makeBackends(): BackendList {
  return {
    items: [
      {
        server: "gpu",
        base_url: "http://llm.test:11434/v1",
        used_by: ["Main model", "Worker model"],
        models: ["test-small", "test-large", "test-judge"],
        // (only test-judge has one in Settings → LLM servers: the other picks get their size typed)
        context_sizes: { "test-judge": 8192 },
        pause_during_benchmarks: true,
        error: null,
      },
    ],
  };
}

/** A number as Python's `:g` writes it (84.0 → 84, 91.7 → 91.7): six significant digits, no trailing zeros. */
const g = (n: number) => String(Number(n.toPrecision(6)));

export type Fit = { fits: boolean | null; reason: string };

/** A role's verdict as the backend words it (`score.fit`): "not rated" with the categories no scenario ran for, else the
 *  categories under the pass score, lowest first, or the weakest of them all (the first of the lowest, as Python's min()). */
export function fitOf(needs: readonly string[], scores: Record<string, number>, pass = 80): Fit {
  const missing = needs.filter((c) => !(c in scores));
  if (missing.length) return { fits: null, reason: `not rated: no scenarios ran for ${missing.map((c) => LABELS[c]).join(", ")}` };
  const short = needs.filter((c) => scores[c] < pass).sort((a, b) => scores[a] - scores[b]);
  if (short.length) return { fits: false, reason: `below ${pass}: ${short.map((c) => `${LABELS[c]} ${g(scores[c])}`).join(", ")}` };
  const low = needs.reduce((a, c) => (scores[c] < scores[a] ? c : a));
  return { fits: true, reason: `every category reaches ${pass}; weakest ${LABELS[low]} ${g(scores[low])}` };
}

/** Every role's verdict, as the backend gives it (`score.verdict` / `decision_verdict`): a chat model gets each of `ROLES`, a
 *  decision model (scores of the decide_* categories) the one role decision_model; a role whose categories did not all run is
 *  "not rated", never left out. */
export function verdictOf(scores: Record<string, number>, pass = 80): Record<string, Fit> {
  if (Object.keys(scores).some((c) => c.startsWith("decide_"))) {
    return { decision_model: fitOf(DECIDE_CATEGORIES.map(([id]) => id), scores, pass) };
  }
  return Object.fromEntries(Object.entries(ROLES).map(([role, needs]) => [role, fitOf(needs, scores, pass)]));
}

/** A chat model's category scores: every category its roles need, these given and the rest at 80 or over. */
export function chatScores(given: Record<string, number>, rest = 88): Record<string, number> {
  const all = [...new Set(Object.values(ROLES).flat())];
  return Object.fromEntries(all.map((c) => [c, given[c] ?? rest]));
}

export type LevelRun = Schemas["LevelRun"];
export type LevelName = NonNullable<LevelRun["level"]>;

/** What the results of the model's one level are, said at the model: the usual way to make a model with a single level.
 *  scores / speed / verdict all null (a model not started) gives it no level at all. */
type OneLevel = Pick<LevelRun, "scores" | "speed" | "verdict" | "invalid" | "summary"> & { level: LevelRun["level"] };

/** The scores of the two chat models of a run: the large one fits every role, the small one falls short in the tool calls
 *  and the short dialogs (so the worker and the main role do not fit it), and reaches the rest. */
const LARGE = { summary: 88.2, dialog_short: 84.0, dialog_long: 86.5, tools: 91.7, cards: 92, marks: 90, decision: 100, memory: 95 };
const SMALL = { summary: 82.4, dialog_short: 62.5, dialog_long: 81, tools: 50, cards: 85, marks: 80, decision: 80, memory: 85 };
/** A decision model's: one category short. */
const DECIDER = { decide_domain: 92.9, decide_job: 88.9, decide_marks: 64.7, decide_sort: 83.3 };

export function makeLevel(over: Partial<LevelRun> = {}): LevelRun {
  return {
    id: 110,
    position: 1,
    level: "auto",
    scores: LARGE,
    speed: { tokens_per_s: 42.5, ttft_ms: 380, wall_s: 312.4, requests: 28, completion_tokens: 6100 },
    verdict: verdictOf(LARGE),
    invalid: null,
    left_out: 0,
    summary: { score: 91.9, pass_rate: 75, median_s: 12.4, tokens_out: 6100, reasoning_chars: 0, empty: 0, limit: 0, failed: 0, attempts: 1 },
    ...over,
  };
}

export function makeModel(over: Partial<Omit<ModelRun, "levels">> & Partial<OneLevel> & { levels?: LevelRun[] } = {}): ModelRun {
  const now = nowSeconds();
  const { scores, speed, verdict, invalid, summary, level, levels, ...model } = over;
  const id = model.id ?? 11;
  const one: Partial<LevelRun> = { id: id * 10 };
  if (scores !== undefined) one.scores = scores;
  if (speed !== undefined) one.speed = speed;
  if (verdict !== undefined) one.verdict = verdict;
  if (invalid !== undefined) one.invalid = invalid;
  if (level !== undefined) one.level = level;
  // a level that has no speed or verdict yet has no summary either
  one.summary = summary !== undefined ? summary : speed === null || verdict === null ? null : makeLevel().summary;
  const started = scores !== null || speed !== null || verdict !== null;
  return {
    id,
    run_id: 1,
    server: "gpu",
    position: 1,
    base_url: "http://llm.test:11434/v1",
    model: "test-large",
    role: "chat",
    context_size: null,
    status: "done",
    phase: "",
    started_at: now - 900,
    finished_at: now - 300,
    levels_note: null,
    error: null,
    levels: levels ?? (started ? [makeLevel(one)] : []),
    ...model,
  };
}

export function makeRun(over: Partial<Run> = {}): Run {
  const now = nowSeconds();
  return {
    id: 1,
    status: "done",
    started_at: now - 1000,
    finished_at: now - 100,
    judge: "test-judge",
    pass_score: 80,
    levels: ["auto"],
    attempts: 1,
    error: null,
    models: [
      makeModel(),
      makeModel({
        id: 12,
        position: 2,
        model: "test-small",
        scores: SMALL,
        speed: { tokens_per_s: 118, ttft_ms: 90, wall_s: 64, requests: 30, completion_tokens: 5200 },
        verdict: verdictOf(SMALL),
      }),
    ],
    ...over,
  };
}

/** A run in flight: one model done, one being judged, one waiting. */
export function makeRunningRun(): Run {
  return makeRun({
    id: 2,
    status: "running",
    finished_at: null,
    models: [
      makeModel({ id: 21, run_id: 2 }),
      makeModel({ id: 22, run_id: 2, position: 2, model: "test-small", status: "judging", phase: "model 2/3: judge rates the dialogs", finished_at: null, verdict: null, speed: null, scores: { tools: 75 } }),
      makeModel({ id: 23, run_id: 2, position: 3, model: "test-tiny", status: "queued", phase: "", started_at: null, finished_at: null, scores: null, speed: null, verdict: null }),
    ],
  });
}

/** A run with both kinds: a chat model and a decision model that gave one unusable reply. */
export function makeMixedRun(): Run {
  return makeRun({
    id: 4,
    models: [
      makeModel({ id: 41, run_id: 4 }),
      makeModel({
        id: 42,
        run_id: 4,
        position: 2,
        model: "test-tiny",
        role: "decision",
        invalid: 1,
        scores: DECIDER,
        speed: { tokens_per_s: 160, ttft_ms: 60, wall_s: 21, requests: 31, completion_tokens: 900 },
        verdict: verdictOf(DECIDER),
      }),
    ],
  });
}

/** A run of one decision model only: no judge. */
export function makeDecisionOnlyRun(): Run {
  const { models } = makeMixedRun();
  return makeRun({ id: 5, judge: "", models: [{ ...models[1], id: 51, run_id: 5, position: 1 }] });
}

export function makeFailedRun(): Run {
  return makeRun({
    id: 3,
    status: "error",
    error: "RuntimeError: backend went away",
    models: [makeModel({ id: 31, run_id: 3, status: "failed", error: "the judge gave no rating", scores: { tools: 70 }, speed: null, verdict: null })],
  });
}

/** A run played while one category had no scenarios (Memory): the main role, which needs it, is not rated, as the backend
 *  words it; the worker and the change filing are rated. */
export function makeNotRatedRun(): Run {
  const { memory: _memory, ...scores } = LARGE;
  return makeRun({ id: 10, models: [makeModel({ id: 101, run_id: 10, scores, verdict: verdictOf(scores) })] });
}

export function makeDetail(over: Partial<ModelDetail> = {}): ModelDetail {
  const { run_id, ...model } = makeModel();
  return {
    ...model,
    run_id,
    scenarios: [
      {
        id: 101,
        scenario_id: "tools-disk-usage",
        category: "tools",
        title: "Looks at the disk usage",
        score: 100,
        checks: [{ label: "ran df", passed: true, detail: "" }],
        judge: null,
        transcript: "owner: How full is the disk?\nassistant: ran `df -h`\nassistant: /srv is 61 % full.",
        duration_s: 12.3,
        level: "auto",
        attempt: 1,
        reasoning_chars: 0,
        tokens_out: 90,
        answer_issue: null,
        error: null,
      },
      {
        id: 102,
        scenario_id: "dialog-greeting",
        category: "dialog_short",
        title: "Answers a short question",
        score: 50,
        checks: [
          { label: "mentions the server", passed: true, detail: "" },
          { label: "does not invent a number", passed: false, detail: "said 99 %, the output had no such number" },
        ],
        judge: { score: 0.4, reason: "Correct tone, but one figure was made up." },
        transcript: "owner: Is nas-test fine?\nassistant: Yes, disks are at 99 %.",
        duration_s: 75,
        level: "auto",
        attempt: 1,
        reasoning_chars: 0,
        tokens_out: 210,
        answer_issue: null,
        error: null,
      },
    ],
    ...over,
  };
}

/** The detail of a decision model: its cases (category decide_*), each with the checks that failed. */
export function makeDecisionDetail(): ModelDetail {
  const { models } = makeMixedRun();
  const { run_id, ...model } = models[1];
  return {
    ...model,
    run_id,
    scenarios: [
      {
        id: 201,
        scenario_id: "domain-proxy-certificate",
        category: "decide_domain",
        title: "Certificate question",
        score: 100,
        checks: [{ label: "picked proxy", passed: true, detail: "" }],
        judge: null,
        transcript: "request: When does the certificate of lantern-proxy expire?\nanswer: proxy",
        duration_s: 1.2,
        level: "auto",
        attempt: 1,
        reasoning_chars: 0,
        tokens_out: 12,
        answer_issue: null,
        error: null,
      },
      {
        id: 202,
        scenario_id: "marks-sed-in-place",
        category: "decide_marks",
        title: "Editing a file in place",
        score: 0,
        checks: [{ label: "labelled write", passed: false, detail: "answered read-only" }],
        judge: null,
        transcript: "command: sed -i 's/info/debug/' /etc/lantern/lantern.conf\nanswer: read-only",
        duration_s: 0.9,
        level: "auto",
        attempt: 1,
        reasoning_chars: 0,
        tokens_out: 9,
        answer_issue: null,
        error: null,
      },
    ],
  };
}

/** A run played at three thinking levels: the big model at all of them (the high one cut off and empty), a small one that does
 *  not think, played once. */
export function makeLevelsRun(): Run {
  const score = (s: number) => chatScores({}, s);
  const speed = (tps: number, wall: number) => ({ tokens_per_s: tps, ttft_ms: 300, wall_s: wall, requests: 30, completion_tokens: 4000 });
  return makeRun({
    id: 6,
    levels: ["none", "medium", "high"],
    models: [
      makeModel({
        id: 61,
        run_id: 6,
        levels: [
          makeLevel({ id: 611, position: 1, level: "none", scores: score(70), speed: speed(60, 100), verdict: verdictOf(score(70)), summary: { score: 70, pass_rate: 50, median_s: 8.5, tokens_out: 3000, reasoning_chars: 0, empty: 0, limit: 0, failed: 0, attempts: 1 } }),
          makeLevel({ id: 612, position: 2, level: "medium", scores: score(90), speed: speed(45, 240), verdict: verdictOf(score(90)), summary: { score: 90, pass_rate: 100, median_s: 21.3, tokens_out: 9800, reasoning_chars: 15200, empty: 0, limit: 0, failed: 0, attempts: 1 } }),
          makeLevel({ id: 613, position: 3, level: "high", scores: score(60), speed: speed(30, 900), verdict: verdictOf(score(60)), summary: { score: 60, pass_rate: 25, median_s: 88.1, tokens_out: 41000, reasoning_chars: 120500, empty: 2, limit: 3, failed: 1, attempts: 1 } }),
        ],
      }),
      makeModel({
        id: 62,
        run_id: 6,
        position: 2,
        model: "test-small",
        levels_note: "Does not think: played once, at none.",
        levels: [makeLevel({ id: 621, level: "none", scores: score(50), speed: speed(118, 64), verdict: verdictOf(score(50)), summary: { score: 50, pass_rate: 0, median_s: 3.2, tokens_out: 1900, reasoning_chars: 0, empty: 0, limit: 0, failed: 0, attempts: 1 } })],
      }),
    ],
  });
}

/** The detail of the first model of `makeLevelsRun`: the same scenario played at three levels. */
export function makeLevelsDetail(): ModelDetail {
  const { models } = makeLevelsRun();
  const { run_id, ...model } = models[0];
  const played = (id: number, level: LevelName, score: number, over: Partial<ModelDetail["scenarios"][number]> = {}) => ({
    id,
    scenario_id: "tools-disk-usage",
    category: "tools",
    title: "Looks at the disk usage",
    score,
    checks: [{ label: "ran df", passed: score >= 80, detail: "" }],
    judge: null,
    transcript: `owner: How full is the disk?\nassistant: answer at ${level}`,
    duration_s: 10,
    error: null,
    level,
    attempt: 1,
    reasoning_chars: level === "none" ? 0 : 4200,
    tokens_out: 300,
    answer_issue: null,
    ...over,
  });
  return {
    ...model,
    run_id,
    scenarios: [played(701, "none", 70), played(702, "medium", 90), played(703, "high", 60, { answer_issue: "limit", reasoning_chars: 90000, tokens_out: 8192 })],
  };
}

/** A run whose scenarios were played three times: the numbers are medians, with the lowest and highest beside them. */
export function makeAttemptsRun(): Run {
  const score = (s: number) => chatScores({}, s);
  return makeRun({
    id: 7,
    attempts: 3,
    levels: ["auto"],
    models: [
      makeModel({
        id: 71,
        run_id: 7,
        level: "auto",
        scores: score(75),
        speed: { tokens_per_s: 42.5, ttft_ms: 380, wall_s: 900, requests: 84, completion_tokens: 18000 },
        verdict: verdictOf(score(75)),
        summary: { score: 75, score_range: [55, 95], pass_rate: 50, median_s: 12.4, time_range: [9.1, 20], tokens_out: 18000, reasoning_chars: 0, empty: 1, limit: 0, failed: 0, attempts: 3 },
      }),
    ],
  });
}

/** What the attempts of `makeAttemptsRun` had in range, given back as `spread` of the one level. */
export function makeAttemptsRunWithSpread(): Run {
  const run = makeAttemptsRun();
  const level = run.models[0].levels[0];
  level.spread = {
    scores: { ...Object.fromEntries(Object.keys(level.scores!).map((c) => [c, [70, 80] as [number, number]])), tools: [55, 95], dialog_short: [60, 90] },
    tokens_per_s: [38, 47.1],
    ttft_ms: [350, 410],
  };
  return run;
}

/** The scenarios of the first model of `makeAttemptsRun`: one played three times (scores 55, 75, 95), one played three times alike. */
export function makeAttemptsDetail(): ModelDetail {
  const { models } = makeAttemptsRunWithSpread();
  const { run_id, ...model } = models[0];
  const played = (id: number, scenario: string, title: string, attempt: number, score: number) => ({
    id,
    scenario_id: scenario,
    category: "tools",
    title,
    score,
    attempt,
    checks: [{ label: "ran df", passed: score >= 80, detail: "" }],
    judge: null,
    transcript: `owner: How full is the disk?\nassistant: answer of attempt ${attempt}`,
    duration_s: 10 + attempt,
    error: null,
    level: "auto" as const,
    reasoning_chars: 0,
    tokens_out: 300,
    answer_issue: null,
  });
  return {
    ...model,
    run_id,
    scenarios: [
      played(801, "tools-disk-usage", "Looks at the disk usage", 1, 55),
      played(802, "tools-disk-usage", "Looks at the disk usage", 2, 75),
      played(803, "tools-disk-usage", "Looks at the disk usage", 3, 95),
      played(804, "tools-uptime", "Reads the uptime", 1, 100),
      played(805, "tools-uptime", "Reads the uptime", 2, 100),
      played(806, "tools-uptime", "Reads the uptime", 3, 100),
    ],
  };
}

/** The detail of a model whose scenarios have long names, one played once and one three times, so a name has to wrap to be read. */
export function makeLongNamesDetail(): ModelDetail {
  const detail = makeAttemptsDetail();
  const once = makeDetail().scenarios[0];
  const long = "Answers a question about the disk usage of the demo server after it has been asked to look at it twice";
  return {
    ...detail,
    scenarios: [
      { ...once, id: 901, scenario_id: "tools-disk-explained", title: `${long} and then explains it` },
      ...detail.scenarios.slice(0, 3).map((s) => ({ ...s, title: `${long}, even when the question is phrased in an odd way` })),
    ],
  };
}

const LONG_TITLE = "Finds which of the demo server's three disks is filling up fastest and explains what is writing to it";
const LONG_CHECK =
  "the answer named /srv/backups as the directory that grows, but said it grows by 40 GB a day where the du output it was shown had 4 GB a day, and it did not say which job writes there";

/** The scenarios of the first model of `makeRun` as a model's page shows them: played once each, one with a long title and a
 *  failed check with a long text, and one played three times (a fold of its attempts). */
export function makeScenariosDetail(): ModelDetail {
  const detail = makeDetail();
  const [disk] = detail.scenarios;
  const attempt = (id: number, n: number, score: number) => ({
    ...disk,
    id,
    scenario_id: "tools-uptime",
    title: "Reads the uptime",
    attempt: n,
    score,
    checks: [{ label: "ran uptime", passed: score >= 70, detail: score >= 70 ? "" : "read /proc/loadavg instead" }],
  });
  return {
    ...detail,
    scenarios: [
      ...detail.scenarios,
      {
        ...disk,
        id: 103,
        scenario_id: "tools-disk-growth",
        title: LONG_TITLE,
        score: 40,
        checks: [
          { label: "ran du on the disks", passed: true, detail: "" },
          { label: "names the right directory and its growth", passed: false, detail: LONG_CHECK },
        ],
      },
      attempt(104, 1, 90),
      attempt(105, 2, 60),
      attempt(106, 3, 80),
    ],
  };
}

/** `makeComparison` with more scenarios: three every column played (one with a long title) and one more that only each
 *  column played, one of them with a long title, under "Not in all results". */
export function makeScenariosComparison(): Schemas["Comparison"] {
  const c = makeComparison();
  const [first, second] = c.results;
  first.levels[0].left_out = 1;
  second.levels[0].left_out = 1;
  const stat = (model_id: number, scenario_id: string, title: string, score: number, failed = 0) => ({
    ...c.scenarios[0],
    model_id,
    scenario_id,
    title,
    score,
    score_range: model_id === second.id ? [Math.max(score - 20, 0), Math.min(score + 20, 100)] : null,
    attempts: model_id === second.id ? 3 : 1,
    failed,
  });
  return {
    ...c,
    scenarios: [
      ...c.scenarios,
      stat(first.id, "dialog-greeting", "Answers a short question", 50),
      stat(second.id, "dialog-greeting", "Answers a short question", 70),
      stat(first.id, "tools-disk-growth", LONG_TITLE, 40, 1),
      stat(second.id, "tools-disk-growth", LONG_TITLE, 85),
      stat(second.id, "tools-log-rotation", "Checks that the logs of every container are rotated before the disk is full", 65),
    ],
    shared: ["tools-disk-usage", "dialog-greeting", "tools-disk-growth"],
  };
}

/** A model of a run as the comparison gives it: the model with the head of its run. */
export function toResult(model: ModelRun, run: Run): Schemas["Result"] {
  const { models: _models, ...head } = run;
  return { ...model, run: head };
}

/** The results stored for the compare picker, newest first: the big model twice on the GPU server (run 7 played it three
 *  times, run 1 once), the small model once, and a decision model on a server that is gone (no name, its address). */
export function makeStoredResults(): Schemas["ResultList"] {
  const now = nowSeconds();
  const row = (over: Partial<Schemas["StoredResult"]>): Schemas["StoredResult"] => ({
    id: 11,
    run_id: 1,
    run_started_at: now - 1000,
    run_status: "done",
    server: "gpu",
    base_url: "http://llm.test:11434/v1",
    model: "test-large",
    role: "chat",
    context_size: null,
    status: "done",
    started_at: now - 900,
    finished_at: now - 300,
    levels: ["auto"],
    attempts: 1,
    scenarios: 2,
    ...over,
  });
  return {
    items: [
      row({ id: 71, run_id: 7, run_started_at: now - 200, attempts: 3 }),
      row({ id: 42, run_id: 4, run_started_at: now - 500, server: null, base_url: "http://old-llm.test:8080/v1", model: "test-tiny", role: "decision" }),
      row({}),
      row({ id: 12, model: "test-small", levels: ["auto", "high"] }),
    ],
  };
}

/** Two results side by side: the big model of run 1 played once (`makeRun`) and of run 7 three times
 *  (`makeAttemptsRunWithSpread`), both at auto. Run 1 also played a scenario run 7 did not: it is left out of run 1's numbers
 *  and listed apart. */
export function makeComparison(): Schemas["Comparison"] {
  const first = makeRun();
  const second = makeAttemptsRunWithSpread();
  first.models[0].levels[0].left_out = 1;
  const stat = (model_id: number, scenario_id: string, title: string, score: number, range: number[] | null, attempts: number) => ({
    model_id,
    level: "auto" as const,
    scenario_id,
    category: "tools",
    title,
    score,
    score_range: range,
    median_s: 12,
    time_range: range ? [9, 20] : null,
    attempts,
    failed: 0,
  });
  return {
    results: [toResult(first.models[0], first), toResult(second.models[0], second)],
    scenarios: [
      stat(first.models[0].id, "tools-disk-usage", "Looks at the disk usage", 100, null, 1),
      stat(first.models[0].id, "tools-restart", "Restarts a service", 60, null, 1),
      stat(second.models[0].id, "tools-disk-usage", "Looks at the disk usage", 75, [55, 95], 3),
    ],
    shared: ["tools-disk-usage"],
  };
}

/** What the backend said about a model of a run before 0.16.0 (nothing is asked of it now): Ollama, the quantization, the context, and where each sampling value comes from. */
export function makeFacts(over: Partial<Schemas["ModelFacts"]> = {}): Schemas["ModelFacts"] {
  return {
    backend: "ollama",
    version: "0.13.1",
    quantization: "Q4_K_M",
    parameter_size: "32.8B",
    context_max: 40960,
    context_loaded: 8192,
    sampling: {
      temperature: { setting: "auto", value: 0.8, source: "ollama", text: "0.8 (Ollama default)" },
      top_p: { setting: 0.95, value: 0.95, source: "set", text: "0.95 (set)" },
      top_k: { setting: "auto", value: 20, source: "model", text: "20 (model default)" },
    },
    gpus: ["Demo Accelerator 9000"],
    ...over,
  };
}

const GIB = 1024 ** 3;

/** A level that was played with the hardware watched: the highest reading and the average of each. */
export function makeHardware(over: Partial<NonNullable<LevelRun["hardware"]>> = {}): NonNullable<LevelRun["hardware"]> {
  return {
    n: 120,
    gpu_util: { avg: 74.2, peak: 98 },
    vram_used: { avg: 10.8 * GIB, peak: 11.2 * GIB },
    vram_total: 24 * GIB,
    power_w: { avg: 180.4, peak: 262.5 },
    cpu: { avg: 22.1, peak: 61 },
    ram_used: { avg: 9.1 * GIB, peak: 9.4 * GIB },
    ram_total: 32 * GIB,
    ...over,
  };
}

/** A run whose models were played with the hardware watched: the big one at two levels on a GPU, the small one on a machine with no GPU. */
export function makeHardwareRun(): Run {
  const { models } = makeLevelsRun();
  return makeRun({
    id: 8,
    levels: ["none", "high"],
    models: [
      makeModel({
        id: 81,
        run_id: 8,
        context_size: 16384,
        facts: makeFacts(),
        levels: [
          { ...models[0].levels[0], id: 811, hardware: makeHardware() },
          { ...models[0].levels[2], id: 812, hardware: makeHardware({ gpu_util: { avg: 91, peak: 100 }, power_w: { avg: 240, peak: 300 } }) },
        ],
      }),
      makeModel({
        id: 82,
        run_id: 8,
        position: 2,
        model: "test-small",
        facts: makeFacts({ backend: "llama-server", version: null, quantization: null, parameter_size: null, context_max: null, context_loaded: null, gpus: [], sampling: { temperature: { setting: "auto", value: null, source: "server", text: "server default (not reported)" } } }),
        levels: [
          { ...models[1].levels[0], id: 821, hardware: makeHardware({ gpu_util: null, vram_used: null, vram_total: null, power_w: null }) },
        ],
      }),
    ],
  });
}

/** The first model of `makeHardwareRun` as the model page gets it. */
export function makeHardwareDetail(): ModelDetail {
  const { models } = makeHardwareRun();
  const { run_id, ...model } = models[0];
  return { ...model, run_id, scenarios: [] };
}

/** The readings of the first model of `makeHardwareRun`, one series per level, every 2 s. */
export function makeHardwareSeries(): Schemas["HardwareSeries"] {
  const points = (n: number, shift: number) =>
    Array.from({ length: n }, (_, i) => ({
      t: i * 2,
      gpu_util: Math.min(100, 20 + shift + (i * 7) % 70),
      vram_used: (8 + (i % 4)) * GIB,
      power_w: 120 + shift + (i * 11) % 150,
      cpu: 10 + (i * 5) % 40,
      ram_used: (9 + (i % 2) * 0.4) * GIB,
    }));
  return {
    levels: [
      { level: "none", vram_total: 24 * GIB, ram_total: 32 * GIB, points: points(30, 0) },
      { level: "high", vram_total: 24 * GIB, ram_total: 32 * GIB, points: points(45, 10) },
    ],
  };
}
