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

  it("in a box narrower than two readable columns shows one column: the new script with the removed lines in it", async () => {
    // the diff's box measures 390 px (a phone); other boxes (CodeMirror's own) are left unmeasured
    class Narrow {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe(el: Element) {
        if (el.classList.contains("fd-diff")) setTimeout(() => this.report([{ contentRect: { width: 390 } } as ResizeObserverEntry], this as never));
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", Narrow);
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
