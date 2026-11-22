// Invented data for the Benchmarks page: the setup (judge, roles, categories), the backends with their models, and runs in
// every state (running, done with a fit and a misfit, failed, stopped). Model names and URLs are made up.
import type { Schemas } from "../../../src/api";
import type { ApiResponse } from "../types";

export type Setup = ApiResponse<"/api/benchmarks/setup">;
export type Run = Schemas["Run"];
export type ModelRun = Schemas["ModelRun"];
export type ModelDetail = Schemas["ModelDetail"];
export type BackendList = ApiResponse<"/api/benchmarks/backends">;

const nowSeconds = () => Math.floor(Date.now() / 1000);

export function makeSetup(over: Partial<Setup> = {}): Setup {
  return {
    judge_base_url: "",
    judge_model: "test-judge",
    pass_score: 80,
    running_run_id: null,
    levels: ["auto", "none", "low", "medium", "high"],
    categories: [
      { id: "tools", label: "Tool calls", scenarios: 4, judged: false, played_as: "chat" },
      { id: "dialog_short", label: "Short dialogs", scenarios: 3, judged: true, played_as: "chat" },
      { id: "decisions", label: "Decisions", scenarios: 2, judged: false, played_as: "chat" },
      { id: "decide_domain", label: "Chat domain pick", scenarios: 14, judged: false, played_as: "decision" },
      { id: "decide_marks", label: "Command labels", scenarios: 17, judged: false, played_as: "decision" },
    ],
    roles: [
      { id: "worker", text: "Runs the jobs: reads output, calls tools, summarises.", categories: ["tools"], played_as: "chat" },
      { id: "main", text: "Talks to the owner and uses tools.", categories: ["tools", "dialog_short"], played_as: "chat" },
      { id: "decision", text: "Decides what an alert needs.", categories: ["decisions"], played_as: "chat" },
      { id: "decision_model", text: "Makes the small calls: domain picks, command labels.", categories: ["decide_domain", "decide_marks"], played_as: "decision" },
    ],
    ...over,
  };
}

export function makeBackends(): BackendList {
  return {
    items: [
      { base_url: "http://llm.test:11434/v1", used_by: ["Main model", "Worker model"], models: ["test-small", "test-large", "test-judge"], error: null },
    ],
  };
}

export type LevelRun = Schemas["LevelRun"];
export type LevelName = NonNullable<LevelRun["level"]>;

/** What the results of the model's one level are, said at the model: the usual way to make a model with a single level.
 *  scores / speed / verdict all null (a model not started) gives it no level at all. */
type OneLevel = Pick<LevelRun, "scores" | "speed" | "verdict" | "invalid" | "summary"> & { level: LevelRun["level"] };

export function makeLevel(over: Partial<LevelRun> = {}): LevelRun {
  return {
    id: 110,
    position: 1,
    level: "auto",
    scores: { tools: 91.7, dialog_short: 84.0, decisions: 100 },
    speed: { tokens_per_s: 42.5, ttft_ms: 380, wall_s: 312.4, requests: 28, completion_tokens: 6100 },
    verdict: {
      worker: { fits: true, reason: "Tool calls reach the pass score (92 of 80)." },
      main: { fits: true, reason: "Tool calls and short dialogs reach the pass score." },
      decision: { fits: true, reason: "Decisions reach the pass score (100 of 80)." },
    },
    invalid: null,
    summary: { score: 91.9, pass_rate: 75, median_s: 12.4, tokens_out: 6100, reasoning_chars: 0, empty: 0, limit: 0, failed: 0 },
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
    position: 1,
    base_url: "http://llm.test:11434/v1",
    model: "test-large",
    role: "chat",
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
    error: null,
    models: [
      makeModel(),
      makeModel({
        id: 12,
        position: 2,
        model: "test-small",
        scores: { tools: 50, dialog_short: 62.5, decisions: 80 },
        speed: { tokens_per_s: 118, ttft_ms: 90, wall_s: 64, requests: 30, completion_tokens: 5200 },
        verdict: {
          worker: { fits: false, reason: "Tool calls score 50, the pass score is 80." },
          main: { fits: false, reason: "Tool calls score 50, the pass score is 80." },
          decision: { fits: true, reason: "Decisions reach the pass score (80 of 80)." },
        },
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
        scores: { decide_domain: 92.9, decide_marks: 64.7 },
        speed: { tokens_per_s: 160, ttft_ms: 60, wall_s: 21, requests: 31, completion_tokens: 900 },
        verdict: { decision_model: { fits: false, reason: "Command labels score 65, the pass score is 80." } },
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
  const score = (s: number) => ({ tools: s, dialog_short: s, decisions: s });
  const fits = (ok: boolean, reason: string) => ({ worker: { fits: ok, reason }, main: { fits: ok, reason }, decision: { fits: ok, reason } });
  const speed = (tps: number, wall: number) => ({ tokens_per_s: tps, ttft_ms: 300, wall_s: wall, requests: 30, completion_tokens: 4000 });
  return makeRun({
    id: 6,
    levels: ["none", "medium", "high"],
    models: [
      makeModel({
        id: 61,
        run_id: 6,
        levels: [
          makeLevel({ id: 611, position: 1, level: "none", scores: score(70), speed: speed(60, 100), verdict: fits(false, "Tool calls score 70, the pass score is 80."), summary: { score: 70, pass_rate: 50, median_s: 8.5, tokens_out: 3000, reasoning_chars: 0, empty: 0, limit: 0, failed: 0 } }),
          makeLevel({ id: 612, position: 2, level: "medium", scores: score(90), speed: speed(45, 240), verdict: fits(true, "Every category reaches 80; weakest Tool calls 90."), summary: { score: 90, pass_rate: 100, median_s: 21.3, tokens_out: 9800, reasoning_chars: 15200, empty: 0, limit: 0, failed: 0 } }),
          makeLevel({ id: 613, position: 3, level: "high", scores: score(60), speed: speed(30, 900), verdict: fits(false, "Tool calls score 60, the pass score is 80."), summary: { score: 60, pass_rate: 25, median_s: 88.1, tokens_out: 41000, reasoning_chars: 120500, empty: 2, limit: 3, failed: 1 } }),
        ],
      }),
      makeModel({
        id: 62,
        run_id: 6,
        position: 2,
        model: "test-small",
        levels_note: "Does not think: played once, at none.",
        levels: [makeLevel({ id: 621, level: "none", scores: score(50), speed: speed(118, 64), verdict: fits(false, "Tool calls score 50, the pass score is 80."), summary: { score: 50, pass_rate: 0, median_s: 3.2, tokens_out: 1900, reasoning_chars: 0, empty: 0, limit: 0, failed: 0 } })],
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
