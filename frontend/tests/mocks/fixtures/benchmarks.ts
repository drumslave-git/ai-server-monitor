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
    categories: [
      { id: "tools", label: "Tool calls", scenarios: 4, judged: false },
      { id: "dialog_short", label: "Short dialogs", scenarios: 3, judged: true },
      { id: "decisions", label: "Decisions", scenarios: 2, judged: false },
    ],
    roles: [
      { id: "worker", text: "Runs the jobs: reads output, calls tools, summarises.", categories: ["tools"] },
      { id: "main", text: "Talks to the owner and uses tools.", categories: ["tools", "dialog_short"] },
      { id: "decision", text: "Decides what an alert needs.", categories: ["decisions"] },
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

export function makeModel(over: Partial<ModelRun> = {}): ModelRun {
  const now = nowSeconds();
  return {
    id: 11,
    run_id: 1,
    position: 1,
    base_url: "http://llm.test:11434/v1",
    model: "test-large",
    status: "done",
    phase: "",
    started_at: now - 900,
    finished_at: now - 300,
    scores: { tools: 91.7, dialog_short: 84.0, decisions: 100 },
    speed: { tokens_per_s: 42.5, ttft_ms: 380, wall_s: 312.4, requests: 28, completion_tokens: 6100 },
    verdict: {
      worker: { fits: true, reason: "Tool calls reach the pass score (92 of 80)." },
      main: { fits: true, reason: "Tool calls and short dialogs reach the pass score." },
      decision: { fits: true, reason: "Decisions reach the pass score (100 of 80)." },
    },
    error: null,
    ...over,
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
        error: null,
      },
    ],
    ...over,
  };
}
