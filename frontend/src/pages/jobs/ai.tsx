// The AI help of the check pages: "Write with AI" and "Fix with AI". The model works for minutes, so the panel shows that it works,
// for how long, and lets the owner cancel. What comes back is an explanation, the result of a test run of the new script and
// the difference to the old one; the owner decides what to do with it (put it in the editor, save it).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckResult } from "../../components/CheckResult";
import { ScriptDiff } from "../../components/ScriptDiff";
import { errorText, type CheckDraft } from "../../jobs";
import { Actions, Button, Card, Column, ErrorText, Field, Inline, Meta, Status, Textarea } from "../../kit";
import { Markdown } from "../../ui";

/** "1 min 05 s": how long the model has been working. */
export function elapsedText(s: number): string {
  const m = Math.floor(s / 60);
  return m ? `${m} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
}

function Elapsed() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setS((v) => v + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{elapsedText(s)}</>;
}

/** One call to the model that can be cancelled: `ask` runs it with a signal. */
export function useAiCall() {
  const [working, setWorking] = useState(false);
  const [draft, setDraft] = useState<CheckDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const control = useRef<AbortController | null>(null);
  useEffect(() => () => control.current?.abort(), []);
  const ask = (call: (signal: AbortSignal) => Promise<CheckDraft>) => {
    control.current?.abort();
    const mine = new AbortController();
    control.current = mine;
    setWorking(true);
    setError(null);
    setDraft(null);
    call(mine.signal).then(
      (d) => {
        if (mine.signal.aborted) return;
        setDraft(d);
        setWorking(false);
      },
      (e) => {
        if (mine.signal.aborted) return;
        setError(errorText(e));
        setWorking(false);
      },
    );
  };
  const cancel = () => {
    control.current?.abort();
    setWorking(false);
  };
  return { working, draft, error, ask, cancel, clear: () => setDraft(null) };
}

/** What the model made: its explanation, the test run of the new script, the difference to `before`, and the owner's buttons. */
export function DraftView({ draft, before, actions }: { draft: CheckDraft; before: string; actions: ReactNode }) {
  return (
    <Column gap={3}>
      {draft.explanation && <Markdown text={draft.explanation} />}
      <Meta>Test run of the new script</Meta>
      <CheckResult result={draft.test} />
      <Meta>Difference to the script now</Meta>
      <ScriptDiff before={before} after={draft.script} />
      <Actions>{actions}</Actions>
    </Column>
  );
}

/** The card of one AI call. `request`: the owner's words for it (Write with AI); without it the call needs none (Fix with AI).
 *  `run` makes the call; `actions` are the buttons under the answer. */
export function AiCard({
  title,
  ask,
  request,
  run,
  before,
  actions,
  disabled,
  defaultOpen,
  intro,
}: {
  title: string;
  /** The words of the main button. */
  ask: string;
  request?: { value: string; onChange: (v: string) => void; label: string; placeholder: string };
  run: (signal: AbortSignal) => Promise<CheckDraft>;
  before: string;
  actions: (draft: CheckDraft) => ReactNode;
  disabled?: boolean;
  defaultOpen?: boolean;
  intro?: ReactNode;
}) {
  const call = useAiCall();
  return (
    <Card title={title} defaultOpen={defaultOpen} meta={call.working ? "working" : undefined}>
      <Column gap={3}>
        {intro}
        {request && (
          <Field label={request.label}>
            <Textarea value={request.value} onChange={(e) => request.onChange(e.target.value)} rows={3} placeholder={request.placeholder} />
          </Field>
        )}
        <Inline gap={3} align="center">
          {call.working ? (
            <>
              <Status tone="info" blink>
                the model is working · <Elapsed />
              </Status>
              <Button icon="stop" onClick={call.cancel}>
                cancel
              </Button>
            </>
          ) : (
            <Button icon="ai" variant="primary" disabled={disabled || (request ? request.value.trim() === "" : false)} onClick={() => call.ask(run)}>
              {ask}
            </Button>
          )}
        </Inline>
        {call.working && <Meta>It can take a few minutes: the model writes the script, then runs it once.</Meta>}
        {call.error && <ErrorText>{call.error}</ErrorText>}
        {call.draft && <DraftView draft={call.draft} before={before} actions={actions(call.draft)} />}
      </Column>
    </Card>
  );
}
