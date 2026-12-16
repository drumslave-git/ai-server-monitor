// The Chat page's layout: the channel filter is in the conversations pane's head; the thread leads a `Cols from="xl"`
// (the conversation's channel, size and age stand in its head), its numbers the assist beside it.
import { screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderChat } from "./render";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");

/** A window wide enough to show the conversations beside the thread (the page's only media query). */
function wideWindow() {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
}

beforeEach(() => {
  vi.stubGlobal("confirm", vi.fn(() => true));
  wideWindow();
});
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "#/");
});

describe("Chat layout", () => {
  it("keeps the head of the conversations pane to its title and puts the channel filter at the top of the list", async () => {
    renderChat("#/chat");
    const pane = await screen.findByRole("region", { name: "Conversations" });
    const head = pane.querySelector(".fd-panel-head") as HTMLElement;
    expect(within(head).getByRole("heading", { name: "Conversations" })).toBeInTheDocument();
    expect(within(head).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(pane).getByRole("combobox", { name: "Channel" })).toBeInTheDocument();
    expect(screen.getAllByRole("combobox", { name: "Channel" })).toHaveLength(1);
  });

  it("a conversation with no numbers yet has no numbers column: the thread is alone in its Cols", async () => {
    renderChat("#/chat/s-disk");
    await screen.findByText(/holds most of the disk/);
    const thread = screen.getByRole("textbox", { name: "Message" }).closest(".fd-pane") as HTMLElement;
    expect(thread.parentElement).toHaveClass("fd-cols", "fd-cols-xl");
    expect(thread.parentElement!.children).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Conversation numbers" })).not.toBeInTheDocument();
  });

  it("the thread leads its Cols; the conversation's numbers are its assist, drawn only beside it", async () => {
    renderChat("#/chat/s-stats");
    await screen.findByRole("region", { name: "Conversation numbers" });
    const thread = (await screen.findByRole("textbox", { name: "Message" })).closest(".fd-pane") as HTMLElement;
    expect(thread).toHaveClass("fd-pane-thread");
    expect(thread.parentElement).toHaveClass("fd-cols", "fd-cols-xl");
    expect(thread.parentElement!.children).toHaveLength(2);
    expect(thread.nextElementSibling).toBe(screen.getByRole("region", { name: "Conversation numbers" }));
    expect(thread.nextElementSibling).toHaveClass("fd-col-assist", "fd-pane-beside");
    // below its class the assist is not drawn (the composer's meter opens it in a sheet)
    expect(kit).toMatch(/@container fd-main \(width < 1440px\) \{ \.fd-cols-xl > \.fd-pane-beside \{ display: none; \} \}/);
    expect(kit).toMatch(/\.fd-cols\[data-stacked\] > \.fd-pane-beside \{ display: none; \}/);
    // the thread fills the height with its composer at its foot
    expect(kit).toMatch(/\.fd-cols > \.fd-pane-thread:first-child \{ flex: 1 1 0; min-height: 0; \}/);
  });

  it("the conversations list is the wide side, so a title has the room", async () => {
    renderChat("#/chat");
    const pane = await screen.findByRole("region", { name: "Conversations" });
    expect(pane).toHaveClass("fd-pane-side", "fd-pane-side-wide");
  });

  it("the open conversation's channel, messages and age stand in the thread's head", async () => {
    renderChat("#/chat/s-disk");
    const thread = (await screen.findByRole("textbox", { name: "Message" })).closest(".fd-pane") as HTMLElement;
    const head = thread.querySelector(".fd-panel-head") as HTMLElement;
    await within(head).findByRole("heading", { name: "Example disk usage" });
    expect(head.querySelector(".fd-meta")).toHaveTextContent(/web.*4 messages/);
  });

  it("a new conversation has no meta in its head", async () => {
    renderChat("#/chat/new");
    const thread = (await screen.findByRole("textbox", { name: "Message" })).closest(".fd-pane") as HTMLElement;
    expect(thread.querySelector(".fd-panel-head .fd-meta")).toBeNull();
  });

  it.each([
    ["#/chat/s-disk", "Example disk usage"],
    ["#/chat/new", "New conversation"],
    ["#/chat/s-author", "Conversation"],
  ])("the thread's head names the conversation open in it (%s: %s), as the panes beside it name theirs", async (hash, title) => {
    renderChat(hash);
    const thread = (await screen.findByRole("textbox", { name: "Message" })).closest(".fd-pane") as HTMLElement;
    expect(await within(thread.querySelector(".fd-panel-head") as HTMLElement).findByRole("heading", { name: title })).toBeInTheDocument();
  });

  it("the thread's head has the panel's own inset (the messages start at the pane's start, not at a measure's edge)", () => {
    expect(kit).not.toMatch(/\.fd-pane-thread > \.fd-panel-head \{ padding-inline/);
  });

  it("the first message of a thread stands one step (--space-6) further from the head than a panel's first row (e2e measures the picture)", () => {
    expect(kit).toMatch(/\.fd-pane-thread > \.fd-pane-scroll > \.fd-panel-pad:first-child \{ padding-block-start: var\(--space-6\); \}/);
  });
});
