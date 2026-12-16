import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { Button, IconButton, IconLink, PageHeader } from "../../../src/kit";

// The hint of an icon button (an interest invoker, popover="hint") shows only while the pointer is on the button, never
// because the button has the focus (ASM-68). happy-dom has no interest invokers: the interestfor polyfill the kit loads
// where they are missing does here what a browser does, and marks a control whose hint it showed with "interest-source".
beforeAll(async () => {
  await import("interestfor");
});

/** Longer than the polyfill's delay before it shows a hint (0.25 s where the CSS sets none). */
const pause = () => act(() => new Promise((r) => setTimeout(r, 400)));
const hinted = (el: Element) => el.classList.contains("interest-source");

describe("a hint shows on hover only", () => {
  it("the pointer on the button shows its hint; Tab onto it shows none", async () => {
    const user = userEvent.setup();
    render(
      <>
        <IconButton icon="copy" label="copy" />
        <IconButton icon="remove" label="remove" />
      </>,
    );
    const [copy, del] = screen.getAllByRole("button");
    await user.tab();
    expect(copy).toHaveFocus();
    await pause();
    expect(hinted(copy)).toBe(false);
    await user.hover(del);
    await pause();
    expect(hinted(del)).toBe(true);
  });

  it("a click leaves the focus on the button: once the pointer has gone, no hint stays or comes back", async () => {
    const user = userEvent.setup();
    render(
      <>
        <IconButton icon="send" label="send" />
        <p>elsewhere</p>
      </>,
    );
    const send = screen.getByRole("button", { name: "send" });
    await user.click(send);
    await user.hover(screen.getByText("elsewhere"));
    await pause();
    expect(send).toHaveFocus();
    expect(hinted(send)).toBe(false);
    // a script that gives it the focus again (a dialog that focuses its close button) shows none either
    act(() => send.blur());
    act(() => send.focus());
    await pause();
    expect(hinted(send)).toBe(false);
  });

  it("covers every control with a hint: an IconLink and a head button showing its icon alone", async () => {
    const user = userEvent.setup();
    render(
      <>
        <IconLink icon="download" label="download" href="#/x" />
        <PageHeader title="Page">
          <Button icon="add">new</Button>
        </PageHeader>
      </>,
    );
    const link = screen.getByRole("link", { name: "download" });
    const head = screen.getByRole("button", { name: "new" });
    for (const el of [link, head]) {
      act(() => el.focus());
      await pause();
      expect(hinted(el)).toBe(false);
      await user.hover(el);
      await pause();
      expect(hinted(el)).toBe(true);
      await user.unhover(el);
    }
  });

  it("the mouse leaving the window counts as off every control", async () => {
    render(<IconButton icon="copy" label="copy" />);
    const copy = screen.getByRole("button");
    fireEvent.pointerOver(copy, { pointerType: "mouse" });
    fireEvent.pointerOut(copy, { pointerType: "mouse", relatedTarget: null });
    act(() => copy.focus());
    await pause();
    expect(hinted(copy)).toBe(false);
  });
});
