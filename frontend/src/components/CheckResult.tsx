// The parsed result of one run of a check script: a stored run, a Test run in the editor, the test a proposal carries.
import { useState } from "react";
import { bytes, seconds } from "../fmt";
import { SEVERITY_LEVEL, STATUS_LEVEL, STATUS_WORD, type Finding, type JobRun } from "../jobs";
import { Column, Command, ErrorText, IconButton, Inline, Meta, metricText, Parts, partsText, Status, Table, Td, Text, Tr } from "../kit";
import type { Schemas } from "../api";
import { ExplainButton } from "./Explain";
import { Findings } from "./Findings";

export type CheckTestResult = Schemas["CheckTestResult"];
type PerfItem = Schemas["PerfItem"];

/** What a result needs: a Test run's answer and a stored run both have it. */
export type CheckOutcome = {
  status: JobRun["status"];
  summary?: string | null;
  findings: Finding[];
  perf: PerfItem[];
  output?: string | null;
  output_bytes?: number | null;
  duration_s?: number | null;
  error?: string | null;
  exit_code?: number | null;
};

/** A limit of a metric as the table shows it: the number with its unit, or the range text the script printed ("10:20"). */
const limit = (raw: string | null | undefined, value: number | null | undefined, uom: string) => (value !== null && value !== undefined ? metricText(value, uom) : raw || "—");

/** The facts of a run, one part each: "exit code 1", "0.2 s", "19 B". */
function factParts(result: Pick<CheckOutcome, "exit_code" | "duration_s" | "output_bytes">): string[] {
  return [
    result.exit_code !== null && result.exit_code !== undefined ? `exit code ${result.exit_code}` : null,
    result.duration_s !== null && result.duration_s !== undefined ? seconds(result.duration_s) : null,
    result.output_bytes !== null && result.output_bytes !== undefined ? bytes(result.output_bytes) : null,
  ].filter((x): x is string => Boolean(x));
}

/** The facts of a run in one line: "exit code 1 · 0.2 s · 19 B". */
export function resultFacts(result: Pick<CheckOutcome, "exit_code" | "duration_s" | "output_bytes">): string {
  return partsText(...factParts(result));
}

/** The error without the output it quotes: "exit code 127: df: command not found" over an output that says "df: command not found"
 *  is "exit code 127", so the words are not on the page twice. Null: nothing is left. */
function errorBesideOutput(error: string | null | undefined, output: string | null | undefined): string | null {
  if (!error) return null;
  const printed = output?.trim();
  if (!printed || !error.trim().endsWith(printed)) return error;
  const rest = error.trim().slice(0, -printed.length).replace(/[:\s]+$/, "");
  return rest || null;
}

function CopyOutput({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the text is still on the page to select */
    }
  };
  return <IconButton small icon={copied ? "copied" : "copy"} label={copied ? "copied" : "copy output"} onClick={() => void copy()} />;
}

/** The result of a check run: its status and first line, the exit code, duration and size of the output, the findings, the
 *  numbers as a table, the whole raw output (copyable) and the error (when it quotes the first line, it stands for it). `compact` is the short form for a card: the status and
 *  first line, the facts, the titles of the findings and the numbers in one line, with no raw output.
 *  titled: the status is the title of the panel around it (a run's page), so the result does not say it again.
 *  runId: the stored run this result is (not a Test run): it gets the Explain button, and so does each finding. */
export function CheckResult({ result, compact, titled, runId }: { result: CheckOutcome; compact?: boolean; titled?: boolean; runId?: number }) {
  // An error that opens with the exit code ("exit code 127: …") says it already: the facts under the head leave it out.
  const coded = result.exit_code != null && !!result.error?.startsWith(`exit code ${result.exit_code}`);
  const facts = factParts(coded ? { ...result, exit_code: null } : result);
  const error = errorBesideOutput(result.error, result.output);
  // An error that quotes the first line ("exit code 127: df: command not found") says it already: the head does not repeat it.
  const quoted = !!result.summary && !!result.error?.endsWith(result.summary);
  const line = result.summary && !quoted ? <Text kind="data">{result.summary}</Text> : null;
  const head = titled ? (
    line && <Text block>{line}</Text>
  ) : (
    <Inline gap={3} align="baseline">
      <Status tone={STATUS_LEVEL[result.status]}>{STATUS_WORD[result.status]}</Status>
      {line}
    </Inline>
  );
  if (compact)
    return (
      <Column gap={1}>
        {head}
        {facts.length > 0 && (
          <Meta>
            <Parts>{facts}</Parts>
          </Meta>
        )}
        {result.error && <ErrorText>{result.error}</ErrorText>}
        {result.findings.map((f, i) => (
          <Text key={i} tone={SEVERITY_LEVEL[f.severity]} block>
            {f.title}
          </Text>
        ))}
        {result.perf.length > 0 && (
          <Meta>
            <Parts>{result.perf.map((p) => `${p.label} ${metricText(p.value, p.uom)}`)}</Parts>
          </Meta>
        )}
      </Column>
    );
  return (
    <Column gap={3}>
      {runId !== undefined && (
        <Inline gap={3} align="center">
          <ExplainButton runId={runId} />
        </Inline>
      )}
      {head}
      {facts.length > 0 && (
          <Meta>
            <Parts>{facts}</Parts>
          </Meta>
        )}
      {error && <ErrorText>{error}</ErrorText>}
      {result.findings.length > 0 && (
        <div>
          <Findings findings={result.findings} runId={runId} />
        </div>
      )}
      {result.perf.length > 0 && (
        // a number a row, its value and limits in columns as wide as each other that share the row, standing right so their
        // digits stand under each other (`fit`, a comparison). Where the six do not fit side by side (a phone) the number's
        // name takes a line over its value and limits, which still share the whole width under their names: a table, none
        // out of view
        <Table dense fit head={["number", ...(["value", "warn", "crit", "min", "max"] as const).map((label) => ({ label, role: "number" as const }))]}>
          <tbody>
            {result.perf.map((p) => (
              <Tr key={p.label}>
                <Td wrap>{p.label}</Td>
                <Td nowrap right>{metricText(p.value, p.uom)}</Td>
                <Td nowrap right>{limit(p.warn, p.warn_value, p.uom)}</Td>
                <Td nowrap right>{limit(p.crit, p.crit_value, p.uom)}</Td>
                <Td nowrap right>{p.min !== null && p.min !== undefined ? metricText(p.min, p.uom) : "—"}</Td>
                <Td nowrap right>{p.max !== null && p.max !== undefined ? metricText(p.max, p.uom) : "—"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {result.output ? (
        <Command wrap action={<CopyOutput text={result.output} />}>
          {result.output}
        </Command>
      ) : (
        <Text block>
          The script printed nothing.
        </Text>
      )}
    </Column>
  );
}
