// The kit's code editor and diff view (CodeMirror 6). The look is the kit's tokens, so dark and light follow the system
// scheme without a second theme; the language comes from the script's shebang line, or is named (a command, JSON).
import { python } from "@codemirror/lang-python";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { json } from "@codemirror/legacy-modes/mode/javascript";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { tags } from "@lezer/highlight";
import ReactCodeMirror, { EditorState, EditorView, type Extension } from "@uiw/react-codemirror";
import { unifiedMergeView } from "@codemirror/merge";
import CodeMirrorMerge from "react-codemirror-merge";
import { rootPx } from "./index";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

/** What a script is written in, read from its first line: `#!/usr/bin/env python3` is python, `#!/bin/bash` (or sh, dash,
 *  zsh, ksh) is shell, anything else (awk, perl, no shebang) is plain text. */
export type ScriptLanguage = "python" | "shell" | "plain";
export function scriptLanguage(script: string): ScriptLanguage {
  const first = script.split("\n", 1)[0];
  if (!first.startsWith("#!")) return "plain";
  if (/\bpython[\d.]*\b/.test(first)) return "python";
  if (/\b(ba|da|z|k|a)?sh\b/.test(first)) return "shell";
  return "plain";
}

/** What an editor highlights: a script's language, or JSON (an MCP call's arguments). */
export type CodeLanguage = ScriptLanguage | "json";
const MODES: Record<CodeLanguage, Extension[]> = {
  python: [python()],
  shell: [StreamLanguage.define(shell)],
  json: [StreamLanguage.define(json)],
  plain: [],
};
const language = (script: string): Extension[] => MODES[scriptLanguage(script)];

const look = EditorView.theme({
  "&": { color: "var(--text)", backgroundColor: "var(--bg)", fontSize: "0.9375rem", border: "1px solid var(--line)" },
  "&.cm-focused": { outline: "2px solid var(--focus)", outlineOffset: "2px" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.5" },
  ".cm-content": { caretColor: "var(--text)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "var(--panel)", color: "var(--text)", border: "none", borderRight: "1px solid var(--line)" },
  // A line number is never shorter than the line it numbers. Until CodeMirror has measured the text it sizes every number to its
  // estimate of a line (14px), shorter than the kit's line (1.5 × the font size): the number's box, the last one's at the foot of
  // the gutter, was then shorter than the number, which the gutter (overflow: hidden) cut. The first child is CodeMirror's own
  // spacer (height 0, hidden), which must stay flat.
  ".cm-lineNumbers .cm-gutterElement:not(:first-child)": { minHeight: "1lh" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--raised) 60%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--raised)", color: "var(--text)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--info-text) 35%, transparent)",
  },
  // the bracket that pairs with the one at the cursor: a tint behind it, as a highlight, while the editor has the focus
  // (CodeMirror's own rule). An outline round one glyph read as a struck-through "}", and round "{}" as a doubled box, and
  // it stood in every editor not in use (its cursor rests at the start, beside the "{" of a JSON text)
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--ok-text) 30%, transparent)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "color-mix(in srgb, var(--crit-text) 30%, transparent)" },
  // the merge view: added and removed lines in the kit's tones
  ".cm-changedLine": { backgroundColor: "color-mix(in srgb, var(--ok-text) 14%, transparent)" },
  ".cm-deletedChunk, .cm-deletedLine": { backgroundColor: "color-mix(in srgb, var(--crit-text) 14%, transparent)" },
  ".cm-insertedLine": { backgroundColor: "color-mix(in srgb, var(--ok-text) 14%, transparent)" },
  ".cm-changedText, ins.cm-insertedLine, ins.cm-insertedLine .cm-changedText": { backgroundColor: "color-mix(in srgb, var(--ok-text) 30%, transparent)", textDecoration: "none" },
  "del.cm-deletedLine .cm-changedText, .cm-deletedChunk .cm-changedText": { backgroundColor: "color-mix(in srgb, var(--crit-text) 30%, transparent)" },
  ".cm-changeGutter": { width: "3px", paddingLeft: "0" },
  "&.cm-merge-b .cm-changedLineGutter, .cm-insertedLineGutter": { background: "var(--ok-text)" },
  "&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter": { background: "var(--crit-text)" },
});

const colours = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword], color: "var(--info-text)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--ok-text)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--warn-text)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--text)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], color: "var(--text)", fontWeight: "600" },
  { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: "var(--text)" },
  { tag: [tags.operator, tags.punctuation, tags.separator], color: "var(--text)" },
  { tag: [tags.className, tags.typeName, tags.namespace], color: "var(--warn-text)" },
  { tag: [tags.invalid], color: "var(--crit-text)" },
]);

const BASE: Extension[] = [look, syntaxHighlighting(colours)];
const READ_ONLY: Extension[] = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
const named = (label: string): Extension => EditorView.contentAttributes.of({ "aria-label": label });
const INVALID: Extension = EditorView.contentAttributes.of({ "aria-invalid": "true" });
const SETUP = { foldGutter: false, autocompletion: false, highlightActiveLine: false, highlightActiveLineGutter: false } as const;

/** A script editor (CodeMirror 6): line numbers, the language of the shebang line, the kit's colours. `label` is its accessible
 *  name. lang: the language of a text that has no shebang line (a one-line shell command, JSON arguments). readOnly: shows a script that cannot be changed (the gallery, a stored run). maxHeight scrolls inside that height;
 *  a script's editor has none, so the whole script is in sight and its pane scrolls (README.md, "Scripts and numbers").
 *  A line longer than the box wraps (its number marks where it starts), so no part of a script is out of sight at the side.
 *  It is as tall as its script, never a box of its own lines inside a pane.
 *  fill: the script being written is the page's work: in a column of Cols that stands beside another (a check's script
 *  beside Write with AI) the editor also takes the height its column leaves under the rest, so a short script is no
 *  strip over an empty column (the starter script of a new check took a third of a 3440x1440 window, the rest of its
 *  column bare); a longer script makes it as tall as the script and its column scrolls (README.md, "Layout system"). */
export function CodeEditor({
  value,
  onChange,
  label,
  readOnly,
  fill,
  minHeight = "12rem",
  maxHeight,
  lang,
  invalid,
}: {
  value: string;
  onChange?: (value: string) => void;
  label: string;
  readOnly?: boolean;
  fill?: boolean;
  /** CSS lengths. */
  minHeight?: string;
  maxHeight?: string;
  lang?: CodeLanguage;
  /** The text is wrong (its Field shows why): the border of an invalid input, and aria-invalid on the text. */
  invalid?: boolean;
}) {
  const kind = lang ?? scriptLanguage(value);
  const extensions = useMemo(
    () => [...BASE, ...MODES[kind], EditorView.lineWrapping, named(label), ...(invalid ? [INVALID] : []), ...(readOnly ? READ_ONLY : [])],
    [kind, label, readOnly, invalid],
  );
  return (
    <div className={["fd-editor", fill && "fd-editor-fill", invalid && "fd-editor-invalid"].filter(Boolean).join(" ")} data-language={kind}>
      <ReactCodeMirror
        value={value}
        onChange={onChange}
        extensions={extensions}
        theme="none"
        basicSetup={SETUP}
        minHeight={minHeight}
        maxHeight={maxHeight}
        readOnly={readOnly}
        editable={!readOnly}
      />
    </div>
  );
}

/** Side by side, each version needs a whole line of code: 46rem of code (the prose measure, --measure-prose, as wide as a
 *  line of code reads whole). Under twice that width of its box the diff is one column, so a line is not cut into short pieces. */
const SIDE_BY_SIDE_MIN_REM = 2 * 46;

/** The width of a box as it changes; 0 until it is measured. */
function useBoxWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return width;
}

/** Two versions of a script, the changes marked, read-only. Side by side (the old one at the left) where the box holds two
 *  whole lines of code (92rem); in a narrower box one column: the new script, each removed part over the lines that replaced it.
 *  Long lines wrap in both, so no change is out of sight at the side. */
export function DiffView({ before, after, labels }: { before: string; after: string; labels: [string, string] }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useBoxWidth(box);
  const narrow = width > 0 && width < SIDE_BY_SIDE_MIN_REM * rootPx();
  const kind = scriptLanguage(after || before);
  const lang = useMemo(() => language(after || before), [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const setup = { ...SETUP, lineNumbers: true };
  const unified = useMemo(
    () => [
      ...BASE,
      ...lang,
      ...READ_ONLY,
      EditorView.lineWrapping,
      named(labels[1]),
      unifiedMergeView({ original: before, mergeControls: false, gutter: true, highlightChanges: true, syntaxHighlightDeletions: true }),
    ],
    [before, lang, labels[1]], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return (
    <div ref={box} className="fd-diff" data-language={kind} data-layout={narrow ? "column" : "sides"}>
      {narrow ? (
        <ReactCodeMirror value={after} extensions={unified} theme="none" basicSetup={setup} readOnly editable={false} />
      ) : (
        <CodeMirrorMerge theme="none" orientation="a-b" highlightChanges gutter>
          <CodeMirrorMerge.Original value={before} basicSetup={setup} extensions={[...BASE, ...lang, ...READ_ONLY, EditorView.lineWrapping, named(labels[0])]} />
          <CodeMirrorMerge.Modified value={after} basicSetup={setup} extensions={[...BASE, ...lang, ...READ_ONLY, EditorView.lineWrapping, named(labels[1])]} />
        </CodeMirrorMerge>
      )}
    </div>
  );
}
