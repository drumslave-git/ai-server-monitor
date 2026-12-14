// Group rows (Tr group, GroupHead): the things a table compares fall into groups (the MCP domains over their tools), each
// group a tbody whose first row names it in the table's own columns, so every group reads across the whole width and the
// groups compare with each other row by row, instead of standing in tiles; a closed group's rows stay in the table out of
// sight (GroupRows), so the columns do not move when it opens. (happy-dom lays nothing out: the rules are
// pinned in kit.css, how they look is measured in a browser.)
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { GroupHead, GroupRows, Table, Td, Tr } from "../../../src/kit";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");

function Groups() {
  const [open, setOpen] = useState(false);
  return (
    <Table head={["", "name", "description"]}>
      <tbody>
        <Tr group>
          <Td />
          <Td>
            <GroupHead open={open} onToggle={setOpen}>
              monitoring
            </GroupHead>
          </Td>
          <Td fill>Which hosts and services are up</Td>
        </Tr>
        <GroupRows open={open}>
          <Tr>
            <Td />
            <Td>
              <button type="button">list_hosts</button>
            </Td>
            <Td fill>the hosts</Td>
          </Tr>
        </GroupRows>
      </tbody>
      <tbody>
        <Tr group>
          <Td />
          <Td>
            <GroupHead>idle</GroupHead>
          </Td>
          <Td fill>Nothing uses it yet</Td>
        </Tr>
      </tbody>
    </Table>
  );
}

describe("group rows", () => {
  it("a group row names its group in a heading, in the table's own columns", () => {
    render(<Groups />);
    const heading = screen.getByRole("heading", { level: 3, name: "monitoring" });
    expect(heading).toHaveClass("fd-group-head");
    const row = heading.closest("tr")!;
    expect(row).toHaveClass("fd-group");
    expect(row.cells).toHaveLength(3);
    expect(row.cells[2]).toHaveClass("fd-fill");
    expect(row.parentElement!.tagName).toBe("TBODY");
  });

  it("with onToggle the name is the button that opens and closes the group's rows", () => {
    render(<Groups />);
    const toggle = screen.getByRole("button", { name: "monitoring" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "list_hosts" })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const row = screen.getByRole("button", { name: "list_hosts" }).closest("tr")!;
    expect(row).not.toHaveClass("fd-group");
    expect(row).not.toHaveClass("fd-folded");
    expect(row).not.toHaveAttribute("aria-hidden");
    expect(row).not.toHaveAttribute("inert");
    fireEvent.click(toggle);
    expect(screen.queryByRole("button", { name: "list_hosts" })).toBeNull();
  });

  it("a closed group's rows stay in the table out of sight, reached by no reader or key, so its columns keep their widths", () => {
    render(<Groups />);
    const row = screen.getByText("list_hosts").closest("tr")!;
    expect(row.parentElement!.tagName).toBe("TBODY");
    expect(row).toHaveClass("fd-folded");
    expect(row).toHaveAttribute("aria-hidden", "true");
    expect(row).toHaveAttribute("inert");
    // the table counts them in its columns (collapse, not none); where a row is a grid of its own it is not drawn at all
    expect(kit).toContain(".fd-table tr.fd-folded { visibility: collapse; }");
    expect(kit).toContain(".fd-table-stack tr.fd-folded { display: none; }");
    expect(kit).toContain('.fd-table-wrap[data-crowded="line"] > .fd-table tbody > tr.fd-folded { display: none; }');
    expect(readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8")).toContain(
      "The group's rows go in `GroupRows open`: closed, they stay in the table out of sight",
    );
  });

  it("linked: a name that holds links stands after the button, which is the chevron alone and named by the name", () => {
    let opened: boolean | undefined;
    render(
      <GroupHead open onToggle={(o) => (opened = o)} linked>
        <a href="#/logs/llm?server=rig">rig</a> · <a href="#/logs/llm?server=rig&model=m">m</a>
      </GroupHead>,
    );
    const toggle = screen.getByRole("button", { name: "rig · m" });
    // a link in a button is not valid HTML and a reader cannot reach it: none stands in the button
    expect(toggle.querySelector("a")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("link", { name: "rig" }).closest("button")).toBeNull();
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("rig · m");
    fireEvent.click(toggle);
    expect(opened).toBe(false);
    expect(kit).toContain(".fd-group-linked { display: flex; align-items: center; min-width: 0; }");
  });

  it("without onToggle a group that has nothing to open is its name alone, no button", () => {
    render(<Groups />);
    const heading = screen.getByRole("heading", { level: 3, name: "idle" });
    expect(heading.querySelector("button")).toBeNull();
    expect(heading.firstElementChild).toHaveClass("fd-group-name");
    expect(screen.getByText("Nothing uses it yet")).toBeVisible();
  });

  it("stands on the raised ground under a strong rule, its name in a card title's type, and spans the row where the table stacks", () => {
    expect(kit).toContain(".fd-table tr.fd-group td { background: var(--raised); border-top: 2px solid var(--line-strong); }");
    // stacked, the rule is the row's (one band), not each cell's
    expect(kit).toMatch(/\.fd-table-stack tr\.fd-group \{[^}]*border-top: 2px solid var\(--line-strong\);/);
    expect(kit).toContain(".fd-table-stack tr.fd-group td { background: none; border-top: 0; }");
    expect(readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8")).toContain("A group row has a band and a strong rule over it");
    expect(kit).toContain(".fd-group-head { margin: 0; font: 600 1rem/1.4 var(--font-sans); }");
    expect(kit).toContain(".fd-group-name { display: inline-flex; align-items: center; min-height: var(--control); }");
    expect(kit).toMatch(/\.fd-table-stack tr\.fd-group td \{ grid-column: 1 \/ -1;/);
    // stacked, a group row's cells carry no column names, but a group row of facts (Tr group facts) does
    expect(kit).toContain(".fd-table-stack tr.fd-group:not(.fd-group-facts) td::before { content: none; }");
  });

  it("stands a group row of facts as a record where the table stacks: its name on a line of its own, each fact under its column's name", () => {
    render(
      <Table stack head={["model", "calls"]}>
        <tbody>
          <Tr group facts>
            <Td>
              <GroupHead>test-main</GroupHead>
            </Td>
            <Td right>14</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByText("test-main").closest("tr")!.className).toBe("fd-group fd-group-facts");
    expect(kit).toContain(".fd-table-stack tr.fd-group.fd-group-facts { display: flex; }");
    expect(kit).toContain(".fd-table-stack tr.fd-group.fd-group-facts > td:first-child { flex: 1 1 100%; }");
    expect(kit).toContain(".fd-table-stack tr.fd-group.fd-group-facts > td:first-child::before { content: none; }");
    expect(readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8")).toContain("is `Tr group facts`");
  });

  it("marks a row of facts only where it is a group row", () => {
    render(
      <Table head={["model"]}>
        <tbody>
          <Tr facts>
            <Td>plain</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByText("plain").closest("tr")!.className).toBe("");
  });
});
