// The minor findings of the visual review that are kit parts: the save bar in a pane's foot, rows of a passed test, the
// filter of a picker, the meta of a card, the balanced title, the head with three buttons, the empty line at the top of a
// pane, the figures of a stacked row. (happy-dom applies no layout, so the rules are pinned in kit.css and the markup the
// rules hang on is checked here; how they look is measured in a browser.)
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Actions, Card, IconButton, Pane, Panel, Picker } from "../../../src/kit";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const rule = (selector: string) => {
  const start = kit.indexOf(selector);
  expect(start, `kit.css has ${selector}`).toBeGreaterThan(-1);
  return kit.slice(start, kit.indexOf("}", start));
};

describe("minor findings (kit)", () => {
  it("a save bar in a pane's foot is not a second frame: it stands static, without padding, border or background", () => {
    const css = rule(".fd-pane-foot > .fd-savebar");
    for (const part of ["position: static", "padding: 0", "border: 0", "background: none"]) expect(css).toContain(part);
  });

  it("the rows of a passed test line up with the other rows: they take no side padding of their own inside the pad", () => {
    expect(rule(".fd-panel-pad > .fd-live > .fd-row")).toContain("padding-inline: 0");
  });

  it("the filter field of a picker is as wide as the list under it", () => {
    render(<Picker title="Add a job" groups={[{ label: "checks", items: [{ value: "a", title: "Disk usage", text: "disk usage" }] }]} onPick={() => {}} onClose={() => {}} />);
    const filter = screen.getByRole("searchbox", { name: "filter" }).closest(".fd-field");
    expect(filter).toHaveClass("fd-picker-filter");
    expect(rule(".fd-picker-filter .fd-input")).toContain("max-width: none");
  });

  it("a card that keeps its meta wraps it instead of cutting it, and a card without keepMeta does not", () => {
    render(
      <>
        <Card title="server-a" meta="a long line of facts about the server" keepMeta>
          <p>form a</p>
        </Card>
        <Card title="server-b" meta="facts">
          <p>form b</p>
        </Card>
      </>,
    );
    expect(screen.getByRole("button", { name: "server-a" }).closest("section")).toHaveClass("fd-card-keep-meta");
    expect(screen.getByRole("button", { name: "server-b" }).closest("section")).not.toHaveClass("fd-card-keep-meta");
    expect(rule(".fd-card-keep-meta .fd-card-meta")).toContain("white-space: normal");
  });

  it("the page title balances its lines, so a run's number does not stand alone on the last one", () => {
    expect(rule(".fd-head h1")).toContain("text-wrap: balance");
  });

  it("a phone head with three or more buttons keeps the primary one on the title's line and the others on one row", () => {
    expect(kit).toContain(".fd-head-actions > .fd-btn:nth-child(3))::after");
    expect(kit).toContain("--fd-head-rest: 4");
  });

  it("an empty line that opens a pane has no rule over it (the pane's edge is there)", () => {
    expect(rule(".fd-pane-scroll > .fd-empty:first-child")).toContain("border-top: 0");
  });

  it("a stacked row of figures is a grid of equal tracks, so its figures and the rows' under each other stand in columns", () => {
    const row = rule(".fd-table-stack tr:has(> td.fd-right ~ td.fd-right ~ td.fd-right)");
    expect(row).toContain("display: grid");
    expect(row).toContain("grid-template-columns: repeat(auto-fill, minmax(min(100%, 7rem), 1fr))");
    // a name or a text that takes the whole line heads the row
    expect(rule(".fd-table-stack tr:has(> td.fd-right ~ td.fd-right ~ td.fd-right) > td:is(.fd-fill, .fd-wrap, .fd-cut)")).toContain("grid-column: 1 / -1");
    expect(rule(".fd-table-stack tr:has(> td.fd-right ~ td.fd-right ~ td.fd-right) > td.fd-right")).toContain("margin-left: 0");
  });

  it.each([
    ["Pane", Pane],
    ["Panel", Panel],
  ] as const)("a %s head with icon buttons keeps them on the title's line: the title and its meta share one box", (_, Region) => {
    render(
      <Region
        title="Backup window"
        meta="updated 1h ago"
        aside={
          <Actions>
            <IconButton icon="rename" label="edit" onClick={() => {}} />
          </Actions>
        }
      >
        <p>body</p>
      </Region>,
    );
    const box = screen.getByRole("heading", { name: "Backup window" }).parentElement!;
    expect(box).toHaveClass("fd-panel-title");
    expect(box.querySelector(".fd-meta")).toHaveTextContent("updated 1h ago");
    expect(box.nextElementSibling).toHaveClass("fd-panel-aside");
    // a head of any other kind lays its title and meta out as before: the box is no box
    expect(rule(".fd-panel-title {")).toContain("display: contents");
    const shared = rule(".fd-panel-head:has(> .fd-panel-aside > .fd-actions > .fd-btn-icon) > .fd-panel-title {");
    for (const part of ["flex: 1 1 10rem", "min-width: 0", "display: flex", "flex-wrap: wrap"]) expect(shared).toContain(part);
  });

  it("a head that grows keeps its title's line the band's height, and the aside on that line", () => {
    // a 28px title line with 8px over and under it fills the band inside its 2px padding (48 - 4 = 44)
    expect(rule(".fd-panel-head h2 {")).toContain("padding-block: var(--space-2)");
    expect(rule(".fd-panel-head h2 {")).toContain("1.25rem/1.4");
    const aside = rule(".fd-panel-head > .fd-panel-aside {");
    for (const part of ["align-self: flex-start", "min-height: calc(var(--band-height) - 4px)"]) expect(aside).toContain(part);
    expect(rule(".fd-panel-head {")).toContain("padding: 2px var(--space-5)");
    // a meta under the title is not pressed against the head's rule
    expect(rule(".fd-panel-title > .fd-meta {")).toContain("padding-block: var(--space-1)");
  });

  it("an input's placeholder or value longer than the field ends in an ellipsis, not a cut glyph", () => {
    expect(kit).toContain(".fd-input { text-overflow: ellipsis; }");
  });

  it("a stacked row keeps the panel's edge: its cells start where the panel's title, note and pad start", () => {
    expect(rule(".fd-panel-head {")).toContain("padding: 2px var(--space-5)");
    expect(rule(".fd-panel-note {")).toContain("padding: var(--space-3) var(--space-5) 0");
    expect(rule(".fd-panel-pad {")).toContain("padding: var(--space-4) var(--space-5)");
    expect(rule(".fd-table-stack tr {")).toContain("padding: var(--space-3) var(--space-5)");
  });
});
