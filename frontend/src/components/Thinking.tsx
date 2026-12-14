import { Code, Fold, Tail } from "../kit";
import { RunnableMarkdown } from "./RunnableMarkdown";

/** The owner's number: the live preview of the model's thinking is about this many lines tall. */
export const PREVIEW_LINES = 10;

/** The reasoning the model streams before it answers, while it streams: its Markdown in a window of
 *  PREVIEW_LINES lines that shows the newest text, with no scrollbar and faded edges (kit `Tail`). */
export function ThinkingPreview({ text }: { text: string }) {
  return (
    <div data-testid="thinking-preview">
      <Tail lines={PREVIEW_LINES}>
        <RunnableMarkdown text={text} />
      </Tail>
    </div>
  );
}

/** What the model thought during a turn, folded: one block per step of the turn, in order. */
export function ThinkingFold({ steps }: { steps: string[] }) {
  return (
    <Fold inline title="thinking">
      {steps.map((text, i) => (
        <Code key={i} wrap comment={steps.length > 1 ? `step ${i + 1}` : undefined}>
          {text}
        </Code>
      ))}
    </Fold>
  );
}

/** The arguments a tool was called with as readable JSON. A stored call keeps them as a JSON string. */
export function callArguments(args: unknown): string | null {
  let value = args;
  if (typeof args === "string") {
    try {
      value = JSON.parse(args);
    } catch {
      return args || null; // not JSON: shown as it is
    }
  }
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && Object.keys(value).length === 0) return null;
  return JSON.stringify(value, null, 2);
}

/** How many lines a tool row's arguments box and result box show before they scroll (the "arguments" comment is one). */
export const TOOL_BOX_LINES = 5;

/** A tool call's arguments, quoted like its output. */
export function ToolArguments({ args }: { args: unknown }) {
  const text = callArguments(args);
  if (!text) return null;
  return (
    <Code wrap fill lines={TOOL_BOX_LINES} comment="arguments">
      {text}
    </Code>
  );
}
