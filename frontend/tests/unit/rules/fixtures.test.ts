// The mocked rule test answers as the server does (rules/engine.py `holds`, `host_command`, `preview`): every expected text
// below is what the server's own functions give for the same sample run, so a test or a shot that shows the rule test shows
// what the app shows. The cases were read from the backend (round 3 item 5 of the v0.22.0 review).
import { describe, expect, it } from "vitest";

import { ruleTestAnswerFor, type RuleItem } from "../../mocks/fixtures/rules";

const commandOf = (command: string) => ruleTestAnswerFor({ check_slug: "test:disk", actions: [{ kind: "host_command", command }] }).actions[0];
const conditionOf = (condition: RuleItem["conditions"][number]) => ruleTestAnswerFor({ check_slug: "test:disk", conditions: [condition] }).conditions[0];

const SUMMARY = "ASM_SUMMARY=DISK WARNING - 91% used, the UPS on battery and discharging";

describe("the mocked rule test", () => {
  it.each([
    ["outside quotes: in double quotes", "wall {summary} at {perf.battery}", `wall "\${ASM_SUMMARY}" at "\${ASM_PERF_1}"\n\n${SUMMARY}\n\nASM_PERF_1=42`],
    [
      "inside double quotes: bare",
      'logger "{check}: {summary}, battery {perf.battery} %"',
      `logger "\${ASM_CHECK}: \${ASM_SUMMARY}, battery \${ASM_PERF_1} %"\n\nASM_CHECK=test:disk\n\n${SUMMARY}\n\nASM_PERF_1=42`,
    ],
    [
      "inside single quotes: the quote closed, the reference in double quotes, the quote opened again",
      "echo '{status} at {perf.battery}' {status}",
      `echo ''"\${ASM_STATUS}"' at '"\${ASM_PERF_1}"'' "\${ASM_STATUS}"\n\nASM_STATUS=warn\n\nASM_PERF_1=42`,
    ],
    [
      "in a heredoc's body: bare; after it, outside quotes again",
      "cat <<EOF\n{status}: {summary}\nEOF\necho {check}",
      `cat <<EOF\n\${ASM_STATUS}: \${ASM_SUMMARY}\nEOF\necho "\${ASM_CHECK}"\n\nASM_STATUS=warn\n\n${SUMMARY}\n\nASM_CHECK=test:disk`,
    ],
    [
      "in a <<- heredoc with its delimiter after tabs (the quoted delimiter read as the server reads it)",
      "cat <<-'END'\n\t'{status}'\n\tEND\necho '{check}'",
      `cat <<-'END'\n\t'\${ASM_STATUS}'\n\tEND\necho ''"\${ASM_CHECK}"''\n\nASM_STATUS=warn\n\nASM_CHECK=test:disk`,
    ],
    [
      "in $(...) inside double quotes: outside quotes there, inside them after it",
      'echo "$(printf %s {check}) {status}"',
      `echo "$(printf %s "\${ASM_CHECK}") \${ASM_STATUS}"\n\nASM_CHECK=test:disk\n\nASM_STATUS=warn`,
    ],
    [
      "in a comment and after an escaped quote: outside quotes",
      '# {check} in a comment\necho \\"{status}\\"',
      `# "\${ASM_CHECK}" in a comment\necho \\""\${ASM_STATUS}"\\"\n\nASM_CHECK=test:disk\n\nASM_STATUS=warn`,
    ],
    [
      "in backticks: outside quotes; the double quotes around backticks still count",
      'echo `printf %s {check}` "(`date`) {status}"',
      `echo \`printf %s "\${ASM_CHECK}"\` "(\`date\`) \${ASM_STATUS}"\n\nASM_CHECK=test:disk\n\nASM_STATUS=warn`,
    ],
  ])("writes a host command's reference as the server does, %s", (_, command, text) => {
    expect(commandOf(command)).toEqual({ kind: "host_command", text, error: null });
  });

  it("says a host command is longer than the host command takes once its references are in, and still shows it", () => {
    const xs = "x".repeat(3990);
    expect(commandOf(`${xs} {summary}`)).toEqual({
      kind: "host_command",
      text: `${xs} "\${ASM_SUMMARY}"\n\n${SUMMARY}`,
      error: "with the references to the values the command is longer than 4000 characters",
    });
    // the command itself counts, not the values after it
    expect(commandOf(`${"x".repeat(3982)} {summary}`).error).toBeNull();
  });

  it("names a performance value without a number as the server does, in a condition and in a placeholder", () => {
    expect(conditionOf({ kind: "perf", label: "charge_time", op: "<", value: 5 })).toEqual({ holds: false, detail: "charge_time has no number" });
    expect(commandOf("echo {perf.charge_time}")).toEqual({ kind: "host_command", text: null, error: "the run has no performance value 'charge_time'" });
  });

  it("words the other conditions as the server does (Python's repr of a label and a text)", () => {
    expect(conditionOf({ kind: "perf", label: "battery", op: "<", value: 50 })).toEqual({ holds: true, detail: "battery = 42%" });
    expect(conditionOf({ kind: "perf", label: "runtime", op: "<", value: 5 })).toEqual({ holds: false, detail: "no performance value 'runtime'" });
    expect(conditionOf({ kind: "text", source: "findings", op: "contains", text: "it's /data" })).toEqual({ holds: false, detail: `findings does not contain "it's /data"` });
    expect(conditionOf({ kind: "text", source: "summary", op: "not_contains", text: "on mains" })).toEqual({ holds: true, detail: "summary does not contain 'on mains'" });
  });
});
