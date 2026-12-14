import type { ActionRecord } from "../api";
import { Code, Column, Command, ErrorText, Fold, Meta, Parts, Status, Text } from "../kit";

/** Output longer than this opens on demand. */
const LONG_LINES = 12;
const LONG_CHARS = 1200;
/** The output scrolls inside this many lines (whole lines: 360px cut the 16th in half). */
const OUTPUT_LINES = 15;

/** A `host_command` action (a changing shell command the model asked to run as root): the
 *  command, why, and once it ran its exit code and output. */
export function HostCommand({ item }: { item: Pick<ActionRecord, "args" | "reason" | "status" | "result"> }) {
  const args = (item.args ?? {}) as { command?: string; reason?: string };
  const reason = args.reason || item.reason;
  const result = item.result ?? {};
  const ran = item.status === "executed" || (item.status === "failed" && typeof result.exit_code === "number");
  const output = typeof result.output === "string" ? result.output : "";
  const lineCount = output.split("\n").length;
  const long = lineCount > LONG_LINES ||output.length > LONG_CHARS;
  const shown = <Code lines={OUTPUT_LINES}>{output}</Code>;
  return (
    <Column gap={2}>
      <Command wrap>{args.command ?? "(no command)"}</Command>
      {reason && <Text block>{reason}</Text>}
      {ran && (
        <>
          <Meta>
            <Parts>
              <Status tone={result.exit_code === 0 ? "ok" : "crit"}>exit code {String(result.exit_code ?? "?")}</Status>
              {typeof result.duration_s === "number" && `${result.duration_s.toFixed(1)} s`}
              {result.stopped && result.stopped !== "exit" && String(result.stopped)}
              {/* (records from before 0.22.0, whose output was cut at 4000 chars; newer ones keep it whole) */}
              {result.truncated && "output shortened"}
            </Parts>
          </Meta>
          {output &&
            (long ? (
              <Fold inline title={`output (${lineCount === 1 ? "1 line" : `${lineCount} lines`})`}>
                {shown}
              </Fold>
            ) : (
              shown
            ))}
          {!output && (
            <Text block>
              No output.
            </Text>
          )}
        </>
      )}
      {item.status === "failed" && !ran && <ErrorText>{String(result.error ?? "failed")}</ErrorText>}
      {item.status === "rejected" && (
        <Text block>
          Denied{result.detail && !/^rejected/i.test(String(result.detail)) ? `: ${String(result.detail)}` : ""}. The command did not run.
        </Text>
      )}
      {item.status === "expired" && (
        <Text block>
          Expired without a decision. The command did not run.
        </Text>
      )}
    </Column>
  );
}
