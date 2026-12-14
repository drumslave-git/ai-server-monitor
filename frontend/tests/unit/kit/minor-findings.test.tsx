// The minor findings of the visual review that are kit parts: the save bar in a pane's foot, rows of a passed test, the
// filter of a picker, the meta of a card, the balanced title, the head with three buttons, the empty line at the top of a
// pane, the figures of a stacked row. (happy-dom applies no layout, so the rules are pinned in kit.css and the markup the
// rules hang on is checked here; how they look is measured in a browser.)
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Actions,
  Card,
  Cards,
  Clamp,
  Fold,
  FormGroup,
  FormGroups,
  IconButton,
  Pane,
  Panel,
  Picker,
  Row,
  Select,
  Table,
  Td,
  Text,
  Tr,
} from "../../../src/kit";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const rule = (selector: string) => {
  const start = kit.indexOf(selector);
  expect(start, `kit.css has ${selector}`).toBeGreaterThan(-1);
  return kit.slice(start, kit.indexOf("}", start));
};

describe("minor findings (kit)", () => {
  it("a pane's foot is padded at the sides as a Pad is, so its buttons end where the fields over them do", () => {
    const pad = rule(".fd-panel-pad {");
    const foot = rule(".fd-pane-foot {");
    expect(pad).toContain("padding: var(--space-4) var(--space-5)");
    expect(foot).toContain("padding: var(--space-3) var(--space-5)");
  });

  it("the rows of a passed test line up with the other rows: they take no side padding of their own under a group's buttons", () => {
    expect(rule(".fd-form-actions .fd-row")).toContain("padding: 0");
  });

  it("the filter field of a picker is as wide as the list under it", () => {
    render(
      <Picker
        title="Add a job"
        groups={[
          {
            label: "checks",
            items: [{ value: "a", title: "Disk usage", text: "disk usage" }],
          },
        ]}
        onPick={() => {}}
        onClose={() => {}}
      />,
    );
    const filter = screen
      .getByRole("searchbox", { name: "filter" })
      .closest(".fd-field");
    expect(filter).toHaveClass("fd-picker-filter");
    expect(rule(".fd-picker-filter .fd-input")).toContain("max-width: none");
  });

  it("a card that keeps its meta wraps it instead of cutting it, and a card without keepMeta does not", () => {
    render(
      <>
        <Card
          title="server-a"
          meta="a long line of facts about the server"
          keepMeta
        >
          <p>form a</p>
        </Card>
        <Card title="server-b" meta="facts">
          <p>form b</p>
        </Card>
      </>,
    );
    expect(
      screen.getByRole("button", { name: "server-a" }).closest("section"),
    ).toHaveClass("fd-card-keep-meta");
    expect(
      screen.getByRole("button", { name: "server-b" }).closest("section"),
    ).not.toHaveClass("fd-card-keep-meta");
    expect(rule(".fd-card-keep-meta > .fd-card-head .fd-card-meta")).toContain(
      "white-space: normal",
    );
    // the line under the title wraps as a row: the status stays whole and the meta goes under it where both do not fit
    expect(rule(".fd-card-sub {")).toContain("flex-wrap: wrap");
    // it stands under the title and the buttons, the head's whole width, from where the title's text starts
    expect(rule(".fd-card-keep-meta > .fd-card-head {")).toContain(
      "display: grid",
    );
    expect(
      rule(".fd-card-keep-meta > .fd-card-head > .fd-card-line {"),
    ).toContain("display: contents");
    expect(
      rule(
        ".fd-card-keep-meta > .fd-card-head > .fd-card-line > .fd-card-sub {",
      ),
    ).toContain(
      "grid-column: 1 / -1; padding-left: calc(16px + var(--space-2));",
    );
    expect(
      rule(".fd-card-keep-meta > .fd-card-head > .fd-card-aside {"),
    ).toContain("grid-area: 1 / 2;");
    // so does every card under 40rem, so the cards of a list have one form
    const narrow = kit.slice(
      kit.indexOf("@container (width < 40rem) {\n  .fd-card-head"),
    );
    expect(narrow.slice(0, narrow.indexOf("\n}"))).toMatch(
      /\.fd-card-line \{ display: contents; \}[\s\S]*\.fd-card-sub \{ grid-column: 1 \/ -1;[\s\S]*\.fd-card-aside \{ grid-area: 1 \/ 2; \}/,
    );
  });

  it("an assist column takes its share of the columns, never under its least, and the lead takes all the rest", () => {
    // once for each width class that stands its columns side by side (m, l, xl, xxl)
    expect(kit.split("& > * { flex: 1 1 0; --fd-fill: 1; }")).toHaveLength(5);
    expect(
      kit.split(
        "& > .fd-col-assist { flex: 0 0 max(var(--assist-min), var(--assist-share)); }",
      ),
    ).toHaveLength(5);
    expect(kit).not.toContain("--assist-max");
  });

  it("a panel whose body is a list of cards is marked", () => {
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
    expect(
      screen.getByRole("heading", { name: "Servers" }).closest("section"),
    ).toHaveClass("fd-panel-cards");
    expect(
      screen.getByRole("heading", { name: "Service" }).closest("section"),
    ).not.toHaveClass("fd-panel-cards");
  });

  it("the groups of a form flow in columns that fill their panel: no width of their own", () => {
    const { container } = render(
      <FormGroups>
        <FormGroup title="a">
          <Text>b</Text>
        </FormGroup>
      </FormGroups>,
    );
    expect(container.firstElementChild).toHaveClass(
      "fd-form-groups",
      "fd-flow",
    );
    expect(rule(".fd-form-groups.fd-flow {")).toBe(
      ".fd-form-groups.fd-flow { --flow-gap: var(--space-7); ",
    );
    expect(kit).not.toContain("--form-max");
    expect(kit).toContain(
      ".fd-flow { --flow-gap: var(--space-4); columns: 40rem;",
    );
  });

  it("every head stands its filters on a row of their own under the title: no page puts them on the title's line", () => {
    expect(kit).toContain(
      "\n.fd-head-tools { min-width: 0; margin-top: var(--space-3); }",
    );
    expect(kit).not.toContain(".fd-head-sticky:not(:has(> .fd-head-actions");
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
    expect(screen.getByText(/Reads a file\./).parentElement?.tagName).toBe(
      "TD",
    );
    expect(kit).toContain(
      ".fd-table tr:has(> td > :is(.fd-clamp, .fd-pre-line)) > td { vertical-align: top; }",
    );
  });

  it("the page title balances its lines, so a run's number does not stand alone on the last one", () => {
    expect(rule(".fd-head h1")).toContain("text-wrap: balance");
  });

  it("a head keeps its buttons one group at the right end of the title's line, or of a row of their own where they do not fit beside it", () => {
    const group = rule(".fd-head-actions {");
    for (const part of [
      "margin-left: auto",
      "justify-content: flex-end",
      "flex-wrap: wrap",
    ])
      expect(group).toContain(part);
    expect(rule(".fd-head-line {")).toContain("flex-wrap: wrap");
    // no button is taken out of the group and set apart from the others, and no phone rule takes the head apart
    expect(kit).not.toContain("--fd-head-rest");
    expect(kit).not.toContain(".fd-head-actions > .fd-btn-primary { order");
    // (the buttons' own box is display: contents, so they stand in this group as they are: it keeps them together)
    expect(kit.replace(".fd-head-acts { display: contents; }", "")).not.toMatch(/\.fd-head[^{]*\{ display: contents; \}/);
    expect(kit).not.toContain(".fd-head-text");
  });

  it("an empty line that opens a pane has no rule over it (the pane's edge is there)", () => {
    expect(rule(".fd-pane-scroll > .fd-empty:first-child")).toContain(
      "border-top: 0",
    );
  });

  it("every stacked row is a record of lines that keeps the panel's edge, its text on a line of its own", () => {
    const row = rule(".fd-table-stack tr {");
    expect(row).toContain("display: flex; flex-wrap: wrap;");
    expect(row).toContain("padding: var(--space-3) var(--space-5)");
    // a text takes the whole line
    expect(
      rule(
        ".fd-table-stack tr:not(.fd-group) > td:is(.fd-fill, .fd-wrap, .fd-cut, :has(.fd-input, .fd-select, .fd-clamp)) {",
      ),
    ).toContain("flex: 1 1 100%");
    // a figure that stood at the right edge starts at its track's start like every other cell
    expect(rule(".fd-table-stack td.fd-right {")).toContain("text-align: left");
    expect(kit).not.toContain(
      "tr:has(> td.fd-right ~ td.fd-right ~ td.fd-right)",
    );
  });

  it.each([
    ["Pane", Pane],
    ["Panel", Panel],
  ] as const)(
    "a %s head with icon buttons keeps them on the title's line: the title and its meta share one box",
    (_, Region) => {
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
      const box = screen.getByRole("heading", {
        name: "Backup window",
      }).parentElement!;
      expect(box).toHaveClass("fd-panel-title");
      expect(box.querySelector(".fd-meta")).toHaveTextContent("updated 1h ago");
      expect(box.nextElementSibling).toHaveClass("fd-panel-aside");
      // a head of any other kind lays its title and meta out as before: the box is no box
      expect(rule(".fd-panel-title {")).toContain("display: contents");
      const shared = rule(
        ".fd-panel-head:has(> .fd-panel-aside > .fd-actions > .fd-btn-icon) > .fd-panel-title {",
      );
      for (const part of [
        "flex: 1 1 10rem",
        "min-width: 0",
        "display: flex",
        "flex-wrap: wrap",
      ])
        expect(shared).toContain(part);
    },
  );

  it("a head that grows keeps its title's line the band's height, and the aside on that line", () => {
    // a 28px title line with 8px over and under it fills the band inside its 2px padding (48 - 4 = 44)
    expect(rule(".fd-panel-head :is(h2, h3) {")).toContain(
      "padding-block: var(--space-2)",
    );
    expect(rule(".fd-panel-head :is(h2, h3) {")).toContain("1.25rem/1.4");
    const aside = rule(".fd-panel-head > .fd-panel-aside {");
    for (const part of [
      "align-self: flex-start",
      "min-height: calc(var(--band-height) - 4px)",
    ])
      expect(aside).toContain(part);
    expect(rule(".fd-panel-head {")).toContain("padding: 2px var(--space-5)");
    // a meta under the title is not pressed against the head's rule
    expect(rule(".fd-panel-title > .fd-meta {")).toContain(
      "padding-block: var(--space-1)",
    );
  });

  it("an input's placeholder or value longer than the field ends in an ellipsis, not a cut glyph", () => {
    expect(kit).toContain(".fd-input { text-overflow: ellipsis; }");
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
    expect(
      screen.getByText("passed").closest(".fd-row")?.parentElement,
    ).toHaveClass("fd-fold-body");
    expect(rule(".fd-fold-body > .fd-row {")).toContain("padding-inline: 0");
  });

  it("a stacked row keeps the panel's edge: its cells start where the panel's title, note and pad start", () => {
    expect(rule(".fd-panel-head {")).toContain("padding: 2px var(--space-5)");
    expect(rule(".fd-panel-note {")).toContain(
      "padding: var(--space-3) var(--space-5) 0",
    );
    expect(rule(".fd-panel-pad {")).toContain(
      "padding: var(--space-4) var(--space-5)",
    );
    expect(rule(".fd-table-stack tr {")).toContain(
      "padding: var(--space-3) var(--space-5)",
    );
  });
});
