// The invented Models answer agrees with itself: a model's totals are what its purposes add up to, in every period, as the
// server's are (lane 6 review: a model's thinking read 300 while its Chat and Job rows read 300 each).
import { describe, expect, it } from "vitest";
import { modelStatsOf } from "../../mocks/fixtures/models";

const COUNTS = ["calls", "errors", "counted_calls", "prompt_tokens", "completion_tokens", "reasoning_tokens", "cache_calls", "cached_tokens", "gen_calls"] as const;

describe("the Models mock", () => {
  for (const period of ["24h", "7d", "30d", "all"] as const) {
    it(`adds a model's purposes up to its totals (${period})`, () => {
      for (const m of modelStatsOf(period).models) {
        for (const key of COUNTS) {
          expect(m.total[key], `${m.model} ${key}`).toBe(m.purposes.reduce((n, p) => n + p[key], 0));
        }
        // a rate only where a purpose has the calls it counts
        expect(m.total.cache_pct == null, `${m.model} cache_pct`).toBe(m.purposes.every((p) => p.cache_pct == null));
        expect(m.total.tokens_per_s == null, `${m.model} tokens_per_s`).toBe(m.purposes.every((p) => p.tokens_per_s == null));
        expect(m.total.ttft_ms == null, `${m.model} ttft_ms`).toBe(m.purposes.every((p) => p.ttft_ms == null));
      }
    });
  }

  it("reads the rates of all a model's calls: its cache reuse, speed and first token lie between its purposes'", () => {
    for (const m of modelStatsOf("24h").models) {
      for (const key of ["cache_pct", "tokens_per_s", "ttft_ms"] as const) {
        const values = m.purposes.map((p) => p[key]).filter((v): v is number => v != null);
        if (values.length === 0) continue;
        expect(m.total[key], `${m.model} ${key}`).toBeGreaterThanOrEqual(Math.min(...values));
        expect(m.total[key], `${m.model} ${key}`).toBeLessThanOrEqual(Math.max(...values));
      }
    }
  });
});
