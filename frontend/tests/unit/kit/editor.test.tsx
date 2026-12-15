import { render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CodeEditor, DiffView, scriptLanguage } from "../../../src/kit/editor";

const readme = readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8");
const kitCss = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");

describe("scriptLanguage", () => {
  it("reads the language from the shebang", () => {
    expect(scriptLanguage("#!/usr/bin/env python3\nprint(1)")).toBe("python");
    expect(scriptLanguage("#!/usr/bin/python\n")).toBe("python");
    expect(scriptLanguage("#!/bin/bash\necho")).toBe("shell");
    expect(scriptLanguage("#!/bin/sh\necho")).toBe("shell");
    expect(scriptLanguage("#!/usr/bin/env bash\necho")).toBe("shell");
    expect(scriptLanguage("#!/usr/bin/awk -f\nBEGIN{}")).toBe("plain");
    expect(scriptLanguage("echo no shebang")).toBe("plain");
    expect(scriptLanguage("")).toBe("plain");
  });
});

describe("CodeEditor line numbers", () => {
  // jsdom lays nothing out, so it cannot show that a number's box is as tall as its line; it can show the rule that makes it so
  // is in the editor's theme (the e2e gate's cut-text check shows the result in a browser)
  it("never lets a line number's box be shorter than a line, which the gutter would cut the last one by", async () => {
    render(<CodeEditor value={"#!/bin/bash\necho hi\n"} label="Script" readOnly />);
    await screen.findByRole("textbox", { name: "Script" });
    const css = [...document.querySelectorAll("style")].map((s) => s.textContent).join("\n");
    expect(css).toMatch(/\.cm-lineNumbers \.cm-gutterElement:not\(:first-child\)\s*\{[^}]*min-height: 1lh/);
  });
});

describe("CodeEditor", () => {
  it("shows the script in an editor named by its label and reports a change", async () => {
    const onChange = vi.fn();
    const { container } = render(<CodeEditor value={"#!/bin/bash\necho hi"} onChange={onChange} label="Script" />);
    const box = await screen.findByRole("textbox", { name: "Script" });
    expect(box).toHaveAttribute("contenteditable", "true");
    expect(box).toHaveTextContent("echo hi");
    expect(container.querySelector(".fd-editor")).toHaveAttribute("data-language", "shell");
    expect(container.querySelector(".cm-lineNumbers")).not.toBeNull();
  });

  it("lang names the language of a text with no shebang: a one-line command is shell, an MCP call's arguments JSON", async () => {
    const { container, unmount } = render(<CodeEditor value="docker stop app" label="Command" lang="shell" />);
    await screen.findByRole("textbox", { name: "Command" });
    expect(container.querySelector(".fd-editor")).toHaveAttribute("data-language", "shell");
    unmount();
    // JSON is highlighted: its keys and numbers are marked
    const json = render(<CodeEditor value={'{\n  "id": 7\n}'} label="Arguments" lang="json" />);
    const box = await screen.findByRole("textbox", { name: "Arguments" });
    expect(json.container.querySelector(".fd-editor")).toHaveAttribute("data-language", "json");
    await waitFor(() => expect(box.querySelectorAll(".cm-line span").length).toBeGreaterThan(0));
    // without lang a text with no shebang stays plain
    json.unmount();
    const plain = render(<CodeEditor value={'{"id": 7}'} label="Plain" />);
    await screen.findByRole("textbox", { name: "Plain" });
    expect(plain.container.querySelector(".fd-editor")).toHaveAttribute("data-language", "plain");
  });

  it("wraps a line longer than its box, so no part of the script is out of sight at the side", async () => {
    render(<CodeEditor value="echo hi" label="Script" />);
    const box = await screen.findByRole("textbox", { name: "Script" });
    expect(box).toHaveClass("cm-lineWrapping");
  });

  it("a script's editor has no height cap: it is as tall as the script, the pane scrolls (README.md)", async () => {
    const { container } = render(<CodeEditor value="echo hi" label="Script" minHeight="14rem" />);
    await screen.findByRole("textbox", { name: "Script" });
    expect(container.querySelector<HTMLElement>(".cm-editor")!.style.maxHeight).toBe("");
    expect(readme).toContain("a script's editor has no `maxHeight`: it is as tall as the script");
  });

  it("is as tall as its script unless it fills: only the script being written takes the height its column leaves (README.md)", async () => {
    const { container } = render(<CodeEditor value="echo hi" label="Script" />);
    await screen.findByRole("textbox", { name: "Script" });
    expect(container.querySelector(".fd-editor")!.className).toBe("fd-editor");
    expect(readme).toContain("`fill`: the script being written (a check's) also takes the height its column leaves in Cols side by side");
  });

  it("fill marks the editor that grows into its column (kit.css: only in a column of Cols, so stacked it keeps its height)", async () => {
    const { container } = render(<CodeEditor value="echo hi" label="Script" fill />);
    await screen.findByRole("textbox", { name: "Script" });
    expect(container.querySelector(".fd-editor")).toHaveClass("fd-editor", "fd-editor-fill");
    expect(container.querySelector<HTMLElement>(".cm-editor")!.style.maxHeight).toBe("");
    // it grows only where its column stands beside another: a stacked column (a phone, where the parts of a column with
    // the assist slot stand among the columns) says it does not, so a short script is no tall box there
    expect(kitCss).toContain(".fd-cols > * { flex: none; min-width: 0; --fd-fill: 0; }");
    expect(kitCss).toContain(".fd-editor-fill, .fd-editor-fill > div { flex: var(--fd-fill, 0) 0 auto; display: flex; flex-direction: column; }");
    expect(kitCss).toContain(".fd-editor.fd-editor-fill .cm-editor { flex: var(--fd-fill, 0) 0 auto; }");
  });

  it("read-only is not editable", async () => {
    render(<CodeEditor value={"#!/usr/bin/env python3\nprint(1)"} label="Example" readOnly />);
    const box = await screen.findByRole("textbox", { name: "Example" });
    expect(box).toHaveAttribute("contenteditable", "false");
  });
});

describe("DiffView", () => {
  it("shows the old and the new script side by side", async () => {
    const { container } = render(<DiffView before={"#!/bin/bash\necho old"} after={"#!/bin/bash\necho new"} labels={["Old", "New"]} />);
    await waitFor(() => expect(container.querySelectorAll(".cm-editor")).toHaveLength(2));
    const [a, b] = [...container.querySelectorAll(".cm-content")];
    expect(a).toHaveTextContent("echo old");
    expect(b).toHaveTextContent("echo new");
    expect(a).toHaveAttribute("aria-label", "Old");
    expect(b).toHaveAttribute("aria-label", "New");
    expect(a).toHaveAttribute("contenteditable", "false");
    // long lines wrap on both sides, so no change is out of sight at the right
    expect(a).toHaveClass("cm-lineWrapping");
    expect(b).toHaveClass("cm-lineWrapping");
  });

  /** A ResizeObserver that reports `width` for the diff's box and leaves CodeMirror's own boxes unmeasured. */
  const boxOf = (width: number) =>
    class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe(el: Element) {
        if (el.classList.contains("fd-diff")) setTimeout(() => this.report([{ contentRect: { width } } as ResizeObserverEntry], this as never));
      }
      unobserve() {}
      disconnect() {}
    };

  it.each([390, 1100, 1471])("in a %i px box (under two whole lines of code, 92rem) shows one column", async (width) => {
    vi.stubGlobal("ResizeObserver", boxOf(width));
    try {
      const { container } = render(<DiffView before={"#!/bin/bash\necho old"} after={"#!/bin/bash\necho new"} labels={["Old", "New"]} />);
      await waitFor(() => expect(container.querySelector(".fd-diff")).toHaveAttribute("data-layout", "column"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("in a box that holds two whole lines of code (92rem, 1472 px) stands side by side", async () => {
    vi.stubGlobal("ResizeObserver", boxOf(1472));
    try {
      const { container } = render(<DiffView before={"#!/bin/bash\necho old"} after={"#!/bin/bash\necho new"} labels={["Old", "New"]} />);
      await waitFor(() => expect(container.querySelectorAll(".cm-editor")).toHaveLength(2));
      expect(container.querySelector(".fd-diff")).toHaveAttribute("data-layout", "sides");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("in a narrow box shows one column: the new script with the removed lines in it", async () => {
    vi.stubGlobal("ResizeObserver", boxOf(390));
    try {
      const { container } = render(<DiffView before={"#!/bin/bash\necho old"} after={"#!/bin/bash\necho new"} labels={["Old", "New"]} />);
      await waitFor(() => expect(container.querySelector(".fd-diff")).toHaveAttribute("data-layout", "column"));
      await waitFor(() => expect(container.querySelectorAll(".cm-editor")).toHaveLength(1));
      const content = container.querySelector(".cm-content");
      expect(content).toHaveAttribute("aria-label", "New");
      expect(content).toHaveAttribute("contenteditable", "false");
      expect(content).toHaveTextContent("echo new");
      expect(container.querySelector(".cm-deletedChunk")).toHaveTextContent("echo old");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
