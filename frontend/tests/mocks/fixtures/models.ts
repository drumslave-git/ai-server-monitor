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

export function makeModelStats(over: Partial<ModelStats> = {}): ModelStats {
  return {
    period: "24h",
    since: HOUR0 - 3600,
    models: [
      {
        server: "rig-one",
        model: "test-main",
        total: totals({ calls: 14, errors: 2, prompt_tokens: 52_000, completion_tokens: 3_100 }),
        purposes: [
          { purpose: "chat", ...totals({ calls: 9, errors: 0, prompt_tokens: 36_000, completion_tokens: 2_400 }) },
          { purpose: "job", ...totals({ calls: 5, errors: 2, prompt_tokens: 16_000, completion_tokens: 700, tokens_per_s: 30.2 }) },
        ],
      },
      {
        server: "",
        model: "old-small",
        total: totals({ calls: 3, counted_calls: 0, prompt_tokens: 0, completion_tokens: 0, cache_calls: 0, cached_tokens: 0, cache_pct: null, gen_calls: 0, tokens_per_s: null, ttft_ms: null }),
        purposes: [
          { purpose: "chat_title", ...totals({ calls: 3, counted_calls: 0, prompt_tokens: 0, completion_tokens: 0, cache_calls: 0, cached_tokens: 0, cache_pct: null, gen_calls: 0, tokens_per_s: null, ttft_ms: null }) },
        ],
      },
    ],
    speed: [
      { hour: HOUR0, server: "rig-one", model: "test-main", calls: 6, tokens_per_s: 44.1, ttft_ms: 400 },
      { hour: HOUR0 + 3600, server: "rig-one", model: "test-main", calls: 5, tokens_per_s: 39.8, ttft_ms: 450 },
      { hour: HOUR0 + 7200, server: "rig-one", model: "test-main", calls: 3, tokens_per_s: 40.6, ttft_ms: 410 },
      { hour: HOUR0, server: "", model: "old-small", calls: 3, tokens_per_s: null, ttft_ms: null },
    ],
    ...over,
  };
}

/** How many times the calls of the 24 hours each period holds, so a page that asks for another period shows other numbers. */
const PERIOD_TIMES: Record<ModelStats["period"], number> = { "24h": 1, "7d": 7, "30d": 30, all: 90 };

/** The answer for a period: the counts of the 24 hours times the period's length (speeds and shares stay as they are). */
export function modelStatsOf(period: ModelStats["period"]): ModelStats {
  const times = PERIOD_TIMES[period] ?? 1;
  const scale = <T extends Totals>(t: T): T => ({
    ...t,
    calls: t.calls * times,
    errors: t.errors * times,
    counted_calls: t.counted_calls * times,
    prompt_tokens: t.prompt_tokens * times,
    completion_tokens: t.completion_tokens * times,
  });
  const stats = makeModelStats({ period });
  return {
    ...stats,
    models: stats.models.map((m) => ({ ...m, total: scale(m.total), purposes: m.purposes.map(scale) })),
  };
}
