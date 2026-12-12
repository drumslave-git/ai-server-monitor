import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ThinkingFold, ThinkingPreview, TOOL_BOX_LINES, ToolArguments, callArguments } from "../../../src/components/Thinking";
import { tailSkip } from "../../../src/kit";

describe("ThinkingPreview", () => {
  const tail = () => screen.getByTestId("thinking-preview").querySelector<HTMLElement>(".fd-tail")!;

  it("draws the thinking as Markdown, not as raw marks", () => {
    render(<ThinkingPreview text={"The **disk** is full, see `/var/log`.\n\n- first\n- second"} />);
    const box = screen.getByTestId("thinking-preview");
    expect(box.querySelector("strong")).toHaveTextContent("disk");
    expect(box.querySelector("code")).toHaveTextContent("/var/log");
    expect(box.querySelectorAll("li")).toHaveLength(2);
    expect(box).not.toHaveTextContent("**");
    expect(box).not.toHaveTextContent("`");
  });

  it("follows the newest text", () => {
    const { rerender } = render(<ThinkingPreview text="The disk is full." />);
    expect(screen.getByTestId("thinking-preview")).toHaveTextContent("The disk is full.");
    rerender(<ThinkingPreview text={"The disk is full.\n\nLet me look at the logs."} />);
    expect(screen.getByTestId("thinking-preview")).toHaveTextContent("Let me look at the logs.");
  });

  it("is a window of ten lines with nothing to scroll: no scroll box inside, faded at the bottom only while the text fits", () => {
    render(<ThinkingPreview text="a short thought" />);
    expect(tail().style.getPropertyValue("--tail-lines")).toBe("10");
    expect(tail().classList.contains("fd-tail-cut")).toBe(false);
    // (the kit's Tail hides its overflow and fades; those styles are checked in real Chromium by tests/e2e/thinking.spec.ts)
    expect(screen.getByTestId("thinking-preview").querySelector("pre")).toBeNull();
  });

  it("fades the top edge too once the text reaches past the window", () => {
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight")!;
    // (jsdom has no layout: the text is 500 px tall in a window of 213)
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 500 });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 213 });
    try {
      render(<ThinkingPreview text="a long thought" />);
      expect(tail().classList.contains("fd-tail-cut")).toBe(true);
    } finally {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
      Object.defineProperty(HTMLElement.prototype, "clientHeight", client);
    }
  });

  it("leaves the top blank down to the bottom of the line its edge would cut, and nothing blank when the text fits", () => {
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight")!;
    const rects = (Range.prototype as { getClientRects?: unknown }).getClientRects;
    // (jsdom has no layout: the first line stands from -12.4 to 6.6 px, the window's top edge being 0, the next from 9.8 on)
    Range.prototype.getClientRects = () => [{ top: -12.4, bottom: 6.6 }, { top: 9.8, bottom: 28.8 }] as unknown as DOMRectList;
    try {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 500 });
      Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 213 });
      const { unmount } = render(<ThinkingPreview text="a long thought" />);
      expect(tail().style.getPropertyValue("--tail-skip")).toBe("7px");
      unmount();
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
      render(<ThinkingPreview text="a short thought" />);
      expect(tail().style.getPropertyValue("--tail-skip")).toBe("0px");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
      Object.defineProperty(HTMLElement.prototype, "clientHeight", client);
      (Range.prototype as { getClientRects?: unknown }).getClientRects = rects;
    }
  });
});

describe("tailSkip", () => {
  it("is the bottom of the lowest line that starts above the window's top edge and reaches below it", () => {
    expect(tailSkip([{ top: -12.4, bottom: 6.6 }, { top: 9.8, bottom: 28.8 }])).toBe(7);
    expect(tailSkip([{ top: -40, bottom: -21 }, { top: -17.7, bottom: 1.3 }, { top: 4.6, bottom: 23.6 }])).toBe(2);
  });

  it("is 0 when every line is whole in the window or wholly above it", () => {
    expect(tailSkip([])).toBe(0);
    expect(tailSkip([{ top: 0, bottom: 19 }, { top: 22.3, bottom: 41.3 }])).toBe(0);
    expect(tailSkip([{ top: -30, bottom: -11 }, { top: 0.2, bottom: 19.2 }])).toBe(0);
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

  it("scrolls inside five whole lines, its label one of them (the layout test measures them)", () => {
    const { container } = render(<ToolArguments args='{"path":"/var/log"}' />);
    const pre = container.querySelector<HTMLElement>("pre")!;
    expect(TOOL_BOX_LINES).toBe(5);
    expect(pre).toHaveClass("fd-code-lines");
    expect(pre.style.getPropertyValue("--code-lines")).toBe(String(TOOL_BOX_LINES));
  });

  it("shows nothing for a call without arguments", () => {
    const { container } = render(<ToolArguments args={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
