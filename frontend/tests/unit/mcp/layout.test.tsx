// The MCP tools page on the Overview template: the domain cards are one Overview, the tables carry column roles, and the
// toolbar fields and the summary carry no flex of their own.
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockApi, renderLoaded, setupBrowser } from "./helpers";

setupBrowser();

describe("McpToolsPage layout", () => {
  it("puts the domain cards in one Overview group", async () => {
    mockApi();
    await renderLoaded();
    const overview = screen.getByRole("group", { name: "Domains" });
    expect(overview).toHaveClass("fd-overview");
    expect(overview.querySelectorAll("section").length).toBeGreaterThan(0);
  });

  it("gives the tool table's on and tool columns their roles", async () => {
    mockApi();
    await renderLoaded();
    const heads = [...document.querySelectorAll("th")];
    expect(heads.some((th) => th.classList.contains("fd-th-status"))).toBe(true);
    expect(heads.some((th) => th.classList.contains("fd-th-source"))).toBe(true);
    expect(heads.every((th) => !th.style.minWidth)).toBe(true);
  });

  it("sets no flex on the toolbar fields", async () => {
    mockApi();
    await renderLoaded();
    const styled = [...document.querySelectorAll<HTMLElement>(".fd-field")].filter((f) => f.style.flex);
    expect(styled).toEqual([]);
  });
});

describe("McpToolsPage readability", () => {
  it("says where the tools come from in the key of the summary", async () => {
    mockApi();
    await renderLoaded();
    const summary = document.querySelector<HTMLElement>(".fd-panel")!;
    expect(summary.querySelector(".fd-meta .fd-whole:last-child")).toHaveTextContent(/^from \d+ servers?$/);
    // the key of the strip: the explanation on a line of its own, the three marks as one legend
    expect(summary.querySelectorAll(".fd-legend .fd-status")).toHaveLength(3);
  });

  it("says in words what the bulk buttons of the toolbar switch, and how many", async () => {
    mockApi();
    await renderLoaded();
    const names = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(names.some((n) => /^switch on \d+ tools?$/.test(n))).toBe(true);
    expect(names.some((n) => /^switch off \d+ tools?$/.test(n))).toBe(true);
  });

  it("puts the counters at their own width with the strip and its key beside them, in one band", async () => {
    mockApi();
    await renderLoaded();
    const band = document.querySelector(".fd-counters-band");
    expect(band).not.toBeNull();
    expect(band!.querySelector(":scope > .fd-counters .fd-counter")).not.toBeNull();
    const beside = band!.querySelector(":scope > .fd-counters-beside");
    expect(beside?.querySelector(".fd-cells")).not.toBeNull();
    expect(beside?.querySelector(".fd-legend")).not.toBeNull();
  });

  it("keeps the dots of a card's meta line with Parts", async () => {
    mockApi();
    await renderLoaded();
    expect(document.querySelectorAll(".fd-card-meta .fd-whole").length).toBeGreaterThan(0);
  });

  it("keeps the search placeholder short enough for its box", async () => {
    mockApi();
    await renderLoaded();
    expect(screen.getByRole("searchbox", { name: "Search tools and descriptions" })).toHaveAttribute("placeholder", "Search tools");
  });
});
