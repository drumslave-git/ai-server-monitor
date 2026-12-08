// The Chat page's layout: the channel filter is in the conversations pane's head; the thread and the conversation's context
// are the columns of a `Cols from="xl"`, the context an assist that stands only beside the thread (from XL), never under it.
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

  it("the thread and the context are the columns of one Cols from=xl, the context an assist shown only beside the thread", async () => {
    renderChat("#/chat/s-disk");
    const context = await screen.findByRole("region", { name: "Conversation context" });
    const thread = screen.getByRole("textbox", { name: "Message" }).closest(".fd-pane") as HTMLElement;
    expect(thread).toHaveClass("fd-pane-thread");
    expect(thread.parentElement).toHaveClass("fd-cols", "fd-cols-xl");
    expect(thread.parentElement!.firstElementChild).toBe(thread);
    expect(context.parentElement).toBe(thread.parentElement);
    expect(context).toHaveClass("fd-col-assist", "fd-col-beside");
    expect(within(context).getByText("messages").nextElementSibling).toHaveTextContent("4");
    // below XL the context is not shown, and the thread fills the height with its composer at its foot
    expect(kit).toMatch(/@container fd-main \(width < 1440px\) \{ \.fd-cols-xl > \.fd-col-beside \{ display: none; \} \}/);
    expect(kit).toMatch(/\.fd-cols > \.fd-pane-thread:first-child \{ flex: 1 1 0; min-height: 0; \}/);
  });

  it("a new conversation has its context column too, so its thread stands where an open one's does", async () => {
    renderChat("#/chat/new");
    const thread = (await screen.findByRole("textbox", { name: "Message" })).closest(".fd-pane") as HTMLElement;
    expect(thread.parentElement).toHaveClass("fd-cols", "fd-cols-xl");
    const context = screen.getByRole("region", { name: "Conversation context" });
    expect(context.parentElement).toBe(thread.parentElement);
    expect(context).toHaveClass("fd-col-assist", "fd-col-beside");
    expect(context).toHaveTextContent("A new conversation: it is saved with its first message.");
  });

  it("a conversation the list does not hold keeps its context column, which says so", async () => {
    renderChat("#/chat/s-author");
    const context = await screen.findByRole("region", { name: "Conversation context" });
    expect(context).toHaveTextContent("Not among the conversations listed.");
    expect(within(context).queryByText("messages")).not.toBeInTheDocument();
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

  it("the thread's head starts its title where the messages start (the measure's edge)", () => {
    expect(kit).toMatch(/\.fd-pane-thread > \.fd-panel-head \{ padding-inline: max\(var\(--space-5\), \(100% - var\(--measure-prose\)\) \/ 2\); \}/);
  });
});
