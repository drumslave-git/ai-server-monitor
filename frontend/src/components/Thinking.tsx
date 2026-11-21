import { useLayoutEffect, useRef, useState } from "react";
import { Code, Fold } from "../kit";

/** The owner's number: the live preview of the model's thinking is about this many lines tall. */
export const PREVIEW_LINES = 10;

/** The reasoning the model streams before it answers, while it streams: a window of
 *  PREVIEW_LINES lines that follows the newest text. */
export function ThinkingPreview({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const pre = () => box.current?.querySelector("pre") ?? null;

  // The height of PREVIEW_LINES lines of the Code block as it is drawn (padding and border included).
  useLayoutEffect(() => {
    const el = pre();
    if (!el) return;
    const css = getComputedStyle(el);
    const line = parseFloat(css.lineHeight);
    if (Number.isNaN(line)) return;
    const frame = [css.paddingTop, css.paddingBottom, css.borderTopWidth, css.borderBottomWidth].reduce((sum, v) => sum + (parseFloat(v) || 0), 0);
    setHeight(Math.round(line * PREVIEW_LINES + frame));
  }, []);

  useLayoutEffect(() => {
    const el = pre();
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, height]);

  return (
    <div ref={box} data-testid="thinking-preview">
      <Code wrap maxHeight={height}>
        {text}
      </Code>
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

/** A tool call's arguments, quoted like its output. */
export function ToolArguments({ args }: { args: unknown }) {
  const text = callArguments(args);
  if (!text) return null;
  return (
    <Code wrap maxHeight={120} comment="arguments">
      {text}
    </Code>
  );
}
