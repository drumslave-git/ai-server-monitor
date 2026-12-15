// The global "pause LLM" switch: shared state, the control in the rail, the notice shown while the LLM is paused,
// and the hook.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";
import { Button, ErrorText, LinkButton, Notice, Status } from "./kit";
import { useStream } from "./live";
import { useNewestRead } from "./ui";

export type AutomationState = {
  /** The LLM is paused: scheduled summaries do not run. Checks, housekeeping and approved actions keep running. */
  paused: boolean;
  since: number | null;
  /** Who paused it: "ui", "telegram" or "benchmark". */
  by: string | null;
  /** A benchmark run is going; one that `pauses` (a server of it has "pause the app during benchmarks" on) keeps the LLM paused and refuses
   * the resume until it ends. */
  benchmark: { active: boolean; run_id: number | null; since: number | null; pauses: boolean };
};

/** A benchmark run holds the switch on: the resume is refused until it ends. */
const held = (state: AutomationState) => state.benchmark.active && state.benchmark.pauses;

type Value = {
  state: AutomationState | null;
  busy: boolean;
  error: string | null;
  pause: () => void;
  resume: () => void;
};

const none = () => undefined;
const Ctx = createContext<Value>({ state: null, busy: false, error: null, pause: none, resume: none });

export function AutomationProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AutomationState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // a tick, a stream event and a switch's own answer write the same state: only the newest one asked for lands
  const ask = useNewestRead();
  const load = useCallback(() => {
    const isNewest = ask();
    return api.get<AutomationState>("/api/automation").then(
      (s) => isNewest() && setState(s),
      () => undefined,
    );
  }, [ask]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => clearInterval(timer);
  }, [load]);
  useStream(["automation", "approval", "action"], () => void load());

  const change = useCallback(async (what: "automation/pause" | "automation/resume") => {
    setBusy(true);
    setError(null);
    const isNewest = ask();
    try {
      const s = await api.post<AutomationState>(`/api/${what}`, {});
      if (isNewest()) setState(s);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [ask]);

  const value = useMemo<Value>(
    () => ({
      state,
      busy,
      error,
      pause: () => void change("automation/pause"),
      resume: () => void change("automation/resume"),
    }),
    [state, busy, error, change],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAutomation = () => useContext(Ctx);

/** "17:42", with the day when it was not today. */
export function sinceText(ts: number): string {
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** At the foot of the rail on every page: whether the LLM runs its scheduled summaries, and the button that pauses or resumes it. */
export function AutomationSwitch() {
  const { state, busy, pause, resume } = useAutomation();
  if (!state) return null;
  return (
    <>
      <Status tone={state.paused ? "warn" : "ok"} plain href="#/jobs">
        {state.paused ? "LLM paused" : "LLM automatic"}
      </Status>
      {state.paused ? (
        <Button
          block
          disabled={busy || held(state)}
          onClick={resume}
          title={held(state) ? "A benchmark is running: the LLM stays paused until it ends." : undefined}
        >
          resume LLM
        </Button>
      ) : (
        <Button block disabled={busy} onClick={pause} title="Scheduled summaries stop; checks, chat and manual runs keep working">
          pause LLM
        </Button>
      )}
    </>
  );
}

/** On top of every page while the LLM is paused: what is stopped, and the way back. */
export function AutomationNotice() {
  const { state, busy, error, resume } = useAutomation();
  if (!state) return null;
  if (held(state)) {
    return (
      <Notice
        title={`A benchmark is running${state.benchmark.since ? ` since ${sinceText(state.benchmark.since)}` : ""}`}
        action={state.benchmark.run_id === null ? undefined : <LinkButton href={`#/benchmarks/${state.benchmark.run_id}`}>open the run</LinkButton>}
      >
        The LLM is paused until the run ends, and resume is off meanwhile; the run has its own Stop button.
        {error && <ErrorText>{error}</ErrorText>}
      </Notice>
    );
  }
  if (!state.paused) return error ? <ErrorText>{error}</ErrorText> : null;
  return (
    <Notice
      title={`LLM paused${state.since ? ` since ${sinceText(state.since)}` : ""}`}
      action={
        <Button variant="primary" disabled={busy} onClick={resume}>
          resume
        </Button>
      }
    >
      Scheduled summaries do not run; after the resume each runs again at its next scheduled time. Checks keep running, and chat, Explain and manual runs work as usual.
      {error && <ErrorText>{error}</ErrorText>}
    </Notice>
  );
}
