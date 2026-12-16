// The card a link points at (Card focus) carries fd-card-focus. What the page scrolls into view comes to rest below the
// compact page head by the scroller's scroll padding (kit.css), and the card is scrolled to only when its head is not in view
// below that padding. (happy-dom applies no
// layout or media query, so the resting place itself is measured in a browser, not here.)
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Card, Cards } from "../../../src/kit";

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe("Card focus", () => {
  it("marks the card a link points at for the scroll margin, and no other card", () => {
    render(
      <Cards>
        <Card title="server-a">
          <p>form a</p>
        </Card>
        <Card title="server-b" focus>
          <p>form b</p>
        </Card>
        <Card title="server-c" reveal>
          <p>form c</p>
        </Card>
      </Cards>,
    );
    const card = (name: string) => screen.getByRole("button", { name }).closest("section")!;
    expect(card("server-b")).toHaveClass("fd-card", "fd-card-focus");
    expect(card("server-a")).not.toHaveClass("fd-card-focus");
    expect(card("server-c")).not.toHaveClass("fd-card-focus");
  });

  it("opens a shut card that becomes the focused one later (a link followed on the page) and brings it into view", () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
    const view = (focus: boolean) => (
      <Cards>
        <Card title="server-a">
          <p>form a</p>
        </Card>
        <Card title="server-b" focus={focus}>
          <p>form b</p>
        </Card>
      </Cards>
    );
    const { rerender } = render(view(false));
    const toggle = screen.getByRole("button", { name: "server-b" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(scrolled).toHaveLength(0);
    rerender(view(true));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(scrolled).toEqual([toggle.closest("section")]);
  });


  describe("a card the link points at is scrolled to only when its head is not wholly in view", () => {
    // happy-dom lays nothing out, so the boxes are set by hand: the head of the card (its first part) at `head`, the list
    // that scrolls it (overflow auto) at `room`; the window is happy-dom's (innerHeight).
    const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const List = ({ focus }: { focus: boolean }) => (
      <div data-testid="room" style={{ overflowY: "auto" }}>
        <Cards>
          <Card title="server-a">
            <p>form a</p>
          </Card>
          <Card title="server-b" focus={focus}>
            <p>form b</p>
          </Card>
        </Cards>
      </div>
    );
    const original = Element.prototype.getBoundingClientRect;
    afterEach(() => {
      Element.prototype.getBoundingClientRect = original;
    });

    it.each([
      ["inside its list and the window", () => [100, 148], () => [0, 800], "0px", false],
      ["under the room its list's scroll padding keeps for a sticky head", () => [40, 88], () => [0, 800], "56px", true],
      ["cut by the bottom of its list", () => [780, 828], () => [0, 800], "0px", true],
      ["above the top of its list", () => [-20, 28], () => [0, 800], "0px", true],
      ["below the window", () => [window.innerHeight - 10, window.innerHeight + 38], () => [0, window.innerHeight + 1000], "0px", true],
      ["not laid out (no height)", () => [0, 0], () => [0, 800], "0px", true],
    ] as const)("a head %s: scrolled %s", (_, head, room, margin, scrolls) => {
      const scrolled: Element[] = [];
      Element.prototype.scrollIntoView = function () {
        scrolled.push(this);
      };
      const { rerender } = render(<List focus={false} />);
      const list = screen.getByTestId("room");
      const card = screen.getByRole("button", { name: "server-b" }).closest("section")!;
      list.style.scrollPaddingTop = margin;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        if (this === list) return rect(...(room() as [number, number]));
        if (this === card.firstElementChild) return rect(...(head() as [number, number]));
        return original.call(this);
      };
      rerender(<List focus />);
      expect(scrolled.length > 0, `scrolled: ${scrolled.length}`).toBe(scrolls);
      if (scrolls) expect(scrolled).toEqual([card]);
    });

    it.each([
      ["under the room the page's own scroll padding keeps for the sticky head", 40, true],
      ["below it", 90, false],
    ] as const)("a head %s: scrolled %s", (_, top, scrolls) => {
      const scrolled: Element[] = [];
      Element.prototype.scrollIntoView = function () {
        scrolled.push(this);
      };
      document.documentElement.style.scrollPaddingTop = "69px";
      try {
        const { rerender } = render(<List focus={false} />);
        const list = screen.getByTestId("room");
        const card = screen.getByRole("button", { name: "server-b" }).closest("section")!;
        Element.prototype.getBoundingClientRect = function (this: Element) {
          if (this === list) return rect(0, 800);
          if (this === card.firstElementChild) return rect(top, top + 48);
          return original.call(this);
        };
        rerender(<List focus />);
        expect(scrolled.length > 0).toBe(scrolls);
      } finally {
        document.documentElement.style.scrollPaddingTop = "";
      }
    });
  });
});
