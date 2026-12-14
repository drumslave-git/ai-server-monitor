// A thread (a Pane with `thread`) follows its end: it opens there and stays there while what it holds grows, also when
// nothing renders again (a fold that opens, the layout that settles). It lets go when the owner scrolls up and follows
// again once they are back at the end. While an answer streams in and the owner has scrolled up, a button takes them to
// the end. Another conversation (resetOn) carries none of this over. On a phone the page scrolls, not the pane.
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, Pane, Scroll, Sheet } from "../../../src/kit";
import { followLayout } from "./follow-support";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");

let page: ReturnType<typeof followLayout>;
beforeEach(() => {
  page = followLayout();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const jump = () => screen.queryByRole("button", { name: "jump to latest" });

describe("a thread follows its end", () => {
  it("opens at its end, however long what it holds", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: false }}><p>thread</p></Pane>);
    expect(page.top).toBe(600);
  });

  it("stays at the end while the answer grows past the pane, with nothing rendered again", () => {
    page.set(300, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    expect(page.top).toBe(0);
    page.grow(1000);
    expect(page.top).toBe(600);
    page.grow(1600);
    expect(page.top).toBe(1200);
  });

  it("follows a part that comes in later: the first turn, in the place of the note of an empty conversation", async () => {
    page.set(300, 400);
    page.desktop();
    const { rerender } = render(<Pane thread={{ live: true }}><p>nothing yet</p></Pane>);
    await act(async () => {
      rerender(<Pane thread={{ live: true }}><div>first turn</div></Pane>);
    });
    page.grow(1000);
    expect(page.top).toBe(600);
  });

  it("leaves nothing behind when it goes: each listener it put on the page taken off, its observers disconnected", () => {
    page.set(1000, 400);
    page.desktop();
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    const sizes = vi.spyOn(ResizeObserver.prototype, "disconnect");
    const parts = vi.spyOn(MutationObserver.prototype, "disconnect");
    const { unmount } = render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    const types = ["scroll", "wheel", "touchstart", "touchmove", "keydown", "pointerdown", "pointerup", "pointercancel"];
    const put = added.mock.calls.filter(([type]) => types.includes(type));
    expect(put.map(([type]) => type).sort()).toEqual([...types].sort());
    expect(sizes).not.toHaveBeenCalled();
    unmount();
    for (const [type, listener] of put) expect(removed.mock.calls.some(([t, l]) => t === type && l === listener), `${type} taken off`).toBe(true);
    expect(sizes).toHaveBeenCalled();
    expect(parts).toHaveBeenCalled();
  });

  it("stays at the end when the composer under it gets taller: the view of it gets shorter", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: false }}><p>thread</p></Pane>);
    page.foot(60);
    expect(page.top).toBe(660);
  });

  it("on a phone, stays at the end when the composer under it gets taller: the page gets longer", () => {
    page.set(1000, 400);
    render(<Pane thread={{ live: false }}><p>thread</p></Pane>);
    page.foot(60);
    expect(page.top).toBe(660);
  });

  it("follows again when the owner's scroll stops a fraction of a pixel short of the end", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.scroll(300);
    page.scroll(599.5);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("lets go when the owner scrolls up, and follows again once they scroll back to the end", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.scroll(300);
    page.grow(1400);
    expect(page.top).toBe(300);
    page.scroll(1000);
    page.grow(1800);
    expect(page.top).toBe(1400);
  });

  it("takes an answer that grew before a scroll event for no scroll up", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    // the answer is longer, its size not reported yet; a scroll event comes with the place unchanged
    page.height = 1400;
    page.moved(600);
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("follows on when the thread gets shorter and the browser pulls the scroll back to the new end", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    // the stored answer replaces the streamed one, a little shorter
    page.height = 800;
    page.moved(400);
    page.grow(1200);
    expect(page.top).toBe(800);
  });

  it("on a phone, where the page scrolls, follows the page's end", () => {
    page.set(2000, 800);
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    expect(page.top).toBe(1200);
    page.scroll(500, document);
    page.grow(2400);
    expect(page.top).toBe(500);
    page.scroll(1600, document);
    page.grow(3000);
    expect(page.top).toBe(2200);
  });

  it("follows again when the next answer starts, the owner scrolled up (a question sent, a run that resumes); not when one ends", () => {
    page.set(1000, 400);
    page.desktop();
    const { rerender } = render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.scroll(300);
    // the answer ends: it stays where the owner put it
    rerender(<Pane thread={{ live: false }}><p>thread</p></Pane>);
    page.grow(1200);
    expect(page.top).toBe(300);
    // the next one starts (the question just sent is in it): to the end, and it follows the answer
    rerender(
      <Pane thread={{ live: true }}>
        <p>thread</p>
        <p>question</p>
      </Pane>,
    );
    expect(page.top).toBe(800);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1600);
    expect(page.top).toBe(1200);
  });

  it("another conversation (resetOn) carries nothing over: it opens at its end and follows", () => {
    page.set(1000, 400);
    page.desktop();
    const { rerender } = render(
      <Pane thread={{ live: true }} resetOn="a">
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    expect(jump()).toBeInTheDocument();
    rerender(
      <Pane thread={{ live: true }} resetOn="b">
        <p>thread</p>
      </Pane>,
    );
    expect(page.top).toBe(600);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("a pane that is no thread does not follow its end, and another record still scrolls it to its top", () => {
    page.set(1000, 400);
    page.desktop();
    const { rerender } = render(<Pane resetOn={1}>record</Pane>);
    expect(page.top).toBe(0);
    page.grow(1400);
    expect(page.top).toBe(0);
    page.scroll(500);
    rerender(<Pane resetOn={2}>record</Pane>);
    expect(page.top).toBe(0);
  });

  it("is marked a thread, and comes to rest where it is scrolled to: no scroll snap pulls it to a line start", () => {
    render(<Pane thread={{ live: false }}><p>thread</p></Pane>);
    expect(document.querySelector(".fd-pane")).toHaveClass("fd-pane-thread");
    expect(kit).not.toMatch(/\.fd-pane-thread[^{]*\{[^}]*scroll-snap/);
  });
});

describe("what lets it go is the owner's hand, never the browser", () => {
  it("follows on when the browser moves it up to an end that was shorter for a moment, and it grew back before the scroll was told", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    // a part rendered twice: shorter for a moment (the browser moved the view up to that end), then longer again
    page.height = 1100;
    page.moved(500);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1100);
    expect(page.top).toBe(700);
  });

  it("lets go when a finger drags the thread down, and follows again once a finger takes it back to the end", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.touch(300);
    expect(jump()).toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(300);
    page.touch(1000);
    page.grow(1800);
    expect(page.top).toBe(1400);
  });

  it("lets go when one turn of the wheel takes it to its very top: the page is told of the wheel after it scrolled", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.scroll(0);
    expect(jump()).toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(0);
  });

  it("on a phone, lets go when a turn of the wheel or a finger takes the page to its very top", () => {
    page.set(700, 400);
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.scroll(0, document);
    expect(jump()).toBeInTheDocument();
    page.grow(1000);
    expect(page.top).toBe(0);
    page.scroll(600, document);
    page.touch(0, document);
    page.grow(1200);
    expect(page.top).toBe(0);
  });

  it("lets go on a key that scrolls up from the focus in the thread; not one typed into a field, nor Shift+Space on a button", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }}>
        <button type="button">fold</button>
        <input aria-label="find" />
        <a href="#sources">sources</a>
      </Pane>,
    );
    // typed into the field, and Space that presses the button: nothing scrolls
    page.key(page.top, "ArrowUp", screen.getByRole("textbox", { name: "find" }));
    page.key(page.top, " ", screen.getByRole("button", { name: "fold" }));
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
    page.key(800, " ", screen.getByRole("link", { name: "sources" }));
    expect(jump()).toBeInTheDocument();
    page.grow(1800);
    expect(page.top).toBe(800);
    page.key(1400, "End");
    page.grow(2000);
    expect(page.top).toBe(1600);
    page.key(1200, "ArrowUp", screen.getByRole("button", { name: "fold" }));
    page.grow(2400);
    expect(page.top).toBe(1200);
  });

  it("with nothing focused, a key scrolls what was last clicked in: it lets go after a click in the thread, not one outside", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <>
        <nav>side list</nav>
        <Pane thread={{ live: true }}>
          <p>answer</p>
        </Pane>
      </>,
    );
    page.key(page.top, "PageUp");
    page.click(screen.getByText("side list"));
    page.key(page.top, "PageUp");
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
    page.click(screen.getByText("answer"));
    page.key(700, "Home");
    expect(jump()).toBeInTheDocument();
    page.grow(1800);
    expect(page.top).toBe(700);
  });

  it("on a phone, a key with nothing focused scrolls the page, and it lets go", () => {
    page.set(1000, 400);
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.key(300, "PageUp", document.body, document);
    expect(jump()).toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(300);
  });

  it("on a phone, a key counts from the thread's pane or with nothing focused: not from a menu or a tab elsewhere on the page", () => {
    page.set(1000, 400);
    render(
      <>
        <div role="menu">
          <button type="button" role="menuitem">copy</button>
        </div>
        <div role="tablist">
          <button type="button" role="tab">all</button>
        </div>
        <Pane thread={{ live: true }} foot={<button type="button">attach</button>}>
          <p>thread</p>
        </Pane>
      </>,
    );
    // the page scrolls with every element in it: the menu's arrow and the tab's Home move in their own lists
    page.key(page.top, "ArrowUp", screen.getByRole("menuitem", { name: "copy" }), document);
    page.key(page.top, "Home", screen.getByRole("tab", { name: "all" }), document);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
    // from a button in its foot the page scrolls up, and it lets go
    page.key(800, "ArrowUp", screen.getByRole("button", { name: "attach" }), document);
    expect(jump()).toBeInTheDocument();
    page.grow(1800);
    expect(page.top).toBe(800);
  });

  it("on a phone, a key from a sheet opened from the foot does not let go: it moves in the sheet, the page under it stays", () => {
    page.set(1000, 400);
    render(
      <Pane
        thread={{ live: true }}
        foot={
          <Sheet title="Numbers" onClose={() => {}}>
            <button type="button">sort</button>
          </Sheet>
        }
      >
        <p>thread</p>
      </Pane>,
    );
    page.key(page.top, "ArrowUp", screen.getByRole("button", { name: "sort" }), document);
    page.key(page.top, "Home", screen.getByRole("button", { name: "close" }), document);
    page.key(page.top, "PageUp", screen.getByRole("dialog", { name: "Numbers" }), document);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("does not let go on a key from a dialog opened in the thread: the thread under it stays", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }}>
        <p>answer</p>
        <Dialog title="Preview" onClose={() => {}}>
          <button type="button">done</button>
        </Dialog>
      </Pane>,
    );
    page.key(page.top, "PageUp", screen.getByRole("button", { name: "done" }));
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("lets go when the owner holds the scrollbar and drags it up; after it is let go the browser's moves do not", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.drag(300);
    expect(jump()).toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(300);
    page.drag(1000);
    page.height = 1500;
    page.moved(900);
    page.grow(1500);
    expect(page.top).toBe(1100);
  });

  it("does not let go on the wheel turned down, nor turned up over a box inside that scrolls up first", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }}>
        <p>answer</p>
        <Scroll max="10rem">tool output</Scroll>
      </Pane>,
    );
    page.wheel(screen.getByText("answer"), 100);
    page.wheel(screen.getByText("tool output"), -100);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("does not let go on the wheel turned up over what stands beside the thread (the list of conversations)", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <>
        <nav>side list</nav>
        <Pane thread={{ live: true }}>
          <p>answer</p>
        </Pane>
      </>,
    );
    page.wheel(screen.getByText("side list"), -100);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1400);
    expect(page.top).toBe(1000);
  });

  it("does not take the browser's move up for the owner's while a pointer is held beside the thread", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <>
        <nav>side list</nav>
        <Pane thread={{ live: true }}>
          <p>answer</p>
        </Pane>
      </>,
    );
    fireEvent.pointerDown(screen.getByText("side list"));
    page.height = 1100;
    page.moved(500);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1100);
    expect(page.top).toBe(700);
  });

  it("does not let go on the wheel turned up while all it holds is in view", () => {
    page.set(300, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }}>
        <p>answer</p>
      </Pane>,
    );
    page.wheel(screen.getByText("answer"), -100);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1000);
    expect(page.top).toBe(600);
  });
});

describe("the jump button", () => {
  it("shows only while an answer streams in and the owner has scrolled up", () => {
    page.set(1000, 400);
    page.desktop();
    const { rerender } = render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    expect(jump()).not.toBeInTheDocument();
    page.scroll(300);
    expect(jump()).toBeInTheDocument();
    rerender(<Pane thread={{ live: false }}><p>thread</p></Pane>);
    expect(jump()).not.toBeInTheDocument();
    // the next answer streams in: it follows it from the end, so no jump is offered till the owner scrolls up again
    rerender(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    expect(jump()).not.toBeInTheDocument();
    page.scroll(300);
    expect(jump()).toBeInTheDocument();
    page.scroll(600);
    expect(jump()).not.toBeInTheDocument();
  });

  it("takes the owner to the end, and the thread follows again", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    page.scroll(300);
    page.grow(1400);
    expect(page.top).toBe(300);
    act(() => {
      fireEvent.click(jump()!);
    });
    expect(page.top).toBe(1000);
    expect(jump()).not.toBeInTheDocument();
    page.grow(1800);
    expect(page.top).toBe(1400);
  });

  it("takes the focus to the first field of the foot (the composer): the button it was on is gone", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }} foot={<><textarea aria-label="Message" /><button type="button">send</button></>}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    await user.click(jump()!);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    // from the keyboard too
    page.scroll(300);
    act(() => jump()!.focus());
    await user.keyboard("{Enter}");
    expect(page.top).toBe(600);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  });

  it("takes the focus to the composer's text box wherever it stands in the foot: not to a file input or a select before it", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane
        thread={{ live: true }}
        foot={
          <>
            <input type="file" tabIndex={-1} />
            <select aria-label="Thinking">
              <option>model default</option>
            </select>
            <textarea aria-label="Message" />
          </>
        }
      >
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    await user.click(jump()!);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  });

  it("with no text box in the foot, takes the focus to its first field that takes typing: not a file or a hidden input", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane
        thread={{ live: true }}
        foot={
          <>
            <input type="file" tabIndex={-1} />
            <input type="hidden" name="session" value="7" />
            <input aria-label="Ask" />
          </>
        }
      >
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    await user.click(jump()!);
    expect(screen.getByRole("textbox", { name: "Ask" })).toHaveFocus();
  });

  /** A finger taps the jump: its pointer goes down on it, then the click comes, with the finger's pointerType (`modern`)
   *  or, from an older Safari, with none. */
  const tap = (modern: boolean) =>
    act(() => {
      jump()!.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
      jump()!.dispatchEvent(modern ? new PointerEvent("click", { pointerType: "touch", bubbles: true }) : new MouseEvent("click", { bubbles: true }));
    });

  it("leaves the focus where it was after a finger's tap: a field focused would open the phone's keyboard over the end", () => {
    page.set(1000, 400);
    render(
      <Pane thread={{ live: true }} foot={<textarea aria-label="Message" />}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300, document);
    tap(true);
    expect(page.top).toBe(600);
    expect(screen.getByRole("textbox", { name: "Message" })).not.toHaveFocus();
  });

  it("knows a finger's tap from an older Safari, whose click tells no pointerType, by the pointer that went down on it", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    render(
      <Pane thread={{ live: true }} foot={<textarea aria-label="Message" />}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300, document);
    tap(false);
    expect(page.top).toBe(600);
    expect(screen.getByRole("textbox", { name: "Message" })).not.toHaveFocus();
    // the tap is forgotten once its click came: the keys that press the jump later take the focus to the composer
    page.scroll(300, document);
    act(() => jump()!.focus());
    await user.keyboard("{Enter}");
    expect(page.top).toBe(600);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  });

  it("takes the focus to the composer when Enter or Space presses the jump: no pointer went down on it", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    render(
      <Pane thread={{ live: true }} foot={<textarea aria-label="Message" />}>
        <p>thread</p>
      </Pane>,
    );
    const message = screen.getByRole("textbox", { name: "Message" });
    page.scroll(300, document);
    act(() => jump()!.focus());
    await user.keyboard("{Enter}");
    expect(page.top).toBe(600);
    expect(message).toHaveFocus();
    act(() => message.blur());
    page.scroll(300, document);
    act(() => jump()!.focus());
    await user.keyboard(" ");
    expect(page.top).toBe(600);
    expect(message).toHaveFocus();
  });

  it("forgets a finger that went down on the jump and moved off into a scroll: a key that presses it later takes the focus", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    render(
      <Pane thread={{ live: true }} foot={<textarea aria-label="Message" />}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300, document);
    act(() => {
      jump()!.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
      jump()!.dispatchEvent(new PointerEvent("pointercancel", { pointerType: "touch", bubbles: true }));
    });
    act(() => jump()!.focus());
    await user.keyboard("{Enter}");
    expect(page.top).toBe(600);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  });

  it("forgets a finger that went down on the jump and was lifted off it with no click: a key that presses it later takes the focus", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    render(
      <Pane thread={{ live: true }} foot={<textarea aria-label="Message" />}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300, document);
    // the finger slides off the button and is lifted elsewhere: no click comes, nor a cancel
    act(() => {
      jump()!.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
      document.body.dispatchEvent(new PointerEvent("pointerup", { pointerType: "touch", bubbles: true }));
    });
    act(() => jump()!.focus());
    await user.keyboard("{Enter}");
    expect(page.top).toBe(600);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
  });

  it("with no text box in the foot, passes over a box to tick and the buttons made of inputs to the first field that takes typing", async () => {
    const user = userEvent.setup();
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane
        thread={{ live: true }}
        foot={
          <>
            <input type="checkbox" aria-label="Think" />
            <input type="radio" aria-label="Short" />
            <input type="button" value="clear" />
            <input type="submit" value="send" />
            <input type="reset" value="reset" />
            <input type="image" alt="go" />
            <input aria-label="Ask" />
          </>
        }
      >
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    await user.click(jump()!);
    expect(screen.getByRole("textbox", { name: "Ask" })).toHaveFocus();
  });

  it("in a thread with no foot stands in a row alone at the pane's foot, only while it shows: no empty bar under the thread", () => {
    page.set(1000, 400);
    page.desktop();
    render(<Pane thread={{ live: true }}><p>thread</p></Pane>);
    expect(document.querySelector(".fd-pane-foot")).toBeNull();
    expect(document.querySelector(".fd-pane-jump-at")).toBeNull();
    page.scroll(300);
    expect(jump()).toBeInTheDocument();
    expect(document.querySelector(".fd-pane-foot")).toBeNull();
    // the row is drawn as a foot, after the thread's body: the thread's view ends above it
    const row = jump()!.closest(".fd-pane-jump-at")!;
    expect(row).not.toBeNull();
    expect(row.previousElementSibling).toHaveClass("fd-pane-scroll");
    expect(kit).toMatch(/\.fd-pane-jump-at \{ flex: none; padding: var\(--space-3\) var\(--space-5\); border-top: 1px solid var\(--line\); background: var\(--panel\); \}/);
    // on a phone it sticks to the screen's foot as a foot does
    expect(kit).toMatch(/\.fd-pane-foot, \.fd-pane-jump-at, \.fd-row-sticky \{ position: sticky;/);
  });

  it("shows its word beside its icon, a whole control: an icon alone over the thread is easy to miss on a wide screen", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }} foot={<textarea aria-label="Message" />}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    expect(jump()).toHaveTextContent("jump to latest");
    expect(jump()!.querySelector("svg.fd-icon")).not.toBeNull();
    expect(jump()).not.toHaveClass("fd-btn-icon");
    expect(jump()).not.toHaveClass("fd-btn-small");
  });

  it("stands in a row of its own at the top of the foot, over the composer: it covers no line of the thread, on a phone too", () => {
    page.set(1000, 400);
    page.desktop();
    render(
      <Pane thread={{ live: true }} foot={<span>composer</span>}>
        <p>thread</p>
      </Pane>,
    );
    page.scroll(300);
    const row = jump()!.closest(".fd-pane-jump")!;
    expect(row.parentElement).toHaveClass("fd-pane-foot");
    expect(row.nextElementSibling).toHaveTextContent("composer");
    // in the foot's flow, not laid over the thread: the foot grows by its row while it shows, and the thread's view ends above it
    expect(kit).toMatch(/\.fd-pane-jump \{ display: flex; justify-content: flex-end; \}/);
    expect(kit).not.toMatch(/\.fd-pane-jump \{[^}]*position: absolute/);
    expect(kit).toMatch(/\.fd-pane-foot > \.fd-pane-jump \{ margin-bottom: var\(--space-3\); \}/);
  });
});
