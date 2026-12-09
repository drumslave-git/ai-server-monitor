// The kit parts of the third visual review: the line over a section's columns, a records page whose list is short, the
// parts of a dotted line, the buttons of a stacked row, the toolbar over panes, the title band of a dialog and the help
// under a switch. (happy-dom applies no layout, so the rules are pinned in kit.css and the markup the rules hang on is
// checked here; how they look is measured in a browser.)
import { render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Cols, Dialog, Field, Pane, Parts, Switch, Table, Td, Toolbar, Tr } from "../../../src/kit";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const rule = (selector: string) => {
  const start = kit.indexOf(`${selector} {`);
  expect(start, `kit.css has ${selector}`).toBeGreaterThan(-1);
  return kit.slice(start, kit.indexOf("}", start));
};

describe("review r3 (kit)", () => {
  it("Cols lead: the line stands over the columns at the prose measure, and the columns start under it side by side", () => {
    const { container } = render(
      <Cols from="l" lead="Where the logs are kept and for how long.">
        <Pane label="Lead">a</Pane>
        <Pane assist label="Assist">
          b
        </Pane>
      </Cols>,
    );
    const led = container.querySelector(".fd-cols-led")!;
    expect(led.firstElementChild).toHaveTextContent("Where the logs are kept and for how long.");
    expect(led.querySelector(":scope > p")).not.toBeNull();
    expect(led.lastElementChild).toHaveClass("fd-cols", "fd-cols-l");
    // the line runs the whole row: no measure wraps it at a quarter of a wide row
    expect(rule(".fd-cols-led > p")).not.toContain("max-width");
    expect(rule(".fd-cols-led > .fd-cols")).toContain("flex: 1 1 0");
  });

  it("Cols with a title heads its columns with a SectionHead, the lead its note beside the title on the title's line", () => {
    const { container } = render(
      <Cols from="xl" title="General" lead="What applies to the whole service.">
        <Pane label="Lead">a</Pane>
      </Cols>,
    );
    const led = container.querySelector(".fd-cols-led")!;
    const head = led.firstElementChild!;
    expect(head).toHaveClass("fd-section-head");
    expect(within(head as HTMLElement).getByRole("heading", { level: 2, name: "General" })).toBeInTheDocument();
    expect(within(head as HTMLElement).getByText("What applies to the whole service.")).toHaveClass("fd-head-note");
    expect(led.querySelector(":scope > p")).toBeNull();
    expect(led.lastElementChild).toHaveClass("fd-cols", "fd-cols-xl");
    // the note stands beside the title where 20rem are left for it, else it wraps under the title
    expect(rule(".fd-section-text")).toContain("flex-wrap: wrap");
    expect(rule(".fd-section-text")).toContain("align-items: baseline");
    expect(rule(".fd-section-text > .fd-head-note")).toContain("flex: 1 1 20rem");
  });

  it("Cols with a title and no lead is the heading over the columns", () => {
    const { container } = render(
      <Cols from="xl" title="Chat">
        <Pane label="Lead">a</Pane>
      </Cols>,
    );
    const head = container.querySelector(".fd-cols-led > .fd-section-head")!;
    expect(head).toHaveTextContent("Chat");
    expect(head.querySelector("p")).toBeNull();
  });

  it("Cols without a lead is the columns alone", () => {
    const { container } = render(
      <Cols from="l">
        <Pane label="Lead">a</Pane>
      </Cols>,
    );
    expect(container.querySelector(".fd-cols-led")).toBeNull();
    expect(container.firstElementChild).toHaveClass("fd-cols");
  });

  it("Cols has no widths of its own: the same columns at every width class, whatever they hold", () => {
    const { container } = render(
      <Cols from="l" assist>
        <Pane label="Lead">a</Pane>
      </Cols>,
    );
    expect(container.firstElementChild!.className).toBe("fd-cols fd-cols-l fd-col-assist");
    expect(kit).not.toContain("fd-cols-records");
    expect(kit).not.toContain("--records-lead");
  });

  it("Parts: every part but the last carries its dot, and a link in it leaves the dot room on its line", () => {
    const { container } = render(
      <p>
        <Parts>
          {"ran 5m ago"}
          {""}
          {"next in 3h"}
          {"2 messages"}
        </Parts>
      </p>,
    );
    // one line of parts; every part after the first starts with its dot, the text stays "a · b · c"
    const line = container.querySelector("p > .fd-parts")!;
    const parts = [...line.children];
    expect(parts.map((p) => p.className)).toEqual(["fd-whole", "fd-whole", "fd-whole"]);
    expect(parts.map((p) => p.querySelector(":scope > .fd-parts-sep")?.textContent ?? null)).toEqual([null, " · ", " · "]);
    expect(line.textContent).toBe("ran 5m ago · next in 3h · 2 messages");
    // the dot stands out of the flow in the room at its part's start (a line never breaks between a dot and its part); the
    // line starts that room before its place and hides it, so the dot of a part that starts a line is hidden
    expect(kit).toContain(
      "\n.fd-parts { --fd-sep: 0.875rem; display: inline-block; max-width: calc(100% + var(--fd-sep)); margin-inline: calc(-1 * var(--fd-sep)) 0; vertical-align: top; clip-path: inset(-100vmax -100vmax -100vmax calc(var(--fd-sep) - 4px)); }",
    );
    expect(kit).toContain("\n.fd-parts > .fd-whole { position: relative; padding-inline: var(--fd-sep) 0; }");
    expect(kit).toContain("\n.fd-parts-sep, .fd-parts > .fd-whole::after { position: absolute; inset-inline: 0 auto; width: var(--fd-sep); text-align: center; }");
    // a line that stands right hides the dot at its end: the dot ends the part before it there
    expect(kit).toContain("\n:is(.fd-right, .fd-th-number) .fd-parts { margin-inline: 0 calc(-1 * var(--fd-sep)); clip-path: inset(-100vmax calc(var(--fd-sep) - 4px) -100vmax -100vmax); }");
    expect(kit).toContain("\n:is(.fd-right, .fd-th-number) .fd-parts-sep { display: none; }");
    expect(kit).toContain('\n:is(.fd-right, .fd-th-number) .fd-parts > .fd-whole:not(:last-child)::after { content: "·"; inset-inline: auto 0; }');
    // a line cut with an ellipsis runs its parts on as text, so the ellipsis ends the text where it is cut
    expect(kit).toMatch(/\n:is\(\.fd-text-cut, .*\) \.fd-parts \{ display: inline; margin: 0; clip-path: none; \}/);
    // no part carries its dot at its end any more
    expect(kit).not.toContain("fd-whole-more");
  });

  it("Table: a last column with no name holds the row's buttons, which stand at the end of a stacked row", () => {
    const { container } = render(
      <Table stack head={["name", ""]}>
        <tbody>
          <Tr>
            <Td>disk</Td>
            <Td>run</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(container.querySelector("table")).toHaveClass("fd-table-stack", "fd-table-act");
    expect(kit).toContain(".fd-table-act.fd-table-stack tr:not(.fd-group) > td:last-child:not(:only-child) { margin-inline-start: auto; }");
  });

  it("Table: named columns, or one column alone, hold no buttons", () => {
    const named = render(
      <Table head={["name", "state"]}>
        <tbody />
      </Table>,
    );
    expect(named.container.querySelector("table")).not.toHaveClass("fd-table-act");
    const alone = render(
      <Table head={[""]}>
        <tbody />
      </Table>,
    );
    expect(alone.container.querySelector("table")).not.toHaveClass("fd-table-act");
  });

  it("Toolbar: one filter bar pattern, no part of it set to a side pane's width", () => {
    const { container } = render(
      <Toolbar>
        <input aria-label="search" />
        <button type="button">new</button>
      </Toolbar>,
    );
    expect(container.firstElementChild!.className).toBe("fd-toolbar");
    expect(kit).not.toMatch(/fd-toolbar-(panes|side|main)/);
  });

  it("Dialog: its title stands on a head band across the dialog, as a panel's does", () => {
    render(
      <Dialog title="Rename the job" onClose={() => {}}>
        <p>body</p>
      </Dialog>,
    );
    const title = screen.getByRole("heading", { name: "Rename the job", hidden: true });
    expect(title.parentElement).toHaveClass("fd-dialog-body");
    expect(title.parentElement!.firstElementChild).toBe(title);
    const band = rule(".fd-dialog-body > h2");
    for (const part of ["min-height: var(--band-height)", "margin: calc(-1 * var(--fd-dialog-pad)) calc(-1 * var(--fd-dialog-pad)) 0", "border-bottom: 1px solid var(--line)", "background: var(--band)"])
      expect(band).toContain(part);
    expect(rule(".fd-dialog-body")).toContain("padding: var(--fd-dialog-pad)");
    expect(rule("dialog.fd-dialog")).toContain("--fd-dialog-pad: var(--space-5)");
    expect(kit).toContain("dialog.fd-dialog { --fd-dialog-pad: var(--space-4); }");
  });

  it("a switch with its text keeps its help as close as a field's help to its input", () => {
    const { container } = render(
      <Field label="Pause LLM" help="Scheduled summaries wait while it is on.">
        <Switch checked={false} onChange={() => {}} label="Pause LLM" text="off" />
      </Field>,
    );
    const row = container.querySelector(".fd-switch-row")!;
    expect(row.nextElementSibling).toHaveClass("fd-field-help");
    expect(rule(".fd-switch-row + :is(.fd-field-help, .fd-field-error)")).toContain("margin-top: -11px");
  });
});
