// The kit parts of the rules' third review: a field's own button on its label's line, two fields read together (FieldPair),
// an invalid code editor and the tint of a matching bracket, the status line of a page head, and a column that grows on
// the facts' line of a crowded table. (happy-dom applies no layout, so the rules are pinned in kit.css and the markup they
// hang on is checked here; how they look is measured in a browser, tests/e2e/rules-layout.fixed.spec.ts.)
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Button, Field, FieldPair, Input, PageHeader, Table, Td, Tr, type TableColumn } from "../../../src/kit";
import { CodeEditor } from "../../../src/kit/editor";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const editorSource = readFileSync(resolve(process.cwd(), "src/kit/editor.tsx"), "utf8");
const readme = readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8");
const read = (name: string) => readFileSync(resolve(process.cwd(), "src/kit", name), "utf8");

describe("Field aside", () => {
  it("stands the field's own button at the end of its label's line, so the control keeps the field's width", () => {
    render(
      <Field label="Telegram" group aside={<Button icon="remove">remove</Button>}>
        <Input aria-label="message" />
      </Field>,
    );
    const group = screen.getByRole("group", { name: "Telegram" });
    const head = group.querySelector(":scope > .fd-field-head")!;
    expect(head.firstElementChild).toHaveClass("fd-field-label");
    expect(head.firstElementChild).toHaveTextContent("Telegram");
    expect(head.lastElementChild).toBe(screen.getByRole("button", { name: "remove" }));
    // the control is under the line, not beside the button
    expect(head.nextElementSibling).toBe(screen.getByRole("textbox", { name: "message" }));
    expect(kit).toContain(".fd-field-head { min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }");
  });

  it("is left out of a field that is a label: a button inside it would join its control's name", () => {
    render(
      <Field label="Name" aside={<Button icon="remove">remove</Button>}>
        <Input />
      </Field>,
    );
    expect(screen.queryByRole("button", { name: "remove" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
  });
});

describe("FieldPair", () => {
  it("holds the two fields in one box of its own, measured by its own width", () => {
    const { container } = render(
      <FieldPair flex="1 1 0">
        <Field label="Arguments">
          <Input />
        </Field>
        <Field label="Input schema">
          <Input />
        </Field>
      </FieldPair>,
    );
    const pair = container.querySelector(".fd-pair") as HTMLElement;
    expect(pair.style.flex).toBe("1 1 0px");
    const inner = pair.querySelector(":scope > .fd-pair-in")!;
    expect([...inner.children].map((c) => c.querySelector(".fd-field-label")?.textContent)).toEqual(["Arguments", "Input schema"]);
  });

  it("kit.css: stacked under two control measures, side by side on the rows of one grid above them, the second editor as tall as the first", () => {
    expect(kit).toContain(".fd-pair { min-width: 0; container-type: inline-size; }");
    expect(kit).toContain(".fd-pair-in { display: flex; flex-direction: column; gap: var(--space-4); }");
    const wide = kit.slice(kit.indexOf("@container (width >= 52.5rem) {"));
    const block = wide.slice(0, wide.indexOf("\n}\n"));
    expect(block).toContain(".fd-pair-in { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(4, auto); gap: 0 var(--space-2); }");
    // the labels, the controls, the errors and the help each on one row of both fields: an error under one does not
    // make the other's box taller or shorter, and stands directly under its control, over the help
    expect(block).toContain(".fd-pair-in > .fd-field { grid-row: 1 / span 4; display: grid; grid-template-rows: subgrid; row-gap: 0; }");
    expect(block).toContain(".fd-pair-in > .fd-field > .fd-field-error { grid-row: 3; margin-top: 6px; }");
    expect(block).toContain(".fd-pair-in > .fd-field > .fd-field-help { grid-row: 4; margin-top: 6px; }");
    // the second's editor has no height of its own: it fills the controls' row and scrolls inside it
    expect(block).toContain(".fd-pair-in > .fd-field + .fd-field > .fd-editor { contain: size; }");
    expect(block).toContain(".fd-pair-in > .fd-field + .fd-field > .fd-editor .cm-editor { height: 100%; }");
    expect(readme).toContain("FieldPair");
  });
});

describe("CodeEditor invalid and the matching bracket", () => {
  it("invalid gives the editor the border of an invalid input and marks its text aria-invalid", async () => {
    const { container, rerender } = render(<CodeEditor value="{" label="Arguments" lang="json" invalid />);
    const text = await screen.findByRole("textbox", { name: "Arguments" });
    expect(text).toHaveAttribute("aria-invalid", "true");
    expect(container.querySelector(".fd-editor")).toHaveClass("fd-editor-invalid");
    expect(kit).toContain(".fd-editor-invalid .cm-editor { border-color: var(--crit-text); }");
    rerender(<CodeEditor value="{}" label="Arguments" lang="json" />);
    expect(await screen.findByRole("textbox", { name: "Arguments" })).not.toHaveAttribute("aria-invalid");
    expect(container.querySelector(".fd-editor")).not.toHaveClass("fd-editor-invalid");
  });

  it("tints the bracket that pairs with the one at the cursor only while the editor has the focus, as a highlight", () => {
    expect(editorSource).toContain('"&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--ok-text) 30%, transparent)" }');
    expect(editorSource).toContain('"&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "color-mix(in srgb, var(--crit-text) 30%, transparent)" }');
    // no tint and no outline of a bracket without the focus (CodeMirror's own look is set off)
    expect(editorSource).not.toMatch(/"(&\s)?\.cm-matchingBracket"/);
  });
});

describe("PageHeader status", () => {
  it("stands what the page says of its last action after the title, in the title's room on the head's line (round 4)", () => {
    render(
      <PageHeader title="Battery below half" status={<span>saved</span>}>
        <Button icon="save" variant="primary">
          save
        </Button>
      </PageHeader>,
    );
    const status = screen.getByText("saved").parentElement!;
    expect(status).toHaveClass("fd-head-status");
    // the title and the status share the title's room, the title first, before the buttons on the head's line
    const title = status.parentElement!;
    expect(title).toHaveClass("fd-head-title");
    expect(title.parentElement).toHaveClass("fd-head-line");
    expect(status.previousElementSibling).toBe(screen.getByRole("heading", { level: 1, name: "Battery below half" }));
    expect(title.nextElementSibling).toHaveClass("fd-head-actions");
    // not one of the buttons: the phone's "more actions" menu does not hold it
    expect(document.querySelector(".fd-head-acts")!.contains(status)).toBe(false);
  });

  it("has no status line without a status, and the title stands in the head's line as it did", () => {
    render(<PageHeader title="Rules" />);
    expect(document.querySelector(".fd-head-status")).toBeNull();
    expect(document.querySelector(".fd-head-title")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).parentElement).toHaveClass("fd-head-line");
  });

  it("kit.css: on the line at its end where the whole title leaves it room, else under it; at its start on a phone", () => {
    // a row of its own that wraps, the title first at its whole width: the status never cuts the title, and goes under it
    // where the two do not fit; under the buttons at every width it made the head taller at 3440 (round 4)
    expect(kit).toContain(".fd-head-title { flex: 1 1 0; max-width: 100%; display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2) var(--space-4); }");
    expect(kit).toContain(".fd-head-title > h1 { flex: 0 1 auto; }");
    // beside the buttons it shares their top and their height, its text in their middle (v0.22.0: centred in the title's line it
    // stood about 4px over the buttons' middle; the drawn check is e2e head-status.fixed.spec.ts)
    expect(kit).toContain(".fd-head-status { align-self: flex-start; min-height: var(--control); align-items: center; min-width: 0; margin-left: auto; display: flex; justify-content: flex-end; text-align: end; overflow-wrap: anywhere; }");
    expect(kit).not.toMatch(/\.fd-head-status \{[^}]*margin-top/);
    const phone = kit.slice(kit.lastIndexOf("@media (max-width: 760px) {", kit.indexOf(".fd-head h1 { font-size: 1.125rem; }")));
    const block = phone.slice(0, phone.indexOf("\n}\n"));
    expect(block).toContain(".fd-head-status { margin-left: 0; min-height: 0; justify-content: flex-start; text-align: start; }");
    expect(block).toContain(".fd-head-line, .fd-head-title { column-gap: var(--space-3); }");
  });
});

describe("Table grow on the facts' line of a crowded table", () => {
  const head: TableColumn[] = [
    { label: "on", room: "4rem" },
    { label: "rule", role: "source", room: "16rem", grow: true },
    { label: "check", role: "source" },
    { label: "when" },
  ];
  const table = (columns: TableColumn[]) =>
    render(
      <Table head={columns}>
        <tbody>
          <Tr>
            <Td>yes</Td>
            <Td>Battery below half</Td>
            <Td>Battery</Td>
            <Td fill>the battery is under 50 %</Td>
          </Tr>
        </tbody>
      </Table>,
    ).container.querySelector("table") as HTMLElement;

  it("lists its columns' rooms for the measure where a column grows", () => {
    expect(table(head).dataset.rooms).toBe("4 16 14 8");
  });

  it("lists none where no column grows", () => {
    expect(table(head.map((c) => (typeof c === "string" ? c : { ...c, grow: false }))).dataset.rooms).toBeUndefined();
  });

  it("gives the growing column the rest of the facts' line and the others their rooms (Table sets them, kit.css reads them)", () => {
    const t = table(head);
    // the facts are every column but the text (Td fill): on, rule, check
    expect(t.style.getPropertyValue("--fd-facts")).toBe("3");
    expect(t.style.getPropertyValue("--fd-line-cols")).toBe("auto minmax(min-content, 1fr) auto 0px");
    expect(t.style.getPropertyValue("--fd-line-rooms")).toBe("34rem");
    const other = table(head.map((c) => (typeof c === "string" ? c : { ...c, grow: false })));
    expect(other.style.getPropertyValue("--fd-line-cols")).toBe("");
    expect(other.style.getPropertyValue("--fd-line-rooms")).toBe("");
    expect(kit).toContain('.fd-table-wrap[data-crowded="line"] > .fd-table { display: grid; grid-template-columns: var(--fd-line-cols, repeat(var(--fd-facts, 1), auto) minmax(0, 1fr)); }');
    expect(kit).toContain('.fd-table-wrap[data-crowded="line"] > .fd-table th { --fd-rooms: var(--fd-line-rooms, 100000vw); grid-row: 1; width: auto; white-space: normal; }');
  });
});

describe("Field error under its control", () => {
  it("stands the error directly under the control and the help under the error", () => {
    render(
      <Field label="command" help={"Runs on the host.\nIts output goes into the run."} error="a command">
        <Input aria-label="command" invalid />
      </Field>,
    );
    const control = screen.getByRole("textbox", { name: "command" });
    // under a help of a few lines (a host command's) the error stood a paragraph away from what it is about
    expect(control.nextElementSibling).toHaveClass("fd-field-error");
    expect(control.nextElementSibling).toHaveTextContent("a command");
    expect(control.nextElementSibling!.nextElementSibling).toHaveClass("fd-field-help");
    expect(readme).toContain("its `error` directly under its control, its `help` under that");
  });
});

describe("Table stack over", () => {
  const head: TableColumn[] = ["rule", "check", "when", "then"];
  const wrap = (stack: boolean | "over") =>
    render(
      <Table head={head} stack={stack}>
        <tbody>
          <Tr>
            <Td>Disk full</Td>
            <Td>Disk usage</Td>
            <Td fill>used above 90 %</Td>
            <Td fill>Telegram</Td>
          </Tr>
        </tbody>
      </Table>,
    ).container.querySelector(".fd-table-wrap") as HTMLElement;

  it("marks the place of a table that stacks only where it is wider than its place", () => {
    const over = wrap("over");
    expect(over).toHaveAttribute("data-stack-over");
    // its rows can still stack: a phone narrower than the table
    expect(over.querySelector("table")).toHaveClass("fd-table-stack");
  });

  it("leaves a table that stacks under 640px unmarked", () => {
    expect(wrap(true)).not.toHaveAttribute("data-stack-over");
  });

  it("kit.css: a place under 640px stacks every table but one that stacks only where it must; a table Table measures too wide stacks anyway", () => {
    expect(kit).toContain(".fd-table-wrap { container-type: inline-size; --fd-stacked: 0; --fd-stack-over: 0; }");
    expect(kit).toContain(".fd-table-wrap[data-stack-over] { --fd-stack-over: 1; }");
    // the stacking asks what it asked before stack "over"; a block after each undoes it for such a table
    expect(kit.split("@container (width < 640px) or style(--fd-stacked: 1) {").length - 1).toBe(4);
    expect(kit.split("@container (width < 640px) and style(--fd-stack-over: 1) and (not style(--fd-stacked: 1)) {").length - 1).toBe(3);
    expect(read("index.tsx")).toContain('} else if (stacksOver && over()) {');
    expect(readme).toContain('`stack="over"`');
  });

  it("kit.css: a browser without style queries reads the kit as before stack \"over\": only the stacking asks about style beside a size with `or`", () => {
    // Firefox before 151 reads a style() as unknown, Chromium and WebKit read a query with a function they do not know as
    // false: a query that asks "under 640px, or" a style() stacks every table in the one and none in the other, as before;
    // any other that asks about style adds to it, and such a browser never applies it
    const asked = [...new Set([...kit.matchAll(/@container ([^{]*style\([^{]*)\{/g)].map((m) => m[1].trim()))].sort();
    expect(asked).toEqual(
      [
        "(width < 640px) or style(--fd-stacked: 1)",
        "(width < 640px) and style(--fd-stack-over: 1)",
        "(width < 640px) and style(--fd-stack-over: 1) and (not style(--fd-stacked: 1))",
      ].sort(),
    );
    expect(readme).toContain("A browser without style queries");
  });

  it("kit.css: two lines a row under 640px are the rules of 640px or more again, the same ones, in a block of their own", () => {
    // "640px or more" is asked alone, as before stack "over": a query that also asked about style would be false as a whole
    // in Chromium and WebKit without style queries, and they would lose two lines a row at 640px and more
    const rules = (at: number) =>
      kit
        .slice(kit.indexOf("{\n", at) + 2, kit.indexOf("\n}\n", at))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const copies = [...kit.matchAll(/^@container \(width < 640px\) and style\(--fd-stack-over: 1\) \{$/gm)].map((m) => m.index);
    expect(copies).toHaveLength(2);
    for (const at of copies) {
      const before = kit.lastIndexOf("\n@container (width >= 640px) {\n", at) + 1;
      // the block of 640px or more ends right before the copy, but for comments
      expect(kit.slice(kit.indexOf("\n}\n", before) + 3, at).replace(/\/\*[\s\S]*?\*\//g, "").trim()).toBe("");
      expect(rules(at)).toEqual(rules(before));
      expect(rules(at).length).toBeGreaterThan(0);
      expect(rules(at).every((line) => line.includes('[data-crowded="line"]'))).toBe(true);
    }
  });

  it("kit.css: under 640px it stands two lines a row, as a crowded row of 640px or more does: a place there holds no text beside the facts", () => {
    // in a column of the chat at 1280 its four columns shared 535px, and a command of two lines broke word by word in 117px
    expect(read("index.tsx")).toContain('} else if (stacksOver && text.size > 0) {');
    const at = kit.indexOf("@container (width < 640px) and style(--fd-stack-over: 1) {\n");
    expect(at).toBeGreaterThan(-1);
    const block = kit.slice(at, kit.indexOf("\n}\n", at));
    expect(block).toContain('.fd-table-wrap[data-crowded="line"] > .fd-table { display: grid;');
    expect(block).toContain('.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill { grid-row: 2; grid-column: 1 / -1;');
    // the one-line rules stay in the place of 640px or more alone
    expect(block).not.toContain("--fd-one-line");
    expect(readme).toContain("under 640px it stands two lines a row");
  });
});
