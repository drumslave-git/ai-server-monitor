// The minor findings of the visual review that are kit parts: the save bar in a pane's foot, rows of a passed test, the
// filter of a picker, the meta of a card, the balanced title, the head with three buttons, the empty line at the top of a
// pane, the figures of a stacked row. (happy-dom applies no layout, so the rules are pinned in kit.css and the markup the
// rules hang on is checked here; how they look is measured in a browser.)
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Actions, Card, Cards, Clamp, Finding, Fold, IconButton, Pane, Panel, Picker, Row, Select, Table, Td, Text, Tr } from "../../../src/kit";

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

  it("a pane's foot is padded at the sides as a Pad is, so its buttons end where the fields over them do", () => {
    const pad = rule(".fd-panel-pad {");
    const foot = rule(".fd-pane-foot {");
    expect(pad).toContain("padding: var(--space-4) var(--space-5)");
    expect(foot).toContain("padding: var(--space-3) var(--space-5)");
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
    expect(rule(".fd-card-keep-meta > .fd-card-head .fd-card-meta")).toContain("white-space: normal");
    // the line under the title wraps as a row: the status stays whole and the meta goes under it where both do not fit
    expect(rule(".fd-card-sub {")).toContain("flex-wrap: wrap");
    // it stands under the title and the buttons, the head's whole width, from where the title's text starts
    expect(rule(".fd-card-keep-meta > .fd-card-head {")).toContain("display: grid");
    expect(rule(".fd-card-keep-meta > .fd-card-head > .fd-card-line {")).toContain("display: contents");
    expect(rule(".fd-card-keep-meta > .fd-card-head > .fd-card-line > .fd-card-sub {")).toContain("grid-column: 1 / -1; padding-left: calc(16px + var(--space-2));");
    expect(rule(".fd-card-keep-meta > .fd-card-head > .fd-card-aside {")).toContain("grid-area: 1 / 2;");
    // so does every card under 40rem, so the cards of a list have one form
    const narrow = kit.slice(kit.indexOf("@container (width < 40rem) {\n  .fd-card-head"));
    expect(narrow.slice(0, narrow.indexOf("\n}"))).toMatch(/\.fd-card-line \{ display: contents; \}[\s\S]*\.fd-card-sub \{ grid-column: 1 \/ -1;[\s\S]*\.fd-card-aside \{ grid-area: 1 \/ 2; \}/);
  });

  it("the assist of a flow form is as wide as a group of it, and beside the form the columns' rules come later and win", () => {
    const flow = kit.indexOf(".fd-pane-flow ~ .fd-col-assist { max-width: var(--form-max); }");
    expect(flow).toBeGreaterThan(-1);
    expect(flow, "the side-by-side width comes after it").toBeLessThan(kit.indexOf("& > .fd-col-assist { flex: 1 0 var(--assist-min); max-width: var(--assist-max);"));
  });

  it("a panel whose body is a list of cards is marked, takes a whole row of a flow form and is not counted as a group of it", () => {
    render(
      <>
        <Panel title="Servers">
          <Cards>
            <Card title="server-a">
              <p>form a</p>
            </Card>
          </Cards>
        </Panel>
        <Panel title="Service">
          <p>fields</p>
        </Panel>
      </>,
    );
    expect(screen.getByRole("heading", { name: "Servers" }).closest("section")).toHaveClass("fd-panel-cards");
    expect(screen.getByRole("heading", { name: "Service" }).closest("section")).not.toHaveClass("fd-panel-cards");
    expect(kit).toContain(".fd-pane-flow > .fd-pane-scroll > .fd-panel-cards { grid-column: 1 / -1; }");
    // the groups are counted (up to six) from the panels that are not lists of cards
    const group = ".fd-panel:not(.fd-panel-cards)";
    for (let n = 2; n <= 6; n++) {
      expect(kit).toContain(`.fd-main:has(.fd-pane-flow > .fd-pane-scroll > ${Array(n).fill(group).join(" ~ ")}) > * { --fd-flow-n: ${n}; }`);
    }
  });

  it("a flow form never has more columns than groups, and the page is a block as wide as its groups at the reading width", () => {
    expect(rule(".fd-pane-flow > .fd-pane-scroll {")).toContain(
      "minmax(max(min(100%, var(--form-col)), (100% - (var(--fd-flow-n, 1) - 1) * var(--space-4)) / var(--fd-flow-n, 1)), 1fr)",
    );
    expect(kit).toContain(".fd-main:has(.fd-pane-flow) > * { --fd-flow-n: 1; --page-max: calc(var(--fd-flow-n) * (var(--form-max) + var(--space-4)) - var(--space-4)); }");
    expect(kit).toContain(".fd-main:has(> .fd-panes > .fd-pane-side ~ * .fd-pane-flow) > * { --page-max: calc(var(--pane-side) + var(--fd-flow-n) * (var(--space-4) + var(--form-max))); }");
    // with its assist beside it at XL, and the assist one more column at XXL
    expect(kit).toContain("--page-max: calc(var(--pane-side) + var(--fd-flow-n) * (var(--space-4) + var(--form-max)) + var(--space-4) + var(--assist-max));");
    expect(kit).toContain("--page-max: calc(var(--pane-side) + (var(--fd-flow-n) + 1) * (var(--space-4) + var(--form-max)));");
  });

  it("the panels of a flow form's row are level at their top and each as tall as its fields, in the ultra-wide grid too", () => {
    const flow = rule(".fd-pane-flow > .fd-pane-scroll {");
    expect(flow).toContain("align-items: start");
    expect(flow).not.toContain("stretch");
    const wide = rule(".fd-cols:has(> .fd-pane-flow + .fd-col-assist) {");
    expect(wide).toContain("align-items: start");
    expect(wide).not.toContain("stretch");
  });

  it("from 1024px a head with no buttons of its own stands its filters on the title's line, at its right end", () => {
    const head = rule(".fd-head-sticky:not(:has(> .fd-head-actions > :not(.fd-head-fold))):has(> .fd-head-tools > .fd-toolbar:not(.fd-toolbar-panes)) > .fd-head-tools {");
    expect(head).toContain("flex: 1 1 auto");
    expect(kit.slice(kit.indexOf(head) - 400, kit.indexOf(head))).toContain("@media (min-width: 1024px)");
    expect(kit).toContain("& > .fd-toolbar { justify-content: flex-end; }");
  });

  it("a table row with a long text stands its cells at the top, so its switch and select stand on the name's line", () => {
    render(
      <Table head={["tool", "treat as"]}>
        <tbody>
          <Tr>
            <Td>
              <Text>read_file</Text>
              <Clamp>{"Reads a file. ".repeat(40)}</Clamp>
            </Td>
            <Td>
              <Select aria-label="Treat read_file as" defaultValue="auto">
                <option value="auto">auto</option>
              </Select>
            </Td>
          </Tr>
        </tbody>
      </Table>,
    );
    // the rule hangs on the long text being a child of its cell
    expect(screen.getByText(/Reads a file\./).parentElement?.tagName).toBe("TD");
    expect(kit).toContain(".fd-table tr:has(> td > :is(.fd-clamp, .fd-pre-line)) > td { vertical-align: top; }");
  });

  it("the page title balances its lines, so a run's number does not stand alone on the last one", () => {
    expect(rule(".fd-head h1")).toContain("text-wrap: balance");
  });

  it("a phone head keeps its buttons one group in the page's order: beside the title where they fit, else a row of their own at the right", () => {
    expect(kit).toContain(".fd-head:has(> .fd-head-text > :is(.fd-head-note, .fd-head-over)) .fd-head-text { display: contents; }");
    const group = rule(".fd-head:has(> .fd-head-text > :is(.fd-head-note, .fd-head-over)) .fd-head-actions {");
    for (const part of ["order: 2", "margin-left: auto", "justify-content: flex-end"]) expect(group).toContain(part);
    // no button is taken out of the group and set apart from the others
    expect(kit).not.toContain("--fd-head-rest");
    expect(kit).not.toContain(".fd-head-actions > .fd-btn-primary { order");
  });

  it("an empty line that opens a pane has no rule over it (the pane's edge is there)", () => {
    expect(rule(".fd-pane-scroll > .fd-empty:first-child")).toContain("border-top: 0");
  });

  it("every stacked row is a grid of equal tracks, so its cells and the rows' under each other stand in columns", () => {
    const row = rule(".fd-table-stack tr {");
    expect(row).toContain("display: grid");
    expect(row).toContain("grid-template-columns: repeat(auto-fill, minmax(min(100%, 8rem), 1fr))");
    expect(row).toContain("padding: var(--space-3) var(--space-5)");
    // a name or a text that takes the whole line heads the row
    expect(rule(".fd-table-stack td.fd-fill, .fd-table-stack td.fd-wrap, .fd-table-stack td.fd-cut, .fd-table-stack tr.fd-group td {")).toContain("grid-column: 1 / -1");
    // a figure that stood at the right edge starts at its track's start like every other cell
    expect(rule(".fd-table-stack td.fd-right {")).toContain("text-align: left");
    expect(kit).not.toContain("tr:has(> td.fd-right ~ td.fd-right ~ td.fd-right)");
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
    expect(rule(".fd-panel-head :is(h2, h3) {")).toContain("padding-block: var(--space-2)");
    expect(rule(".fd-panel-head :is(h2, h3) {")).toContain("1.25rem/1.4");
    const aside = rule(".fd-panel-head > .fd-panel-aside {");
    for (const part of ["align-self: flex-start", "min-height: calc(var(--band-height) - 4px)"]) expect(aside).toContain(part);
    expect(rule(".fd-panel-head {")).toContain("padding: 2px var(--space-5)");
    // a meta under the title is not pressed against the head's rule
    expect(rule(".fd-panel-title > .fd-meta {")).toContain("padding-block: var(--space-1)");
  });

  it("an input's placeholder or value longer than the field ends in an ellipsis, not a cut glyph", () => {
    expect(kit).toContain(".fd-input { text-overflow: ellipsis; }");
  });

  it("a finding's button stands beside its status and title, and its text and evidence take the whole width under them", () => {
    render(
      <Finding tone="warn" title="Disk almost full" evidence="/dev/sda1 91%" action={<IconButton icon="explain" label="explain" onClick={() => {}} />}>
        The root file system is filling.
      </Finding>,
    );
    const article = screen.getByRole("heading", { name: "Disk almost full" }).closest("article")!;
    const body = article.querySelector(":scope > .fd-finding-body")!;
    // the body's parts are the grid's items (status, title, text, evidence), the button a column of its own after them
    const parts = [...body.children];
    expect(parts).toHaveLength(4);
    ["fd-status", "fd-finding-title", "fd-dim", "fd-code"].forEach((name, i) => expect(parts[i]).toHaveClass(name));
    expect(body.nextElementSibling).toBe(screen.getByRole("button", { name: "explain" }));
    const grid = rule(".fd-finding {");
    for (const part of ["display: grid", "grid-template-columns: minmax(0, 1fr) auto"]) expect(grid).toContain(part);
    expect(kit).toContain(".fd-finding-body { display: contents; }");
    expect(kit).toContain(".fd-finding > :not(.fd-finding-body) { grid-column: 2; grid-row: 1 / span 2; }");
    expect(kit).toContain(".fd-finding-body > :nth-child(n+3) { grid-column: 1 / -1; }");
  });

  it("a row in an open fold starts where the fold's other lines start: the fold's body has the inset, the row adds none", () => {
    render(
      <Panel title="Checks">
        <Fold title="disk usage" open onToggle={() => {}}>
          <Row>
            <Text>passed</Text>
          </Row>
        </Fold>
      </Panel>,
    );
    expect(screen.getByText("passed").closest(".fd-row")?.parentElement).toHaveClass("fd-fold-body");
    expect(rule(".fd-fold-body > .fd-row {")).toContain("padding-inline: 0");
  });

  it("a stacked row keeps the panel's edge: its cells start where the panel's title, note and pad start", () => {
    expect(rule(".fd-panel-head {")).toContain("padding: 2px var(--space-5)");
    expect(rule(".fd-panel-note {")).toContain("padding: var(--space-3) var(--space-5) 0");
    expect(rule(".fd-panel-pad {")).toContain("padding: var(--space-4) var(--space-5)");
    expect(rule(".fd-table-stack tr {")).toContain("padding: var(--space-3) var(--space-5)");
  });
});
