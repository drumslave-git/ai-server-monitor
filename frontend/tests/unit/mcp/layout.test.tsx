// The MCP tools page: every domain and its tools in one table (a heading row each, its tools under it), the columns carry
// their roles, and the toolbar fields and the summary carry no flex of their own.
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { groupRow, mockApi, renderLoaded, setupBrowser } from "./helpers";

setupBrowser();

describe("McpToolsPage layout", () => {
  it("puts every domain and its tools in one table: no tiles, a heading row each with its tools under it", async () => {
    mockApi();
    await renderLoaded();
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(document.querySelector(".fd-overview")).toBeNull();
    expect(document.querySelectorAll("section.fd-card")).toHaveLength(0);
    const table = screen.getByRole("table");
    // a tbody to a domain: its heading row first, then its tools
    const bodies = [...table.querySelectorAll("tbody")];
    expect(bodies.map((b) => b.querySelector("h3")?.textContent)).toEqual(["Not sorted", "monitoring", "storage", "idle"]);
    for (const b of bodies) expect(b.querySelector("tr")).toHaveClass("fd-group");
    expect(within(bodies[1]).getAllByRole("row")).toHaveLength(3);
  });

  it("gives a domain's description the wide column, as a tool's description has it", async () => {
    mockApi();
    await renderLoaded();
    const cells = [...groupRow("monitoring").querySelectorAll("td")];
    expect(cells).toHaveLength(4);
    expect(cells[3]).toHaveClass("fd-fill");
    expect(cells[3]).toHaveTextContent("Which hosts and services are up");
    const tool = screen.getByRole("switch", { name: "test-main_list_hosts on" }).closest("tr")!;
    expect(tool.querySelectorAll("td")[3]).toHaveClass("fd-fill");
    // the domain select stands beside the switch and the name, not past the text at the row's far end
    expect(within(tool.querySelectorAll("td")[2]).getByRole("combobox", { name: /^Move .* to another domain$/ })).toBeInTheDocument();
  });

  it("keeps the on, tool and domain columns narrow so the table fits a tablet's 712px beside the 20rem text", async () => {
    mockApi();
    await renderLoaded();
    const heads = [...document.querySelectorAll("th")].filter((th) => th.textContent);
    expect(heads.map((th) => th.textContent)).toEqual(["on", "tool", "domain", "what it does"]);
    expect(heads.some((th) => th.classList.contains("fd-th-status") || th.classList.contains("fd-th-source"))).toBe(false);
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
    expect(summary.querySelector(".fd-meta .fd-parts > .fd-whole:last-child")!.textContent).toMatch(/^ · from \d+ servers?$/);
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

  it("keeps the dots of a domain's meta line with Parts", async () => {
    mockApi();
    await renderLoaded();
    expect(groupRow("monitoring").querySelectorAll(".fd-meta .fd-whole").length).toBeGreaterThan(0);
  });

  it("writes a domain's name as a heading in the type of a card's title, with no muted colour", async () => {
    mockApi();
    await renderLoaded();
    const h = screen.getByRole("heading", { level: 3, name: "monitoring" });
    expect(h).toHaveClass("fd-group-head");
    expect(groupRow("monitoring").querySelector(".fd-dim")).toBeNull();
  });

  it("keeps the search placeholder short enough for its box", async () => {
    mockApi();
    await renderLoaded();
    expect(screen.getByRole("searchbox", { name: "Search tools and descriptions" })).toHaveAttribute("placeholder", "Search tools");
  });

  it("filters in the kit's filter bar, as every page does: the search field first in one row with the selects", async () => {
    mockApi();
    await renderLoaded();
    const bar = document.querySelector(".fd-head-tools > .fd-toolbar")!;
    expect(bar.className).toBe("fd-toolbar");
    const first = bar.firstElementChild!;
    expect(first).toHaveClass("fd-field");
    expect(within(first as HTMLElement).getByRole("searchbox", { name: "Search tools and descriptions" })).toBeInTheDocument();
    expect(within(bar as HTMLElement).getByRole("combobox", { name: "Server" }).closest(".fd-field")!.parentElement).toBe(bar);
  });
});
