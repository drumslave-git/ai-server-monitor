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
