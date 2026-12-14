import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, LinkButton, PageHeader } from "../../../src/kit";

describe("PageHeader", () => {
  it("shows the title as the first-level heading inside a banner", () => {
    render(<PageHeader title="Jobs" />);
    expect(screen.getByRole("heading", { level: 1, name: "Jobs" })).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
  });

  it("subject: the heading is read out with what it is about, the line shows only the title (with or without a status)", () => {
    const { rerender } = render(<PageHeader title="Edit" subject="Example daily" back={{ label: "Example daily", href: "#/jobs/daily" }} />);
    const heading = screen.getByRole("heading", { level: 1, name: "Edit Example daily" });
    // shown: one word, its hint the title alone; the subject is visually hidden (the way back already names it)
    expect(heading).toHaveAttribute("title", "Edit");
    expect(heading.querySelector(".fd-sr")).toHaveTextContent("Example daily");
    expect(heading.childNodes[0].textContent).toBe("Edit");
    rerender(<PageHeader title="Edit" subject="Example daily" status={<span>saving failed</span>} />);
    expect(screen.getByRole("heading", { level: 1, name: "Edit Example daily" })).toBeInTheDocument();
    rerender(<PageHeader title="Jobs" />);
    expect(screen.getByRole("heading", { level: 1 }).querySelector(".fd-sr")).toBeNull();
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

  it("puts the back link before the title on its line, and the meta and note on the line under it", () => {
    render(<PageHeader title="Run 7" meta="finished 2 min ago" note="A run of a job" back={{ label: "jobs", href: "#/jobs" }}><button>run again</button></PageHeader>);
    const line = screen.getByRole("heading", { level: 1 }).parentElement!;
    expect(line).toHaveClass("fd-head-line");
    expect(line.firstElementChild).toBe(screen.getByRole("link", { name: /jobs/ }));
    expect(line).toContainElement(screen.getByRole("button", { name: "run again" }));
    const under = line.nextElementSibling!;
    expect(under).toHaveClass("fd-head-under");
    expect(under).toContainElement(screen.getByText("finished 2 min ago"));
    expect(under).toContainElement(screen.getByText("A run of a job"));
  });

  it("keeps the back link's word beside its arrow at every width: a phone hides it no more", () => {
    render(<PageHeader title="Run 7" back={{ label: "jobs", href: "#/jobs" }} />);
    expect(screen.getByRole("link", { name: "← jobs" })).toHaveAttribute("href", "#/jobs");
    expect(screen.getByText("jobs")).toHaveClass("fd-head-back-label");
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    expect(kit).not.toContain(".fd-head-back-label {");
    expect(kit).toContain(".fd-head-back { margin: -16px -12px -12px -14px; padding: 12px 14px; }");
  });

  it("lets a head's button with an icon that is not the main action show its icon alone on a phone, its word its name and hint", () => {
    render(
      <PageHeader title="Jobs">
        <LinkButton icon="gallery" href="#/jobs?view=gallery">gallery</LinkButton>
        <Button icon="filter">filters</Button>
        <Button>cancel</Button>
        <LinkButton variant="primary" icon="add" href="#/jobs/new">new check</LinkButton>
      </PageHeader>,
    );
    const gallery = screen.getByRole("link", { name: "gallery" });
    expect(gallery).toHaveClass("fd-btn-head");
    expect(screen.getByText("gallery")).toHaveClass("fd-btn-word");
    // the hint names it from an attribute, so the word is on the page once; it is the button's hint, not read out twice
    const hint = document.getElementById(gallery.getAttribute("interestfor")!)!;
    expect(hint).toHaveClass("fd-hint", "fd-hint-word");
    expect(hint).toHaveAttribute("data-word", "gallery");
    expect(hint).toHaveAttribute("aria-hidden", "true");
    expect(hint).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "filters" })).toHaveClass("fd-btn-head");
    // a button without an icon keeps its word
    const plain = screen.getByRole("button", { name: "cancel" });
    expect(plain).not.toHaveClass("fd-btn-head");
    expect(plain).not.toHaveClass("fd-btn-head-main");
    expect(plain).not.toHaveAttribute("interestfor");
    expect(plain.querySelector(".fd-btn-word")).toBeNull();
    // the page's main action shows its icon alone on a phone only: its own class, its hint marked as the main action's
    const main = screen.getByRole("link", { name: "new check" });
    expect(main).toHaveClass("fd-btn-head-main");
    expect(main).not.toHaveClass("fd-btn-head");
    expect(screen.getByText("new check")).toHaveClass("fd-btn-word");
    const mainHint = document.getElementById(main.getAttribute("interestfor")!)!;
    expect(mainHint).toHaveAttribute("data-word", "new check");
    expect(mainHint).toHaveAttribute("data-main", "");
    expect(hint).not.toHaveAttribute("data-main");
  });

  it("keeps the words of buttons with an icon outside a page head", () => {
    render(
      <>
        <LinkButton icon="gallery" href="#/jobs?view=gallery">gallery</LinkButton>
        <Button icon="filter">filters</Button>
      </>,
    );
    for (const el of [screen.getByRole("link", { name: "gallery" }), screen.getByRole("button", { name: "filters" })]) {
      expect(el).not.toHaveClass("fd-btn-head");
      expect(el).not.toHaveAttribute("interestfor");
    }
    expect(document.querySelector(".fd-hint")).toBeNull();
  });

  it("shows the icon alone in a main part narrower than L (1024px), and the word's hint only there", () => {
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    // the block of a main part narrower than L, the room main has, not the window (a window of 1024 has a main of 756px):
    // it holds the tablet's title and the head buttons' rules
    const narrow = kit.slice(kit.lastIndexOf("@container fd-main (width < 1024px) {", kit.indexOf(".fd-head .fd-head-acts > .fd-btn.fd-btn-head")));
    const block = narrow.slice(0, narrow.indexOf("\n}\n"));
    expect(block).toContain(".fd-head h1 { font-size: 2.5rem; }");
    expect(block).toContain(".fd-head .fd-head-acts > .fd-btn.fd-btn-head { position: relative; width: var(--control); padding-inline: 0; }");
    expect(block).toContain(".fd-btn-head > .fd-btn-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }");
    // no rule of the head asks the window below 1024px any more
    expect(kit).not.toContain("@media (max-width: 1023px) { .fd-head h1");
    // the phone's own block has its title: 1.125rem, where a tablet's is 2.5rem, on one line beside the way back, save and the menu
    const phone = kit.slice(kit.lastIndexOf("@media (max-width: 760px) {", kit.indexOf(".fd-head h1 { font-size: 1.125rem; }")));
    const phoneBlock = phone.slice(0, phone.indexOf("\n}\n"));
    expect(phoneBlock).toContain(".fd-head h1 { font-size: 1.125rem; }");
    expect(phoneBlock).not.toContain(".fd-btn.fd-btn-head {");
    // on a phone the main action shows its icon alone too, so the buttons stand beside the title on every page alike
    expect(phoneBlock).toContain(".fd-head .fd-head-acts > .fd-btn.fd-btn-head-main { position: relative; width: var(--control); padding-inline: 0; }");
    expect(phoneBlock).toContain(".fd-btn-head-main > .fd-btn-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }");
    expect(kit).toContain(".fd-hint-word::before { content: attr(data-word); }");
    expect(kit).toContain("@container fd-main (width >= 1024px) { .fd-hint-word { display: none; } }");
    expect(kit).toContain("@media (min-width: 761px) { .fd-hint-word[data-main] { display: none; } }");
    expect(readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8")).toContain("the head asks the\n  room main has, not the window");
  });

  it("has no line under the title without meta or note", () => {
    render(<PageHeader title="Jobs" />);
    expect(document.querySelector(".fd-head-under")).toBeNull();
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

  it("holds its buttons in the menu a phone opens with \"more actions\", a popover the button opens and a tap outside shuts", () => {
    render(
      <PageHeader title="Battery below half" back={{ label: "rules", href: "#/rules" }}>
        <Button icon="remove" variant="danger">
          delete
        </Button>
        <Button icon="discard">discard</Button>
        <Button icon="save" variant="primary">
          save
        </Button>
      </PageHeader>,
    );
    const acts = document.querySelector(".fd-head-acts")!;
    expect(acts).toHaveAttribute("popover", "auto");
    expect([...acts.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["delete", "discard", "save"]);
    const more = screen.getByRole("button", { name: "more actions" });
    expect(more).toHaveAttribute("popovertarget", acts.id);
    expect(more.closest(".fd-head-more")!.parentElement).toHaveClass("fd-head-actions");
    // the menu's buttons stay the page's own: no copy of them stands anywhere
    expect(screen.getAllByRole("button", { name: "save" })).toHaveLength(1);
  });

  it("has no \"more actions\" button without buttons", () => {
    render(<PageHeader title="Dashboard" />);
    expect(screen.queryByRole("button", { name: "more actions" })).not.toBeInTheDocument();
    expect(document.querySelector(".fd-head-acts")).toBeNull();
  });

  it("shows the menu on a phone only, for two or more buttons, each with its word, under the button and over the page", () => {
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    // at every width the buttons stand in the head's row as they are and the menu button is not there
    expect(kit).toContain(".fd-head-acts { display: contents; }");
    expect(kit).toContain(".fd-head-more { display: none; }");
    const phone = kit.slice(kit.lastIndexOf("@media (max-width: 760px) {", kit.indexOf(".fd-head h1 { font-size: 1.125rem; }")));
    const phoneBlock = phone.slice(0, phone.indexOf("\n}\n"));
    // two or more buttons besides the page's main action are the menu (the main action stands beside the title, round 4);
    // one stands beside the title as it is, and so does what is not a button (a status)
    expect(phoneBlock).toContain(
      ".fd-head-acts:has(> .fd-btn:not(.fd-btn-head-main) ~ .fd-btn:not(.fd-btn-head-main)):not(:popover-open) > .fd-btn:not(.fd-btn-head-main) { display: none; }",
    );
    expect(phoneBlock).toContain(
      ".fd-head-actions:has(> .fd-head-acts > .fd-btn:not(.fd-btn-head-main) ~ .fd-btn:not(.fd-btn-head-main)) > .fd-head-more { display: block; }",
    );
    // open, the buttons stand under each other with their icon and word, under the menu button
    expect(kit).toMatch(/\.fd-head-acts:popover-open \{ display: flex; flex-direction: column;/);
    expect(kit).toContain(".fd-head-acts:popover-open .fd-btn-word { position: static; width: auto; height: auto; overflow: visible; clip-path: none; white-space: normal; }");
    // a long name wraps inside its item, so the menu stays in the window
    expect(kit).toContain(".fd-head-acts:popover-open > .fd-btn { max-inline-size: 100%; white-space: normal; text-align: start; overflow-wrap: anywhere; padding-block: var(--space-1); }");
    expect(kit).toContain(".fd-head-acts:popover-open { max-inline-size: calc(100vw - 2 * var(--space-2)); }");
    expect(kit).toContain(".fd-head-acts:popover-open .fd-hint-word { display: none; }");
    expect(kit).toContain(".fd-head-acts:popover-open > .fd-btn-icon::after { content: attr(aria-label); }");
    expect(kit).toContain("position-anchor: --fd-head-more; position-area: block-end span-inline-start;");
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
  function page({ range, note, top = 24, bottom = 16, name = "--fd-page", still }: { range: number; note: number; top?: number; bottom?: number; name?: string; still?: boolean }) {
    render(
      <main className="fd-main">
        <div data-testid="scroller">
          <PageHeader title="Jobs" note="Prompts that run on a schedule" still={still} />
        </div>
      </main>,
    );
    const scroller = screen.getByTestId("scroller");
    const head = screen.getByRole("banner");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 500 + range });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
    // the line under the title, which folds away with its margin (none here)
    vi.spyOn(head.querySelector(".fd-head-under")!, "getBoundingClientRect").mockReturnValue({ height: note } as DOMRect);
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

  it("starts compactable: the first scroll of its page settles it", () => {
    const { scroller, head } = page({ range: 100, note: 40 });
    expect(head).not.toHaveClass("fd-head-still");
    fireEvent.scroll(scroller);
    expect(head).toHaveClass("fd-head-still");
  });

  it("with still, holds its head full until its page first scrolls, and settles it from then on as any head", () => {
    // the first scroll of a page (the one that takes a chat thread to its end as it opens) runs the compaction before the
    // scroll event says whether the head may turn compact: the head started compactable, it turned compact for a frame on
    // a page with little to scroll, and that page lost its end
    const { scroller, head } = page({ range: 200, note: 40, still: true });
    expect(head).toHaveClass("fd-head-still");
    fireEvent.scroll(scroller);
    expect(head).not.toHaveClass("fd-head-still");
  });

  it("listens only to the scroller its compaction follows", () => {
    const { scroller, head } = page({ range: 100, note: 40, name: "none" });
    fireEvent.scroll(scroller);
    expect(head).not.toHaveClass("fd-head-still");
  });

  it("holds the compact head by its class once the page has scrolled past the shrink, and runs the compaction again under it", () => {
    const { scroller, head } = page({ range: 200, note: 40 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 200 });
    fireEvent.scroll(scroller);
    expect(head).toHaveClass("fd-head-done");
    scroller.scrollTop = 30;
    fireEvent.scroll(scroller);
    expect(head).not.toHaveClass("fd-head-done");
  });

  it("a head kept full is never held compact", () => {
    const { scroller, head } = page({ range: 100, note: 40 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, value: 100 });
    fireEvent.scroll(scroller);
    expect(head).toHaveClass("fd-head-still");
    expect(head).not.toHaveClass("fd-head-done");
  });

  it("the head held compact runs no compaction and stands as its end in the stylesheet", () => {
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    const supports = kit.slice(kit.indexOf("@supports ((animation-timeline: scroll())"));
    const block = supports.slice(0, supports.indexOf("\n}\n"));
    const end = (name: string) => kit.slice(kit.indexOf(`@keyframes ${name} { to { `) + `@keyframes ${name} { to { `.length).split(" } }")[0];
    expect(block).toContain(`.fd-head-sticky.fd-head-done { animation: none; ${end("fd-head-compact")} }`);
    expect(block).toContain(`.fd-head-sticky.fd-head-done > .fd-head-under { animation: none; ${end("fd-head-note")} }`);
  });

  it("the still head runs no compaction in the stylesheet", () => {
    const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
    const supports = kit.slice(kit.indexOf("@supports ((animation-timeline: scroll())"));
    expect(supports.slice(0, supports.indexOf("\n}\n"))).toContain(".fd-head-sticky.fd-head-still, .fd-head-sticky.fd-head-still > .fd-head-under { animation: none; }");
  });
});
