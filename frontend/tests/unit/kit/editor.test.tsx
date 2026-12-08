import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CodeEditor, DiffView, scriptLanguage } from "../../../src/kit/editor";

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

  it("wraps a line longer than its box, so no part of the script is out of sight at the side", async () => {
    render(<CodeEditor value="echo hi" label="Script" />);
    const box = await screen.findByRole("textbox", { name: "Script" });
    expect(box).toHaveClass("cm-lineWrapping");
  });

  it("grow marks the editor that takes its column's free height, at least its min height", async () => {
    const { container } = render(<CodeEditor value="echo hi" label="Script" minHeight="14rem" maxHeight="32rem" grow />);
    await screen.findByRole("textbox", { name: "Script" });
    const box = container.querySelector(".fd-editor")!;
    expect(box).toHaveClass("fd-editor-grow");
    expect((box as HTMLElement).style.getPropertyValue("--fd-editor-min")).toBe("14rem");
  });

  it("without grow the editor keeps its max height and no grow class", async () => {
    const { container } = render(<CodeEditor value="echo hi" label="Script" />);
    await screen.findByRole("textbox", { name: "Script" });
    expect(container.querySelector(".fd-editor")).not.toHaveClass("fd-editor-grow");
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
