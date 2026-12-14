// The invented benchmark runs tell one story: each role's verdict reads the scores the same level shows. A verdict is read
// back from its words here (not made again by the fixtures' own helper), as the backend words it (`score.fit`): "below 80:
// <category> <score>, …" for every category under the pass score, lowest first, or "every category reaches 80; weakest
// <category> <score>" for the lowest of the role's categories; a score as Python's `:g` writes it.
import { describe, expect, it } from "vitest";
import {
  makeAttemptsRun,
  makeAttemptsRunWithSpread,
  makeComparison,
  makeDecisionOnlyRun,
  makeFailedRun,
  makeHardwareRun,
  makeLevelsRun,
  makeMixedRun,
  makeRun,
  makeRunningRun,
  makeSetup,
  type Run,
} from "../../mocks/fixtures/benchmarks";

const setup = makeSetup();
const label = (id: string) => setup.categories.find((c) => c.id === id)!.label;
const runs: [string, Run][] = [
  ["makeRun", makeRun()],
  ["makeRunningRun", makeRunningRun()],
  ["makeMixedRun", makeMixedRun()],
  ["makeDecisionOnlyRun", makeDecisionOnlyRun()],
  ["makeFailedRun", makeFailedRun()],
  ["makeLevelsRun", makeLevelsRun()],
  ["makeAttemptsRun", makeAttemptsRun()],
  ["makeAttemptsRunWithSpread", makeAttemptsRunWithSpread()],
  ["makeHardwareRun", makeHardwareRun()],
];

/** What a verdict's words say of the scores: the categories it names with their scores, and whether it says "weakest". */
function read(reason: string, pass: number) {
  const below = reason.match(new RegExp(`^below ${pass}: (.+)$`));
  const weakest = reason.match(new RegExp(`^every category reaches ${pass}; weakest (.+)$`));
  const parts = (below ?? weakest)![1].split(", ").map((part) => {
    const at = part.lastIndexOf(" ");
    return [part.slice(0, at), part.slice(at + 1)] as const;
  });
  return { fits: !below, parts };
}

describe("the benchmark fixtures", () => {
  const levels = runs.flatMap(([name, run]) =>
    run.models.flatMap((m) => m.levels.filter((l) => l.verdict && l.scores).map((l) => [`${name} ${m.model} · ${l.level}`, run.pass_score, l] as const)),
  );

  it("have verdicts to check", () => {
    expect(levels.length).toBeGreaterThanOrEqual(8);
  });

  it.each(levels)("%s: each role's verdict names the scores the level shows", (_name, pass, level) => {
    for (const [role, verdict] of Object.entries(level.verdict!)) {
      if (verdict.fits === null) continue;
      const needs = setup.roles.find((r) => r.id === role)!.categories;
      const scores = level.scores!;
      const { fits, parts } = read(verdict.reason, pass);
      expect(fits, `${role}: fits as its words say`).toBe(verdict.fits);
      const short = needs.filter((c) => scores[c] < pass).sort((a, b) => scores[a] - scores[b]);
      // the weakest is the first of the lowest, as Python's min() takes it
      const low = needs.reduce((a, c) => (scores[c] < scores[a] ? c : a));
      const named = fits ? [low] : short;
      expect(parts, `${role}: ${verdict.reason}`).toEqual(named.map((c) => [label(c), String(scores[c])]));
    }
  });

  it("compare the same levels they show elsewhere: a result's verdict reads its own scores", () => {
    for (const result of makeComparison().results) {
      for (const level of result.levels) {
        for (const [role, verdict] of Object.entries(level.verdict ?? {})) {
          const needs = setup.roles.find((r) => r.id === role)!.categories;
          const low = needs.reduce((a, c) => (level.scores![c] < level.scores![a] ? c : a));
          expect(verdict.reason).toContain(`${label(low)} ${level.scores![low]}`);
        }
      }
    }
  });
});
