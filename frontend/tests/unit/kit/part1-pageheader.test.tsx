import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageHeader } from "../../../src/kit";

describe("PageHeader", () => {
  it("shows the title as the first-level heading inside a banner", () => {
    render(<PageHeader title="Jobs" />);
    expect(screen.getByRole("heading", { level: 1, name: "Jobs" })).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });

  it("shows the note under the title only when given", () => {
    const { rerender } = render(<PageHeader title="Jobs" />);
    expect(screen.queryByText("Prompts that run on a schedule")).not.toBeInTheDocument();
    rerender(<PageHeader title="Jobs" note="Prompts that run on a schedule" />);
    expect(screen.getByText("Prompts that run on a schedule")).toBeInTheDocument();
  });

  it("shows a back link with an arrow, going to its href", () => {
    render(<PageHeader title="Run 7" back={{ label: "jobs", href: "#/jobs" }} />);
    const back = screen.getByRole("link", { name: /jobs/ });
    expect(back).toHaveAttribute("href", "#/jobs");
    expect(back).toHaveTextContent("← jobs");
  });

  it("shows meta beside the back link, or alone", () => {
    const { rerender } = render(<PageHeader title="Run 7" meta="finished 2 min ago" />);
    expect(screen.getByText("finished 2 min ago")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    rerender(<PageHeader title="Run 7" meta="finished 2 min ago" back={{ label: "jobs", href: "#/jobs" }} />);
    expect(screen.getByText("finished 2 min ago")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /jobs/ })).toBeInTheDocument();
  });

  it("shows the actions (children)", () => {
    render(
      <PageHeader title="Jobs">
        <button>new job</button>
      </PageHeader>,
    );
    expect(screen.getByRole("button", { name: "new job" })).toBeInTheDocument();
  });

  it("shows the tools (a filter row) with the title", () => {
    render(<PageHeader title="Logs" tools={<input aria-label="search logs" />} />);
    expect(screen.getByLabelText("search logs")).toBeInTheDocument();
  });

  it("has no fold button without a fold name, even with tools", () => {
    render(<PageHeader title="Logs" tools={<input aria-label="search logs" />} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("has no fold button when there are no tools, even with a fold name", () => {
    render(<PageHeader title="Logs" fold="filters" />);
    expect(screen.queryByRole("button", { name: "filters" })).not.toBeInTheDocument();
  });

  it("the fold button, named by fold, starts closed and toggles aria-expanded on each click", async () => {
    const user = userEvent.setup();
    render(<PageHeader title="Logs" tools={<input aria-label="search logs" />} fold="filters" />);
    const fold = screen.getByRole("button", { name: "filters" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    await user.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    await user.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "false");
  });

  it("the fold button controls the element that holds the tools", () => {
    render(<PageHeader title="Logs" tools={<input aria-label="search logs" />} fold="filters" />);
    const fold = screen.getByRole("button", { name: "filters" });
    const target = document.getElementById(fold.getAttribute("aria-controls")!);
    expect(target).not.toBeNull();
    expect(target).toContainElement(screen.getByLabelText("search logs"));
  });

  it("keeps the tools in the document whether folded or open", async () => {
    const user = userEvent.setup();
    render(<PageHeader title="Logs" tools={<input aria-label="search logs" />} fold="filters" />);
    expect(screen.getByLabelText("search logs")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "filters" }));
    expect(screen.getByLabelText("search logs")).toBeInTheDocument();
  });

  it("two headers on a page give their fold buttons different controlled ids", () => {
    render(
      <>
        <PageHeader title="A" tools={<span>t1</span>} fold="filters a" />
        <PageHeader title="B" tools={<span>t2</span>} fold="filters b" />
      </>,
    );
    const a = screen.getByRole("button", { name: "filters a" }).getAttribute("aria-controls");
    const b = screen.getByRole("button", { name: "filters b" }).getAttribute("aria-controls");
    expect(a).not.toBe(b);
  });
});

describe("PageHeader on a page with little to scroll", () => {
  const real = window.getComputedStyle.bind(window);
  afterEach(() => vi.restoreAllMocks());

  /** A page in its scroller: the head's note `note` px tall, its padding `top`/`bottom` px, the scroller `range` px to scroll. */
  function page({ range, note, top = 24, bottom = 16, name = "--fd-page" }: { range: number; note: number; top?: number; bottom?: number; name?: string }) {
    render(
      <main className="fd-main">
        <div data-testid="scroller">
          <PageHeader title="Jobs" note="Prompts that run on a schedule" />
        </div>
      </main>,
    );
    const scroller = screen.getByTestId("scroller");
    const head = screen.getByRole("banner");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 500 + range });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
    vi.spyOn(screen.getByText("Prompts that run on a schedule"), "getBoundingClientRect").mockReturnValue({ height: note } as DOMRect);
    const tokens: Record<string, string> = { "--space-3": "12px", "--head-shrink": "64px" };
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element) => {
      if (el === scroller) return { scrollTimelineName: name } as CSSStyleDeclaration;
      if (el === head) return { paddingTop: `${top}px`, paddingBottom: `${bottom}px`, getPropertyValue: (n: string) => tokens[n] ?? "" } as unknown as CSSStyleDeclaration;
      return real(el);
    });
    return { scroller, head };
  }

  it("keeps its head full where the range left once compact is shorter than the shrink", () => {
    // what compacting gives back: the note (40) and the padding down to 12px (12 + 4): 56px; 100 - 56 = 44, under 64
    const { scroller, head } = page({ range: 100, note: 40 });
    fireEvent.scroll(scroller);
    expect(head).toHaveClass("fd-head-still");
  });

  it("turns compact where the page scrolls on past the shrink once the head is compact", () => {
    const { scroller, head } = page({ range: 200, note: 40 });
    head.classList.add("fd-head-still"); // as left by a short page before
    fireEvent.scroll(scroller);
    expect(head).not.toHaveClass("fd-head-still");
  });

  it("gives the same answer while the head is half compact: the range now less what it has still to give back", () => {
    // full: 130 to scroll, 56 to give back, 74 left. Half way: the note 20, the padding 18 and 14 (28 still to give back),
    // so the range is 102 now: 74 left all the same
    const { scroller, head } = page({ range: 102, note: 20, top: 18, bottom: 14 });
    head.classList.add("fd-head-still");
    fireEvent.scroll(scroller);
    expect(head).not.toHaveClass("fd-head-still");
  });

  it("listens only to the scroller its compaction follows", () => {
    const { scroller, head } = page({ range: 100, note: 40, name: "none" });
    fireEvent.scroll(scroller);
    expect(head).not.toHaveClass("fd-head-still");
  });

  it("the still head runs no compaction in the stylesheet", () => {
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    const supports = kit.slice(kit.indexOf("@supports ((animation-timeline: scroll())"));
    expect(supports.slice(0, supports.indexOf("\n}\n"))).toContain(".fd-head-sticky.fd-head-still, .fd-head-sticky.fd-head-still :is(.fd-head-note, .fd-head-over .fd-meta) { animation: none; }");
  });
});
