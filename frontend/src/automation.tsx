// The global "pause automation" switch and the emergency stop: shared state, the controls in the rail,
// the notices shown while paused or stopped, and the hook.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";
import { approvalsHref } from "./components/EntityRefs";
import { Button, Confirm, ErrorText, Link, LinkButton, Notice, Status } from "./kit";
import { useStream } from "./live";

export type AutomationState = {
  paused: boolean;
  since: number | null;
  /** Who paused it: "ui", "api" or "telegram". */
  by: string | null;
  /** Approved actions waiting for the hourly limit: they run again after the resume. */
  queued_actions: number;
  /** A benchmark run holds the lock: jobs, chat and Telegram wait, and pause and resume are refused. */
  benchmark: { active: boolean; run_id: number | null; since: number | null };
  /** The emergency stop: while on, nothing runs on its own or on request, and what runs is cancelled. */
  emergency: { active: boolean; since: number | null; by: string | null };
};

type Value = {
  state: AutomationState | null;
  busy: boolean;
  error: string | null;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  release: () => void;
};

const none = () => undefined;
const Ctx = createContext<Value>({ state: null, busy: false, error: null, pause: none, resume: none, stop: none, release: none });

export function AutomationProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AutomationState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api.get<AutomationState>("/api/automation").then(
        (s) => setState(s),
        () => undefined,
      ),
    [],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => clearInterval(timer);
  }, [load]);
  useStream(["automation", "approval", "action"], () => void load());

  const change = useCallback(async (what: "automation/pause" | "automation/resume" | "emergency/stop" | "emergency/release") => {
    setBusy(true);
    setError(null);
    try {
      setState(await api.post<AutomationState>(`/api/${what}`, {}));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const value = useMemo<Value>(
    () => ({
      state,
      busy,
      error,
      pause: () => void change("automation/pause"),
      resume: () => void change("automation/resume"),
      stop: () => void change("emergency/stop"),
      release: () => void change("emergency/release"),
    }),
    [state, busy, error, change],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAutomation = () => useContext(Ctx);

/** Why the buttons that start something are off while the emergency stop is on. */
export const STOPPED_REASON = "Emergency stop is on: nothing runs until it is released.";

/** Why the emergency stop cannot be released: a running benchmark turned it on and holds it until it ends. */
export const BENCHMARK_STOP_REASON = "On while a benchmark runs: the stop returns to what it was when the run ends.";

/** True while the emergency stop is on: the places that start a run, a chat turn or an answer disable themselves. */
export const useStopped = () => useAutomation().state?.emergency.active === true;

/** "17:42", with the day when it was not today. */
export function sinceText(ts: number): string {
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** At the foot of the rail on every page: whether automation runs, and the button that stops or resumes it. */
export function AutomationSwitch() {
  const { state, busy, pause, resume, stop, release } = useAutomation();
  const [asking, setAsking] = useState(false);
  if (!state) return null;
  const stopped = state.emergency.active === true;
  return (
    <>
      <Status tone={state.paused ? "warn" : "ok"} plain href="#/jobs">
        {state.paused ? "automation paused" : "automation running"}
      </Status>
      {state.paused ? (
        <Button block disabled={busy || state.benchmark.active} onClick={resume}>
          resume automation
        </Button>
      ) : (
        <Button block disabled={busy || state.benchmark.active} onClick={pause} title="Stop every scheduled job and automation">
          pause automation
        </Button>
      )}
      <Status tone={stopped ? "crit" : "off"} plain>
        {stopped ? "emergency stop on" : "emergency stop off"}
      </Status>
      {stopped ? (
        <Button block disabled={busy || state.benchmark.active} onClick={release} title={state.benchmark.active ? BENCHMARK_STOP_REASON : undefined}>
          release stop
        </Button>
      ) : (
        <Button block variant="danger" disabled={busy} onClick={() => setAsking(true)} title="Cancel everything that runs and refuse everything new">
          emergency stop
        </Button>
      )}
      {asking && (
        <Confirm title="Stop everything?" confirm="stop" onConfirm={stop} onClose={() => setAsking(false)}>
          Every running job and chat answer is cancelled, and nothing runs, answers or is approved, in the web app and in Telegram, until you release the stop.
        </Confirm>
      )}
    </>
  );
}

/** On top of every page while automation is paused: what is stopped, and the way back. */
export function AutomationNotice() {
  const { state, busy, error, resume, release } = useAutomation();
  if (!state) return null;
  if (state.emergency.active && !state.benchmark.active) {
    return (
      <Notice
        tone="crit"
        title={`Emergency stop on${state.emergency.since ? ` since ${sinceText(state.emergency.since)}` : ""}`}
        action={
          <Button variant="primary" disabled={busy} onClick={release}>
            release
          </Button>
        }
      >
        Nothing runs: no scheduled or manual job runs, no chat answers, no approvals, no Telegram replies. Running jobs and chat answers were cancelled.
        {error && <ErrorText>{error}</ErrorText>}
      </Notice>
    );
  }
  if (state.benchmark.active) {
    return (
      <Notice
        title={`A benchmark is running${state.benchmark.since ? ` since ${sinceText(state.benchmark.since)}` : ""}`}
        action={state.benchmark.run_id === null ? undefined : <LinkButton href={`#/benchmarks/${state.benchmark.run_id}`}>open the run</LinkButton>}
      >
        The models are in use by the benchmark: scheduled jobs, manual runs, chat and the Telegram bot are held back until it ends. The emergency stop is on meanwhile, and pause, resume and release are off; the run has its own Stop button.
      </Notice>
    );
  }
  if (!state.paused) return error ? <ErrorText>{error}</ErrorText> : null;
  return (
    <Notice
      title={`Automation paused${state.since ? ` since ${sinceText(state.since)}` : ""}`}
      action={
        <Button variant="primary" disabled={busy} onClick={resume}>
          resume
        </Button>
      }
    >
      Scheduled jobs and automations are stopped: no scheduled agent runs. Chat, approvals and the Telegram bot keep working.
      {state.queued_actions > 0 && (
        <>
          {" "}
          <Link href={approvalsHref({ status: "queued" })}>
            {state.queued_actions} approved action{state.queued_actions > 1 ? "s" : ""}
          </Link>{" "}
          wait{state.queued_actions > 1 ? "" : "s"} and will run after the resume.
        </>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Notice>
  );
}
