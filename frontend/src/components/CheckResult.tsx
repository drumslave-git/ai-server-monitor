// Lane F1 fills this in: the result of a test run of a check script.
import type { Schemas } from "../api";
import { STATUS_WORD } from "../jobs";
import { Code } from "../kit";

export type CheckTestResult = Schemas["CheckTestResult"];

export function CheckResult({ result }: { result: CheckTestResult }) {
  return (
    <>
      <p>{STATUS_WORD[result.status]}</p>
      <Code wrap>{result.output}</Code>
    </>
  );
}
