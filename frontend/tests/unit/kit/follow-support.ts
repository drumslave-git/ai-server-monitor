// The layout happy-dom does not do, for the tests of a thread that follows its end. What scrolls (the pane's body, a box
// inside it, the page) has `height` px of content in a view `view` px tall and stands scrolled `top` px down; a scroll stops
// at the end, as the browser's does, and nothing else is scrolled. happy-dom's ResizeObserver never reports: this one
// reports when the test says what changed size, and only to the observers of what did.
import { act } from "@testing-library/react";
import { vi } from "vitest";

export function followLayout() {
  const observers = new Set<Watcher>();
  class Watcher {
    readonly targets = new Set<Element>();
    constructor(readonly report: ResizeObserverCallback) {}
    observe(target: Element) {
      this.targets.add(target);
      observers.add(this);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
      observers.delete(this);
    }
  }
  vi.stubGlobal("ResizeObserver", Watcher);

  const state = { height: 0, view: 0, top: 0 };
  // a window wider than a phone (desktop()): the pane's body scrolls, a box of its own height
  let wide = false;
  const clamp = (top: number) => Math.max(0, Math.min(top, state.height - state.view));
  const scrolls = (el: Element) =>
    el === document.scrollingElement || el === document.documentElement || el.matches(".fd-pane-scroll, .fd-scroll");
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => state.height);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => state.view);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return scrolls(this) ? state.top : 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation((top: number) => {
    state.top = clamp(top);
  });
  /** The browser reports a change of size to the observers of what `changed` (and to no other). */
  const report = (changed: (target: Element) => boolean) => {
    for (const o of [...observers]) {
      const entries = [...o.targets].filter(changed).map((target) => ({ target }) as ResizeObserverEntry);
      if (entries.length) o.report(entries, o as unknown as ResizeObserver);
    }
  };

  return {
    /** How far down it stands scrolled. */
    get top() {
      return state.top;
    },
    /** What it holds is this tall, its size not reported yet. */
    set height(height: number) {
      state.height = height;
    },
    /** It holds `height` px in a view `view` px tall, scrolled to its top. */
    set(height: number, view: number) {
      Object.assign(state, { height, view, top: 0 });
    },
    /** A window wider than a phone: the pane's body scrolls, not the page (and a box that scrolls inside it, a Scroll). */
    desktop() {
      wide = true;
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
        const style = real(el, pseudo);
        if (!el.matches(".fd-pane-scroll, .fd-scroll")) return style;
        return new Proxy(style, {
          get: (target, key) => {
            if (key === "overflowY") return "auto";
            const value = Reflect.get(target, key, target) as unknown;
            return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        });
      });
    },
    /** What the thread holds grows (or shrinks) to `height`: its parts change size. On a desktop the body stays the box it
     *  was (what it holds scrolls in it); on a phone the body and the page grow with them. */
    grow(height: number) {
      act(() => {
        state.height = height;
        const scroll = body();
        report((t) => (t !== scroll && scroll.contains(t)) || (!wide && (t === scroll || t === document.documentElement)));
      });
    },
    /** The composer under the thread gets `px` taller: on a desktop the body's view gets shorter, on a phone the page
     *  longer (the composer stands in the pane, under the body). */
    foot(px: number) {
      act(() => {
        const scroll = body();
        if (wide) state.view -= px;
        else state.height += px;
        state.top = clamp(state.top);
        report((t) => t === (wide ? scroll : document.documentElement));
      });
    },
    /** The owner turns the wheel (or the touchpad) over the thread and it scrolls to `top`. As in the browser, whose wheel
     *  listeners are passive here, it has scrolled before the page is told of the wheel; the scroll event comes after, from
     *  what scrolls: the pane's body, or on a phone the document. */
    scroll(top: number, from: EventTarget = body()) {
      const was = state.top;
      act(() => {
        state.top = clamp(top);
        body().dispatchEvent(new WheelEvent("wheel", { deltaY: top - was, bubbles: true }));
      });
      told(was, from);
    },
    /** The owner's finger drags the thread down (or up) by what it scrolls up (or down), and it scrolls to `top`: as with the
     *  wheel, it has scrolled before the page is told of the finger's move. */
    touch(top: number, from: EventTarget = body()) {
      const was = state.top;
      const at = (clientY: number) => ({ touches: [{ clientY } as Touch], bubbles: true });
      act(() => {
        body().dispatchEvent(new TouchEvent("touchstart", at(300)));
      });
      act(() => {
        state.top = clamp(top);
        body().dispatchEvent(new TouchEvent("touchmove", at(300 + was - top)));
      });
      told(was, from);
    },
    /** The owner presses `key` (with the focus on `on`: nothing focused, the page's body) and it scrolls to `top`. */
    key(top: number, key: string, on: Element = document.body, from: EventTarget = body()) {
      act(() => {
        on.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey: key === " ", bubbles: true }));
      });
      moved(top, from);
    },
    /** The owner holds the scrollbar (a pointer down on what scrolls), drags it to `top` and lets it go. */
    drag(top: number, from: EventTarget = body()) {
      const bar = from === document ? document.documentElement : (from as Element);
      act(() => {
        bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      });
      moved(top, from);
      act(() => {
        bar.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      });
    },
    /** The owner clicks on `on` (a pointer down and up), nothing scrolls. */
    click(on: Element) {
      act(() => {
        on.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        on.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      });
    },
    /** The owner turns the wheel over `on` by `deltaY`, and what scrolls is not the thread (a box inside it). */
    wheel(on: Element, deltaY: number) {
      act(() => {
        on.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
      });
    },
    /** The browser moves it to `top` on its own, no owner's hand in it (to an end that was shorter for a moment). */
    moved,
  };

  /** The thread's body (on a page with other panes too), or the one pane's. */
  function body() {
    return document.querySelector(".fd-pane-thread > .fd-pane-scroll") ?? document.querySelector(".fd-pane-scroll")!;
  }
  /** It stands at `top`, and what scrolls tells of the scroll (a scroll that moves nothing is told of to no one). */
  function moved(top: number, from: EventTarget = body()) {
    const was = state.top;
    act(() => {
      state.top = clamp(top);
    });
    told(was, from);
  }
  /** What scrolls tells of a scroll from `was` to where it stands now, if it moved. */
  function told(was: number, from: EventTarget) {
    act(() => {
      if (state.top !== was) from.dispatchEvent(new Event("scroll", { bubbles: from === document }));
    });
  }
}
