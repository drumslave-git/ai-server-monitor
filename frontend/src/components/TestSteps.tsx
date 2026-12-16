import { useCallback, useState } from "react";
import type { TestStep } from "../api";
import { Code, Fold, TestLine } from "../kit";
import { useNow } from "../ui";

/* What a Settings test ("test connection", "load tools") is doing while it runs: the line under its
   buttons names the step it is on and counts the seconds; the log beside it keeps every step with its
   time, and stays after the result, so a slow or failed test shows where the time went. */

/** The steps of the tests one form runs: `start` before a run, `add` for each step it reports, `clear`
 *  when an edit makes them stale. */
export function useTestSteps() {
  const [steps, setSteps] = useState<TestStep[]>([]);
  const [started, setStarted] = useState(0);
  const start = useCallback(() => {
    setSteps([]);
    setStarted(Date.now() / 1000);
  }, []);
  const add = useCallback((step: TestStep) => setSteps((s) => [...s, step]), []);
  const clear = useCallback(() => setSteps([]), []);
  return { steps, started, start, add, clear };
}

/** The line of a running test: its label with the seconds it has run (not read out: it changes every second),
 *  and the step it is on. */
export function TestRunning({ label, steps, started }: { label: string; steps: TestStep[]; started: number }) {
  const now = useNow(1000);
  const seconds = Math.max(0, Math.floor(now - started));
  return (
    <TestLine running step={steps.at(-1)?.text}>
      {label} <span aria-hidden="true">{seconds} s</span>
    </TestLine>
  );
}

/** Every step of the test, with the seconds since it started: open until it is closed. A test logs a handful of steps, so
 *  the log shows them all, with no scroll box of its own: on a phone, where its lines wrap, ten lines held three of five
 *  steps and a box that scrolled inside the page. It is as wide as its place, as the tool boxes of a chat are (every Code box):
 *  as wide as its longest line, at 3440 it stood half the width of the Test connection panel. */
export function TestLog({ steps }: { steps: TestStep[] }) {
  const [open, setOpen] = useState(true);
  if (steps.length === 0) return null;
  return (
    <Fold inline title="log" meta={`${steps.length} ${steps.length === 1 ? "step" : "steps"}`} open={open} onToggle={setOpen}>
      <Code wrap>{steps.map((s) => `+${s.t.toFixed(1)} s  ${s.text}`).join("\n")}</Code>
    </Fold>
  );
}
