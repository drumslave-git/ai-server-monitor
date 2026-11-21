import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ThinkingFold, ThinkingPreview, ToolArguments, callArguments } from "../../../src/components/Thinking";

describe("ThinkingPreview", () => {
  it("shows the thinking and follows the newest text", () => {
    const { rerender } = render(<ThinkingPreview text="The disk is full." />);
    const pre = screen.getByTestId("thinking-preview").querySelector("pre")!;
    expect(pre).toHaveTextContent("The disk is full.");
    // (jsdom has no layout: the window is as tall as its text, and the scroll position is the end)
    Object.defineProperty(pre, "scrollHeight", { configurable: true, value: 480 });
    rerender(<ThinkingPreview text={"The disk is full.\nLet me look at the logs."} />);
    expect(pre).toHaveTextContent("Let me look at the logs.");
    expect(pre.scrollTop).toBe(480);
  });

  it("caps its height at ten lines of the block as it is drawn", () => {
    const real = window.getComputedStyle;
    window.getComputedStyle = ((el: Element) => {
      const style = real(el);
      return el.tagName === "PRE"
        ? ({ lineHeight: "20px", paddingTop: "4px", paddingBottom: "4px", borderTopWidth: "1px", borderBottomWidth: "1px" } as CSSStyleDeclaration)
        : style;
    }) as typeof window.getComputedStyle;
    try {
      render(<ThinkingPreview text="a" />);
      const pre = screen.getByTestId("thinking-preview").querySelector("pre")!;
      expect(pre.style.maxHeight).toBe("210px");
    } finally {
      window.getComputedStyle = real;
    }
  });
});

describe("ThinkingFold", () => {
  it("is closed and holds the thinking of one step", () => {
    const { container } = render(<ThinkingFold steps={["First I check the pool."]} />);
    const fold = container.querySelector("details")!;
    expect(fold.open).toBe(false);
    expect(screen.getByText("thinking")).toBeInTheDocument();
    expect(screen.getByText("First I check the pool.")).toBeInTheDocument();
    expect(screen.queryByText("step 1")).not.toBeInTheDocument();
  });

  it("numbers the steps when there are several, in order", () => {
    render(<ThinkingFold steps={["one", "two"]} />);
    expect(screen.getByText("step 1")).toBeInTheDocument();
    expect(screen.getByText("step 2")).toBeInTheDocument();
    const text = document.body.textContent ?? "";
    expect(text.indexOf("one")).toBeLessThan(text.indexOf("two"));
  });
});

describe("callArguments", () => {
  it("pretty-prints an object", () => {
    expect(callArguments({ command: "df -h" })).toBe('{\n  "command": "df -h"\n}');
  });

  it("reads the JSON string a stored call keeps", () => {
    expect(callArguments('{"command":"df -h","n":2}')).toBe('{\n  "command": "df -h",\n  "n": 2\n}');
  });

  it("keeps text that is not JSON as it is, and says nothing for no arguments", () => {
    expect(callArguments("not json")).toBe("not json");
    expect(callArguments("")).toBeNull();
    expect(callArguments({})).toBeNull();
    expect(callArguments("{}")).toBeNull();
    expect(callArguments(undefined)).toBeNull();
    expect(callArguments(null)).toBeNull();
  });
});

describe("ToolArguments", () => {
  it("shows the arguments under their label", () => {
    render(<ToolArguments args='{"path":"/var/log"}' />);
    expect(screen.getByText("arguments")).toBeInTheDocument();
    expect(screen.getByText(/"path": "\/var\/log"/)).toBeInTheDocument();
  });

  it("shows nothing for a call without arguments", () => {
    const { container } = render(<ToolArguments args={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
