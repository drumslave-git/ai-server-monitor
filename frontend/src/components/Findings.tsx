import type { ReactNode } from "react";
import { SEVERITY_LEVEL, type Finding as RunFinding } from "../jobs";
import { Code, Heading, Stack, Status, Table, type TableColumn, Td, Text, Tr } from "../kit";
import { ExplainButton } from "./Explain";

const SEVERITY_ORDER = { crit: 0, warn: 1, info: 2 } as const;
const SEVERITY_WORD = { crit: "critical", warn: "warning", info: "info" } as const;

/** The findings of one run. runId gives each its Explain button; source names the run (where several runs share a table). */
type RunFindings = { findings: RunFinding[]; runId?: number; source?: ReactNode };

/** The findings of one run, or of several (runs), as one table, worst first: the severity, the run they came from where
 *  any run names one, the finding (its title, the detail, the evidence), and its Explain button where the run has an id.
 *  only: just the findings of this severity (the Explain button still names a finding by its stored index). */
export function Findings(props: (RunFindings | { runs: RunFindings[] }) & { only?: RunFinding["severity"] }) {
  const runs = "runs" in props ? props.runs : [props];
  // (sorted for display, the runs' order kept among equals; the Explain button names a finding by its stored index)
  const rows = runs
    .flatMap((run, r) => run.findings.map((f, index) => ({ f, index, run, r })))
    .filter(({ f }) => !props.only || f.severity === props.only)
    .sort((a, b) => SEVERITY_ORDER[a.f.severity] - SEVERITY_ORDER[b.f.severity]);
  if (rows.length === 0) return null;
  const sources = runs.some((run) => run.source !== undefined);
  const explain = runs.some((run) => run.runId !== undefined);
  const head: TableColumn[] = [{ label: "severity", role: "status" }, ...(sources ? [{ label: "from", role: "source" as const }] : []), ...(explain ? [""] : []), "finding"];
  return (
    <Table stack head={head}>
      <tbody>
        {rows.map(({ f, index, run, r }) => {
          const detail = [f.detail, f.verified === false ? "Not confirmed by command output." : ""].filter(Boolean).join(" ");
          const evidence = f.evidence ?? [];
          return (
            <Tr key={`${r}-${index}`}>
              <Td>
                <Status tone={SEVERITY_LEVEL[f.severity]}>{SEVERITY_WORD[f.severity]}</Status>
              </Td>
              {sources && <Td>{run.source}</Td>}
              {/* explain stands before the finding it explains, never past its text at the row's far end */}
              {explain && <Td>{run.runId !== undefined && <ExplainButton small runId={run.runId} finding={index} />}</Td>}
              <Td fill>
                <Stack gap={1}>
                  <Heading>{f.title}</Heading>
                  {detail && <Text block>{detail}</Text>}
                  {evidence.length > 0 && <Code wrap>{evidence.join("\n")}</Code>}
                </Stack>
              </Td>
            </Tr>
          );
        })}
      </tbody>
    </Table>
  );
}
