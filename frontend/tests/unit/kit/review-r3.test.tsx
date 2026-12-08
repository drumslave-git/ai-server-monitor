// The kit parts of the third visual review: the line over a section's columns, a records page whose list is short, the
// parts of a dotted line, the buttons of a stacked row, the toolbar over panes, the title band of a dialog and the help
// under a switch. (happy-dom applies no layout, so the rules are pinned in kit.css and the markup the rules hang on is
// checked here; how they look is measured in a browser.)
import { render, screen } from "@testing-library/react";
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
    expect(rule(".fd-cols-led > p")).toContain("max-width: var(--measure-prose)");
    expect(rule(".fd-cols-led > .fd-cols")).toContain("flex: 1 1 0");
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

  it('Cols records="short": a short list keeps its least width, so the assist beside it takes the rest', () => {
    const { container } = render(
      <Cols from="l" records="short">
        <Pane label="Lead">a</Pane>
      </Cols>,
    );
    expect(container.firstElementChild).toHaveClass("fd-cols-records", "fd-cols-records-short");
    expect(container.firstElementChild).not.toHaveClass("fd-cols-records-wide");
    // once for each width class that stands its columns side by side (m, l, xl, xxl)
    expect(kit.split("&.fd-cols-records-short > :first-child { flex-basis: var(--records-lead-min); min-width: min(calc(40rem + 2px), calc(100% - var(--space-4) - var(--assist-min))); }")).toHaveLength(5);
    // the least width is the one at which a table in a pane does not stack: the stacking query is at 640px (40rem) and the
    // pane's frame takes 1px at each side, so the two numbers move together
    expect(kit).toMatch(/@container \(width < 640px\) \{\s*\.fd-table-stack, \.fd-table-stack tbody \{ display: block; \}/);
    expect(kit).toContain(".fd-pane { position: relative; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--panel); border: 1px solid var(--frame); }");
    expect(kit.split("&.fd-cols-records-short > .fd-col-assist { flex: 1 1 var(--assist-max); min-width: var(--assist-min); }")).toHaveLength(5);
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
    const parts = [...container.querySelectorAll(".fd-whole")];
    expect(parts.map((p) => p.textContent)).toEqual(["ran 5m ago ·", "next in 3h ·", "2 messages"]);
    expect(parts.map((p) => p.classList.contains("fd-whole-more"))).toEqual([true, true, false]);
    // the link gives way to its dot (a flex row whose dot never shrinks), never a room for the dot taken from the part's own
    // width, which cut a short link ("tr…")
    expect(rule(".fd-whole-more:has(> .fd-entity-link)")).toContain("display: inline-flex");
    expect(rule(".fd-whole-more:has(> .fd-entity-link)")).toContain("white-space: pre");
    expect(rule(".fd-whole-more > .fd-entity-link")).toContain("flex: 0 1 auto");
    expect(kit).not.toContain("100% - 2ch");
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
    expect(kit).toContain(".fd-table-act.fd-table-stack td:last-child:not(:only-child) { grid-column-end: -1; justify-self: end; }");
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

  it("Toolbar side: its two parts start at one top line, the side one as wide as the side pane", () => {
    const { container } = render(
      <Toolbar side={<input aria-label="search" />}>
        <button type="button">new</button>
      </Toolbar>,
    );
    const bar = container.firstElementChild!;
    expect(bar).toHaveClass("fd-toolbar", "fd-toolbar-panes");
    expect(bar.querySelector(":scope > .fd-toolbar-side")).toContainElement(screen.getByRole("textbox", { name: "search" }));
    expect(bar.querySelector(":scope > .fd-toolbar-main")).toContainElement(screen.getByRole("button", { name: "new" }));
    expect(rule(".fd-toolbar-panes")).toContain("align-items: flex-start");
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
