import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Rail, BottomBar, type NavItem } from "../../../src/kit";

const items: NavItem[] = [
  { key: "dashboard", label: "dashboard", href: "#/", icon: "dashboard" },
  { key: "approvals", label: "approvals", href: "#/approvals", icon: "approvals", count: 3 },
  { key: "jobs", label: "jobs", href: "#/jobs", icon: "jobs", count: 0 },
  { key: "logs", label: "logs", href: "#/logs" },
];

/** The element that holds this whole line (Parts puts each part in a span of its own). */
const line = (text: string) =>
  screen.getByText((_, el) => el?.textContent === text && ![...el.children].some((c) => c.textContent === text));

describe("Rail", () => {
  it("renders the brand, a version and the live state", () => {
    render(<Rail items={items} active="dashboard" live version={["v0.9.1", "abc1234"]} />);
    expect(screen.getByText("ai server monitor")).toBeInTheDocument();
    expect(line("v0.9.1 · abc1234 · live")).toBeInTheDocument();
    expect(screen.getAllByTitle("Live updates on").length).toBeGreaterThan(0);
  });

  it("keeps each part of the version line whole, the dot starting the part after it (hidden where that part starts a line)", () => {
    render(<Rail items={items} active="dashboard" live={false} version={["v0.9.1", "abc1234"]} />);
    const parts = [...line("v0.9.1 · abc1234 · reconnecting").querySelectorAll(".fd-whole")].map((p) => p.textContent);
    expect(parts).toEqual(["v0.9.1", " · abc1234", " · reconnecting"]);
  });

  it("leaves out an empty commit", () => {
    render(<Rail items={items} active="dashboard" live version={["v0.9.1", ""]} />);
    expect(line("v0.9.1 · live")).toBeInTheDocument();
    expect(screen.getAllByTitle("Live updates on").length).toBeGreaterThan(0);
  });

  it("scrolls the list by what the current page lies beyond its edge, and no more", () => {
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.tagName === "NAV" ? rect(100, 200) : this.getAttribute("aria-current") ? rect(180, 230) : rect(0, 0);
    });
    const size = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
    const shown = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    render(<Rail items={items} active="dashboard" live version={["v0.9.1", "abc1234"]} />);
    expect(document.querySelector("nav.fd-nav")!.scrollTop).toBe(30);
    spy.mockRestore();
    size.mockRestore();
    shown.mockRestore();
  });

  it("leaves the scroll-padding margin at the edge it scrolls toward, and clamps at the ends of the list", () => {
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const run = (current: [number, number], scrollHeight: number, from: number) => {
      const spies: { mockRestore: () => void }[] = [
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          return this.tagName === "NAV" ? rect(100, 200) : this.getAttribute("aria-current") ? rect(...current) : rect(0, 0);
        }),
        vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scrollHeight),
        vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100),
        vi.spyOn(window, "getComputedStyle").mockReturnValue({ scrollPaddingTop: "20px" } as CSSStyleDeclaration),
      ];
      let top = from;
      spies.push(vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => top));
      spies.push(vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((v) => { top = v; }));
      const view = render(<Rail items={items} active="dashboard" live version={["v0.9.1", "abc1234"]} />);
      view.unmount();
      spies.forEach((x) => x.mockRestore());
      return top;
    };
    expect(run([140, 170], 400, 50), "inside the margins: stays").toBe(50);
    expect(run([180, 230], 400, 50), "below: 20 px of room under it").toBe(100);
    expect(run([60, 100], 400, 80), "above: 20 px of room over it").toBe(20);
    expect(run([60, 100], 400, 10), "above, at the start of the list: flush").toBe(0);
    expect(run([300, 340], 130, 0), "below, at the end of the list: flush").toBe(30);
  });

  it("in a window where the list scrolls with the rail, scrolls the rail and keeps the current page under the brand", () => {
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const run = (current: [number, number], from: number) => {
      const tops = new Map<Element, number>();
      const spies: { mockRestore: () => void }[] = [
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          if (this.tagName === "ASIDE") return rect(0, 440);
          if (this.classList.contains("fd-brand")) return rect(0, 60);
          return this.getAttribute("aria-current") ? rect(...current) : rect(0, 0);
        }),
        // the list is as tall as its pages (it does not scroll); the rail holds more than its 440 px
        vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "ASIDE" ? 600 : 100; }),
        vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "ASIDE" ? 440 : 100; }),
        vi.spyOn(window, "getComputedStyle").mockReturnValue({ scrollPaddingTop: "28px" } as CSSStyleDeclaration),
        vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return tops.get(this) ?? (this.tagName === "ASIDE" ? from : 0); }),
        vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, v: number) { tops.set(this, v); }),
      ];
      const view = render(<Rail items={items} active="dashboard" live version={["v0.9.1", "abc1234"]} />);
      const rail = view.container.querySelector("aside")!;
      const nav = view.container.querySelector("nav.fd-nav")!;
      const result = { rail: tops.get(rail), nav: tops.get(nav) };
      view.unmount();
      spies.forEach((x) => x.mockRestore());
      return result;
    };
    expect(run([470, 502], 0), "below the window: the rail moves it 28 px over the foot").toEqual({ rail: 90, nav: undefined });
    expect(run([50, 82], 100), "under the brand: the rail moves it 28 px below the brand").toEqual({ rail: 62, nav: undefined });
    expect(run([100, 132], 20), "in view: stays").toEqual({ rail: 20, nav: undefined });
  });

  it("says it is reconnecting when live updates are off", () => {
    render(<Rail items={items} active="dashboard" live={false} version={["v0.9.1", "abc1234"]} />);
    expect(line("v0.9.1 · abc1234 · reconnecting")).toBeInTheDocument();
    expect(screen.getByTitle("Reconnecting")).toBeInTheDocument();
    expect(screen.queryByTitle("Live updates on")).not.toBeInTheDocument();
  });

  it("leaves out the version when there is none", () => {
    render(<Rail items={items} active="dashboard" live version={null} />);
    expect(screen.getByText("live")).toBeInTheDocument();
  });

  it("has two navigations named Main: the rail's list and the phone's bottom bar", () => {
    render(<Rail items={items} active="dashboard" live />);
    expect(screen.getAllByRole("navigation", { name: "Main" })).toHaveLength(2);
  });

  it.each([0, 1])("navigation %i links each page to its #/.. address", (index) => {
    render(<Rail items={items} active="dashboard" live />);
    const nav = screen.getAllByRole("navigation", { name: "Main" })[index];
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["#/", "#/approvals", "#/jobs", "#/logs"]);
    expect(within(nav).getByRole("link", { name: /jobs/ })).toHaveAttribute("href", "#/jobs");
  });

  it.each([0, 1])("navigation %i marks only the active page with aria-current=page", (index) => {
    render(<Rail items={items} active="jobs" live />);
    const nav = screen.getAllByRole("navigation", { name: "Main" })[index];
    const current = within(nav).getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAccessibleName(/jobs/);
  });

  it("marks no page when active matches none", () => {
    render(<Rail items={items} active="nowhere" live />);
    expect(document.querySelector("[aria-current]")).toBeNull();
  });

  it.each([0, 1])("navigation %i shows a count badge only when the count is above zero", (index) => {
    render(<Rail items={items} active="dashboard" live />);
    const nav = screen.getAllByRole("navigation", { name: "Main" })[index];
    expect(within(nav).getByRole("link", { name: /approvals/ })).toHaveTextContent("3");
    expect(within(nav).getByRole("link", { name: /jobs/ })).not.toHaveTextContent("0");
    expect(within(nav).getByRole("link", { name: /dashboard/ })).toHaveTextContent(/^dashboard$/);
  });

  it("draws an icon (hidden from assistive tech) before the word only for items that have one", () => {
    render(<Rail items={items} active="dashboard" live />);
    const nav = screen.getAllByRole("navigation", { name: "Main" })[0];
    expect(within(nav).getByRole("link", { name: /dashboard/ }).querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(within(nav).getByRole("link", { name: /logs/ }).querySelector("svg")).toBeNull();
  });

  it("shows meters and foot children only when given", () => {
    const { rerender } = render(<Rail items={items} active="dashboard" live />);
    expect(screen.queryByText("cpu gauge")).not.toBeInTheDocument();
    expect(screen.queryByText("automation box")).not.toBeInTheDocument();
    rerender(
      <Rail items={items} active="dashboard" live meters={<span>cpu gauge</span>}>
        <span>automation box</span>
      </Rail>,
    );
    expect(screen.getByText("cpu gauge")).toBeInTheDocument();
    expect(screen.getByText("automation box")).toBeInTheDocument();
  });

  it("updates the current page when active changes", () => {
    const { rerender } = render(<Rail items={items} active="dashboard" live />);
    rerender(<Rail items={items} active="approvals" live />);
    const nav = screen.getAllByRole("navigation", { name: "Main" })[0];
    expect(within(nav).getByRole("link", { name: /approvals/ })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /dashboard/ })).not.toHaveAttribute("aria-current");
  });
});

describe("BottomBar", () => {
  it("leaves the strip where it is while the current page is in view, and brings one out of view in at the nearer side", () => {
    // the strip: 300px wide, four items of 100px from 0; jsdom lays nothing out, so the boxes are given here
    const scrolled = new WeakMap<Element, number>();
    const props = {
      offsetLeft: { get(this: HTMLElement) { return this.parentElement ? [...this.parentElement.children].indexOf(this) * 100 : 0; } },
      offsetWidth: { get: () => 100 },
      clientWidth: { get(this: HTMLElement) { return this.tagName === "NAV" ? 300 : 100; } },
      scrollLeft: { get(this: Element) { return scrolled.get(this) ?? 0; }, set(this: Element, v: number) { scrolled.set(this, v); } },
    };
    const saved = Object.fromEntries(Object.keys(props).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]));
    for (const [k, d] of Object.entries(props)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, ...d });
    try {
      const { rerender } = render(<BottomBar items={items} active="dashboard" />);
      const nav = screen.getByRole("navigation", { name: "Main" });
      expect(nav.scrollLeft).toBe(0);
      // the fourth page is out of view (300-400): the strip rests on the second item's edge, so it is whole at the right
      rerender(<BottomBar items={items} active={items[3].key} />);
      expect(nav.scrollLeft).toBe(100);
      // the third page is in view (200-300 of 100-400): the strip stays
      rerender(<BottomBar items={items} active={items[2].key} />);
      expect(nav.scrollLeft).toBe(100);
      // the first page is out of view at the left: it is brought in at the left
      rerender(<BottomBar items={items} active={items[0].key} />);
      expect(nav.scrollLeft).toBe(0);
    } finally {
      for (const [k, d] of Object.entries(saved)) {
        if (d) Object.defineProperty(HTMLElement.prototype, k, d);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
      }
    }
  });

  it("is a navigation named Main with a link per page", () => {
    render(<BottomBar items={items} active="approvals" />);
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link")).toHaveLength(4);
    expect(within(nav).getByRole("link", { name: /approvals/ })).toHaveAttribute("href", "#/approvals");
    expect(within(nav).getByRole("link", { name: /approvals/ })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /approvals/ })).toHaveTextContent("3");
    expect(within(nav).getByRole("link", { name: /dashboard/ })).not.toHaveAttribute("aria-current");
  });
});
