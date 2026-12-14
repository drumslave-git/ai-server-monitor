// The Models page's answer (GET /api/models/stats): invented servers and models, their totals per purpose, and their speed
// hour by hour.
import type { ApiResponse } from "../types";

export type ModelStats = ApiResponse<"/api/models/stats">;
type Totals = ModelStats["models"][number]["total"];

/** Totals of a few calls, each number overridable. */
export const totals = (over: Partial<Totals> = {}): Totals => ({
  calls: 10,
  errors: 0,
  counted_calls: 10,
  prompt_tokens: 40_000,
  completion_tokens: 2_000,
  reasoning_tokens: 300,
  cache_calls: 8,
  cached_tokens: 24_000,
  cache_pct: 75,
  gen_calls: 9,
  tokens_per_s: 41.5,
  ttft_ms: 420,
  ...over,
});

/** The first hour of the invented series (a fixed time, so the charts read the same in every run). */
export const HOUR0 = 1_765_000_800;

type Purpose = ModelStats["models"][number]["purposes"][number];

/** The totals of a model: the sum of its purposes' counts, and its rates from theirs, so the model's row reads the sum of
 *  the rows under it. Cache reuse is the cached tokens over the prompt tokens of the calls that reported them, as the server
 *  works it out; speed and first token are the purposes' weighted by their finished calls (the server divides summed tokens
 *  by summed time, which these invented totals do not keep). */
export function sumOf(purposes: Purpose[]): Totals {
  const sum = (key: keyof Totals) => purposes.reduce((n, p) => n + ((p[key] as number | null) ?? 0), 0);
  const gen = sum("gen_calls");
  const cachePrompt = purposes.reduce((n, p) => n + (p.cache_pct ? (p.cached_tokens * 100) / p.cache_pct : 0), 0);
  const overGen = (key: "tokens_per_s" | "ttft_ms") => purposes.reduce((n, p) => n + (p[key] ?? 0) * p.gen_calls, 0) / gen;
  return {
    calls: sum("calls"),
    errors: sum("errors"),
    counted_calls: sum("counted_calls"),
    prompt_tokens: sum("prompt_tokens"),
    completion_tokens: sum("completion_tokens"),
    reasoning_tokens: sum("reasoning_tokens"),
    cache_calls: sum("cache_calls"),
    cached_tokens: sum("cached_tokens"),
    cache_pct: cachePrompt ? Math.round((1000 * sum("cached_tokens")) / cachePrompt) / 10 : null,
    gen_calls: gen,
    tokens_per_s: gen ? Math.round(10 * overGen("tokens_per_s")) / 10 : null,
    ttft_ms: gen ? Math.round(overGen("ttft_ms")) : null,
  };
}

/** A model with its purposes, its totals their sum (`sumOf`). */
const usage = (server: string, model: string, purposes: Purpose[]) => ({ server, model, total: sumOf(purposes), purposes });

export function makeModelStats(over: Partial<ModelStats> = {}): ModelStats {
  return {
    period: "24h",
    since: HOUR0 - 3600,
    models: [
      usage("rig-one", "test-main", [
        { purpose: "chat", ...totals({ calls: 9, errors: 0, counted_calls: 9, prompt_tokens: 36_000, completion_tokens: 2_400, cache_calls: 7, cached_tokens: 21_000 }) },
        {
          purpose: "job",
          ...totals({ calls: 5, errors: 2, counted_calls: 3, prompt_tokens: 16_000, completion_tokens: 700, cache_calls: 1, cached_tokens: 3_000, cache_pct: 50, gen_calls: 3, tokens_per_s: 30.2, ttft_ms: 600 }),
        },
      ]),
      usage("", "old-small", [
        { purpose: "chat_title", ...totals({ calls: 3, counted_calls: 0, prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, cache_calls: 0, cached_tokens: 0, cache_pct: null, gen_calls: 0, tokens_per_s: null, ttft_ms: null }) },
      ]),
    ],
    speed: [
      { hour: HOUR0, server: "rig-one", model: "test-main", tokens_per_s: 44.1 },
      { hour: HOUR0 + 3600, server: "rig-one", model: "test-main", tokens_per_s: 39.8 },
      { hour: HOUR0 + 7200, server: "rig-one", model: "test-main", tokens_per_s: 40.6 },
      { hour: HOUR0, server: "", model: "old-small", tokens_per_s: null },
    ],
    ...over,
  };
}

/** How many times the calls of the 24 hours each period holds, so a page that asks for another period shows other numbers. */
const PERIOD_TIMES: Record<ModelStats["period"], number> = { "24h": 1, "7d": 7, "30d": 30, all: 90 };

/** The answer for a period: every count of the 24 hours times the period's length (speeds and shares stay as they are), a
 *  model's totals the sum of its purposes' again. */
export function modelStatsOf(period: ModelStats["period"]): ModelStats {
  const times = PERIOD_TIMES[period] ?? 1;
  const COUNTS = ["calls", "errors", "counted_calls", "prompt_tokens", "completion_tokens", "reasoning_tokens", "cache_calls", "cached_tokens", "gen_calls"] as const;
  const scale = (p: Purpose): Purpose => ({ ...p, ...Object.fromEntries(COUNTS.map((key) => [key, p[key] * times])) });
  const stats = makeModelStats({ period });
  return {
    ...stats,
    models: stats.models.map((m) => usage(m.server, m.model, m.purposes.map(scale))),
  };
}
