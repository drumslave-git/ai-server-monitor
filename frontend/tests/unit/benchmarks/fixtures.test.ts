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
  makeNotRatedRun,
  makeSetup,
  verdictOf,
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
  ["makeNotRatedRun", makeNotRatedRun()],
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
  // lane 6 review round 3: the mock had a category "decisions" and a role of it alone, where the backend's `score.ROLES` has
  // decision = (decision, cards) and a main role of six categories
  it("set up the roles and categories of the backend (score.ROLES, score.LABELS, scenarios.CATEGORIES)", () => {
    expect(setup.roles.map((r) => [r.id, r.played_as, r.categories])).toEqual([
      ["worker", "chat", ["tools"]],
      ["main", "chat", ["dialog_short", "dialog_long", "tools", "memory", "marks", "summary"]],
      ["decision", "chat", ["decision", "cards"]],
      ["decision_model", "decision", ["decide_domain", "decide_job", "decide_marks", "decide_sort"]],
    ]);
    expect(setup.categories.map((c) => [c.id, c.label])).toEqual([
      ["topic", "Topic checks"],
      ["summary", "Summary"],
      ["dialog_short", "Short dialogs"],
      ["dialog_long", "Long dialogs"],
      ["tools", "Tool calls"],
      ["cards", "Prompt cards"],
      ["marks", "Read/write marks"],
      ["decision", "Change requests"],
      ["memory", "Memory"],
      ["decide_domain", "Chat domain pick"],
      ["decide_job", "Job domain pick"],
      ["decide_marks", "Command labels"],
      ["decide_sort", "Tool sorting"],
    ]);
    expect(setup.categories.filter((c) => c.judged).map((c) => c.id)).toEqual(["dialog_short", "dialog_long"]);
  });

  it("rate every role of the kind of model, as the backend does: a role whose categories did not all run is not rated, never left out", () => {
    expect(verdictOf({ tools: 90 })).toEqual({
      worker: { fits: true, reason: "every category reaches 80; weakest Tool calls 90" },
      main: { fits: null, reason: "not rated: no scenarios ran for Short dialogs, Long dialogs, Memory, Read/write marks, Summary" },
      decision: { fits: null, reason: "not rated: no scenarios ran for Change requests, Prompt cards" },
    });
    expect(verdictOf({ decide_domain: 90, decide_marks: 70 })).toEqual({
      decision_model: { fits: null, reason: "not rated: no scenarios ran for Job domain pick, Tool sorting" },
    });
    for (const [name, run] of runs) {
      for (const m of run.models) {
        for (const l of m.levels.filter((l) => l.verdict)) {
          const roles = m.role === "decision" ? ["decision_model"] : ["worker", "main", "decision"];
          expect(Object.keys(l.verdict!), `${name} ${m.model} · ${l.level}`).toEqual(roles);
        }
      }
    }
  });

  it("have a run with a role not rated, worded as the backend words it", () => {
    const [level] = makeNotRatedRun().models[0].levels;
    expect(level.verdict!.main).toEqual({ fits: null, reason: "not rated: no scenarios ran for Memory" });
    expect(level.verdict!.worker.fits).toBe(true);
  });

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
