// The layout system (src/kit/README.md, "Layout system"): the columns of a page, the assist column, the overview grid,
// the measures every screen keeps, the roles of table columns, the page head, the bottom bar, the type floor and contrast.
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AssistSlot, Button, Cols, Column, Field, Input, KeyValue, Overview, Pane, Panel, Table, Td, Text, Tr } from "../../../src/kit";

const read = (file: string) => readFileSync(resolve(process.cwd(), "src/kit", file), "utf8");
const tokens = read("tokens.css");
const kit = read("kit.css");
// the width classes Cols stands its columns side by side from, with the width of main each starts at: "m" where the
// narrowest lead and an assist fit (61rem), then L, XL and XXL
const CLASSES = [["m", "61rem"], ["l", "1024px"], ["xl", "1440px"], ["xxl", "2240px"]] as const;

describe("Cols", () => {
  it.each(["m", "l", "xl", "xxl"] as const)("stands its columns side by side from the width class %s", (from) => {
    const { container } = render(
      <Cols from={from}>
        <Panel title="lead">a</Panel>
        <Panel title="beside">b</Panel>
      </Cols>,
    );
    const cols = container.firstElementChild!;
    expect(cols.className).toBe(`fd-cols fd-cols-${from}`);
    expect([...cols.children].map((c) => c.textContent)).toEqual(["leada", "besideb"]);
  });

  it("records keeps the lead at the records measure; assist makes a Cols the assist column of the one it stands in", () => {
    const { container } = render(
      <Cols from="l" records>
        <Panel title="table">rows</Panel>
        <Cols from="xxl" assist>
          <Panel title="detail">one row</Panel>
        </Cols>
      </Cols>,
    );
    const outer = container.firstElementChild!;
    expect(outer).toHaveClass("fd-cols", "fd-cols-l", "fd-cols-records");
    expect(outer).not.toHaveClass("fd-col-assist");
    expect(outer.lastElementChild).toHaveClass("fd-cols", "fd-cols-xxl", "fd-col-assist");
    expect(outer.lastElementChild).not.toHaveClass("fd-cols-records");
  });

  it("a records table starts from its whole measure in every width class, so its detail takes only the rest", () => {
    // a room split evenly (the table from 36rem, its detail from 24rem) left the audit log 674px of the 700 it needs at 1440
    const lead = "&.fd-cols-records > :first-child { flex: 1 1 var(--records-lead); max-width: var(--records-lead); }";
    expect(kit.split(lead)).toHaveLength(5);
    expect(kit).not.toContain("flex: 1 1 var(--records-lead-min)");
  });

  it('records "wide" is a records page whose table takes the room of a table and its detail, the page as wide', () => {
    const { container } = render(
      <Cols from="l" records="wide">
        <Panel title="jobs">rows</Panel>
      </Cols>,
    );
    expect(container.firstElementChild).toHaveClass("fd-cols", "fd-cols-l", "fd-cols-records", "fd-cols-records-wide");
    const whole = "calc(var(--records-lead) + var(--space-4) + var(--assist-max))";
    expect(kit).toContain(`.fd-cols-records-wide > * { max-width: ${whole}; }`);
    expect(kit.split(`&.fd-cols-records-wide > :first-child { max-width: ${whole}; }`)).toHaveLength(5);
    expect(kit).toContain(`.fd-main:has(> .fd-cols-records-wide) > * { --page-max: ${whole}; }`);
  });
});

describe("Pane assist", () => {
  it("marks the pane as the assist column, and a pane without it is not", () => {
    render(
      <Cols from="l">
        <Pane label="Script">editor</Pane>
        <Pane assist label="Write with AI">
          help
        </Pane>
      </Cols>,
    );
    expect(screen.getByRole("region", { name: "Write with AI" })).toHaveClass("fd-pane", "fd-col-assist");
    expect(screen.getByRole("region", { name: "Write with AI" })).not.toHaveClass("fd-col-beside");
    expect(screen.getByRole("region", { name: "Script" })).not.toHaveClass("fd-col-assist");
  });

  it('"beside" is an assist column that is shown only while it stands beside the lead, never under it', () => {
    render(
      <Cols from="xl">
        <Pane label="Conversation">thread</Pane>
        <Pane assist="beside" label="Context">
          facts
        </Pane>
      </Cols>,
    );
    expect(screen.getByRole("region", { name: "Context" })).toHaveClass("fd-pane", "fd-col-assist", "fd-col-beside");
    for (const [from, w] of CLASSES)
      expect(kit).toMatch(new RegExp(`@container fd-main \\(width < ${w}\\) \\{ \\.fd-cols-${from} > \\.fd-col-beside \\{ display: none; \\} \\}`));
  });

  it("a thread at the head of its columns fills their height, its own body the page's timeline", () => {
    expect(kit).toMatch(/\.fd-cols:has\(> \.fd-pane-thread:first-child\) \{ overflow: visible; scroll-timeline: none; \}/);
    expect(kit).toMatch(/\.fd-cols > \.fd-pane-thread:first-child \{ flex: 1 1 0; min-height: 0; \}/);
    expect(kit).toMatch(/\.fd-cols > \.fd-pane-thread:first-child > \.fd-pane-scroll \{ scroll-timeline: --fd-page block; \}/);
  });
});

describe("AssistSlot", () => {
  it("marks where the assist column goes while the columns stand under each other, and shows nothing itself", () => {
    const { container } = render(
      <Cols from="l">
        <Column gap={4}>
          <Panel title="Script">editor</Panel>
          <AssistSlot />
          <Panel title="Settings">fields</Panel>
        </Column>
        <Pane assist label="Write with AI">
          help
        </Pane>
      </Cols>,
    );
    const slot = container.querySelector(".fd-assist-slot")!;
    expect(slot).toHaveAttribute("aria-hidden", "true");
    expect(slot).toBeEmptyDOMElement();
    expect(slot.previousElementSibling).toHaveTextContent("Script");
    expect(slot.nextElementSibling).toHaveTextContent("Settings");
  });

  it("opens the lead into the column flow below each width class, so the assist column stands between its parts", () => {
    // a part that lends its parts has no box and so is no container: a table in it asks main about its room (container-type: normal)
    expect(kit).toMatch(/\.fd-assist-slot \{ display: none; \}/);
    // the lead itself, or a lead pane together with its body when the slot is in the body
    for (const [from, w] of CLASSES)
      expect(kit).toContain(
        `@container fd-main (width < ${w}) {
  .fd-cols-${from} > :is(:has(> .fd-assist-slot), :has(> .fd-pane-scroll > .fd-assist-slot)), .fd-cols-${from} > * > .fd-pane-scroll:has(> .fd-assist-slot) { display: contents; container-type: normal; }
  .fd-cols-${from} > :has(> .fd-assist-slot) > * { flex: none; }
}`,
      );
    expect(kit).toContain(".fd-cols > :has(> .fd-assist-slot) > .fd-assist-slot ~ *, .fd-cols > * > .fd-pane-scroll > .fd-assist-slot ~ * { order: 2; }");
    expect(kit).toContain(".fd-cols:is(:has(> * > .fd-assist-slot), :has(> * > .fd-pane-scroll > .fd-assist-slot)) > .fd-col-assist { order: 1; }");
  });

  it("may stand in the body of the lead pane, between its parts", () => {
    const { container } = render(
      <Cols from="xl">
        <Pane bare label="form">
          <Panel title="Connection">fields</Panel>
          <AssistSlot />
          <Panel title="Output">more fields</Panel>
        </Pane>
        <Pane assist label="Test connection">
          button
        </Pane>
      </Cols>,
    );
    const slot = container.querySelector(".fd-assist-slot")!;
    expect(slot.parentElement).toHaveClass("fd-pane-scroll");
    expect(slot.previousElementSibling).toHaveTextContent("Connection");
    expect(slot.nextElementSibling).toHaveTextContent("Output");
  });
});

describe("the assist column and columns inside a column", () => {
  it("is as tall as its content up to the whole height in every width class", () => {
    const hugs = [...kit.matchAll(/& > \.fd-col-assist \{[^}]*align-self: flex-start; max-height: 100%; \}/g)];
    expect(hugs).toHaveLength(4);
  });

  it("a records table in a pane of its own is as tall as its rows up to the whole height too, in every width class", () => {
    const hugs = kit.split("&.fd-cols-records > .fd-pane:first-child { align-self: flex-start; max-height: 100%; }");
    expect(hugs).toHaveLength(5);
  });

  it("a Cols from XXL inside the lead does not scroll itself, so only one of its columns is the page's timeline", () => {
    expect(kit).toMatch(/:is\(\.fd-cols-m, \.fd-cols-l, \.fd-cols-xl\) > \.fd-cols-xxl:first-child \{ overflow: visible; scroll-timeline: none; \}/);
    expect(kit).toMatch(/\.fd-cols-xxl:not\(:first-child\) > :first-child,/);
  });
});

describe("Overview", () => {
  it("is a grid of its cards, a named group when it has a label", () => {
    render(
      <Overview label="Summaries">
        <Panel title="Disk">ok</Panel>
        <Panel title="Backups">late</Panel>
      </Overview>,
    );
    const group = screen.getByRole("group", { name: "Summaries" });
    expect(group).toHaveClass("fd-overview");
    expect(group.children).toHaveLength(2);
  });

  it("has no role of its own without a label", () => {
    const { container } = render(
      <Overview>
        <Panel title="Disk">ok</Panel>
      </Overview>,
    );
    expect(container.firstElementChild).toHaveClass("fd-overview");
    expect(container.firstElementChild).not.toHaveAttribute("role");
  });

  it("gives an open card the whole row, so the table in it reads across, up to the width of a wide records table", () => {
    expect(kit).toContain(".fd-overview > .fd-card-open { grid-column: 1 / -1; max-width: calc(var(--records-lead) + var(--space-4) + var(--assist-max)); }");
  });

  it("with a wide panel wraps the cards and that panel, the panel after the cards", () => {
    const { container } = render(
      <Overview label="Summaries" wide={<Panel title="Clock">lanes</Panel>}>
        <Panel title="Disk">ok</Panel>
      </Overview>,
    );
    const wrap = container.firstElementChild as HTMLElement;
    expect(wrap).toHaveClass("fd-overview-wide");
    expect(wrap.children).toHaveLength(2);
    expect(wrap.children[0]).toBe(screen.getByRole("group", { name: "Summaries" }));
    expect(wrap.children[1]).toContainElement(screen.getByRole("heading", { name: "Clock" }));
  });

  it("with a wide panel stands the cards above it, sharing their row, and beside it from 85rem, a quarter of the place", () => {
    expect(kit).toMatch(/\.fd-overview-wide \{ display: flex; flex-direction: column;/);
    expect(kit).toContain(".fd-overview-wide > .fd-overview { grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); }");
    expect(kit).toMatch(/@container \(width >= 85rem\) \{\s*\.fd-overview-wide \{ display: grid; grid-template-columns: minmax\(22rem, 1fr\) minmax\(0, 3fr\); align-items: start; \}/);
  });
});

describe("the measures", () => {
  it.each([
    ["--measure-prose", "46rem"],
    ["--measure-control", "26rem"],
    ["--measure-number", "10rem"],
    ["--form-max", "60rem"],
    ["--assist-min", "24rem"],
    ["--assist-max", "40rem"],
    ["--records-lead", "54rem"],
    ["--band-height", "48px"],
  ])("%s is %s", (token, value) => {
    expect(tokens).toMatch(new RegExp(`${token}:\\s*${value};`));
  });

  it("asks main's width, not the window's, for the classes L, XL and XXL", () => {
    expect(kit).toMatch(/\.fd-main \{[^}]*container: fd-main \/ inline-size;/);
    for (const [from, w] of CLASSES)
      expect(kit).toMatch(new RegExp(`@container fd-main \\(width >= ${w}\\) \\{\\s*\\.fd-cols-${from} \\{`));
  });

  it("caps prose, help, key/value lists, controls, numbers and text boxes by themselves", () => {
    expect(kit).toMatch(/\.fd p, \.fd-field-help, \.fd-kv, \.fd-md > :is\(ul, ol, blockquote, h1, h2, h3, h4\) \{ max-width: var\(--measure-prose\); \}/);
    expect(kit).toMatch(/\.fd-input, \.fd-select \{ max-width: var\(--measure-control\); \}/);
    expect(kit).toMatch(/\.fd-input\[type="number"\] \{ max-width: var\(--measure-number\); \}/);
    expect(kit).toMatch(/\.fd-textarea \{ max-width: var\(--measure-prose\); \}/);
  });

  it("a block of code is as wide as its longest line, at least the prose measure, never wider than its place", () => {
    expect(kit).toMatch(/\.fd-code:not\(\.fd-code-inline\), \.fd-md pre \{ width: fit-content; min-width: min\(100%, var\(--measure-prose\)\); max-width: 100%; \}/);
  });

  it('Column measure="prose" keeps a column to a line of prose', () => {
    const { container } = render(
      <Column measure="prose">
        <p>a message</p>
      </Column>,
    );
    expect(container.firstElementChild).toHaveClass("fd-col", "fd-measure-prose");
    expect(kit).toMatch(/\.fd-measure-prose \{ max-width: var\(--measure-prose\); \}/);
  });
});

describe("table columns by role", () => {
  it("gives a column of a role its class, and a column without one none", () => {
    render(
      <Table
        head={[
          { label: "when", role: "time" },
          { label: "state", role: "status" },
          { label: "job", role: "source" },
          { label: "tokens", role: "number" },
          "message",
          { label: "note", wrap: true },
        ]}
      >
        <tbody>
          <Tr>
            <Td>12:00</Td>
            <Td>ok</Td>
            <Td>disk</Td>
            <Td right>1,204</Td>
            <Td>fine</Td>
            <Td>-</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    const heads = screen.getAllByRole("columnheader");
    expect(heads.map((th) => th.getAttribute("class"))).toEqual(["fd-th-time", "fd-th-status", "fd-th-source", "fd-th-number", null, "fd-th-wrap"]);
  });

  it.each([
    ["time", "width: 8\\.5rem;"],
    ["status", "width: 8rem;"],
    ["number", "width: var\\(--measure-number\\); text-align: right;"],
  ])("a %s column keeps one width on every table", (role, rule) => {
    expect(kit).toMatch(new RegExp(`\\.fd-table th\\.fd-th-${role} \\{ ${rule} \\}`));
  });

  it("a source column asks for 14rem of room (it has it in a table place of 900px and more) and takes its share of spare room", () => {
    expect(kit).toContain(".fd-table th.fd-th-source { --fd-th-room: 14rem; }");
    expect(kit).toContain("@container (width >= 900px) { .fd-table th { min-width: var(--fd-th-room, 0); } }");
    expect(kit).not.toMatch(/\.fd-table th\.fd-th-source \{ (min-)?width/);
  });

  it("a Column of panels in Cols is the place its tables ask about, so a sticky table's room follows the column, not main", () => {
    expect(kit).toContain(".fd-cols > .fd-col { container-type: inline-size; }");
  });

  it("names and titles in a table break between words only, never a letter a line", () => {
    expect(kit).toContain(".fd-table .fd-entity-link.fd-name { overflow-wrap: break-word; }");
    expect(kit).toContain(".fd-table .fd-title-link { overflow-wrap: break-word; }");
  });

  it("a stacked row names up to twelve cells, so a table of ten columns stacks on a phone too", () => {
    const { container } = render(
      <Table head={Array.from({ length: 12 }, (_, i) => `column ${i + 1}`)} stack>
        <tbody />
      </Table>,
    );
    const table = container.querySelector("table") as HTMLElement;
    for (let n = 1; n <= 12; n++) {
      expect(table.style.getPropertyValue(`--fd-l${n}`)).toBe(`"column ${n}"`);
      expect(kit).toContain(`.fd-table-stack td:nth-child(${n})::before { content: var(--fd-l${n}, none); }`);
    }
  });

  it("a fit table is as wide as its columns, not its place; a table without it fills its place", () => {
    const { container } = render(
      <>
        <Table fit head={["", "Run #1", "Run #2"]}>
          <tbody />
        </Table>
        <Table head={["name"]}>
          <tbody />
        </Table>
      </>,
    );
    const [fit, plain] = [...container.querySelectorAll("table")];
    expect(fit).toHaveClass("fd-table", "fd-table-fit");
    expect(plain).not.toHaveClass("fd-table-fit");
    expect(kit).toContain(".fd-table { width: 100%; border-collapse: collapse; }");
    expect(kit).toContain(".fd-table.fd-table-fit { width: auto; }");
  });
});

describe("a Fold inside a Pad", () => {
  // no page holds one at the moment (the help of a new run became the assist column), so the kit's rule is checked here
  it("takes no gutter of its own on its head and body: the Pad's padding is enough", () => {
    expect(kit).toContain(".fd-panel-pad > .fd-fold > summary { padding-inline: 0; }");
    expect(kit).toContain(".fd-panel-pad > .fd-fold > .fd-fold-body { padding-inline: 0; }");
  });
});

describe("the parts of a pane's body", () => {
  // jsdom lays nothing out: the rule is checked here, the pane in the e2e layout specs (Benchmarks, new run: the help)
  it("never shrink, so a table's wrap (a scroller) does not scroll its rows on its own inside a short pane: the body scrolls", () => {
    expect(kit).toContain(":where(.fd-pane-scroll) > * { flex-shrink: 0; }");
    expect(kit).toContain(".fd-table-wrap { overflow-x: auto; }");
  });
});

describe("underlines and segmented controls", () => {
  // jsdom lays nothing out: the rules are checked here, the segmented controls' width in the e2e polish spec
  it("puts every underline clear of an underscore, as a share of each one's own type size", () => {
    expect(kit).toContain(":where(body) { text-underline-offset: 25%; }");
  });

  it("keeps a segmented control as wide as its options while they fit one row", () => {
    expect(kit).toMatch(/\.fd-seg \{ display: flex; flex-wrap: wrap; gap: 1px; width: fit-content; max-width: 100%;/);
  });
});

describe("an assist column beside its lead", () => {
  // jsdom lays nothing out: the rule is checked here, the widths in the e2e layout specs (the Workbench at 1280)
  it.each(["m", "l", "xl", "xxl"] as const)("never shrinks under its 24rem in the width class %s: the lead gives the room", (from) => {
    const block = kit.slice(kit.indexOf(`  .fd-cols-${from} {\n    flex-direction: row;`));
    expect(block.slice(0, block.indexOf("\n  }\n"))).toContain(
      "& > .fd-col-assist { flex: 1 0 var(--assist-min); max-width: var(--assist-max); align-self: flex-start; max-height: 100%; }",
    );
  });
});

describe("a line cut at its place's end (Text cut)", () => {
  it("is one line with an ellipsis, wrapping instead in a table's stacked rows", () => {
    render(<Text cut>called list_things with a long list of arguments</Text>);
    expect(screen.getByText(/called list_things/)).toHaveClass("fd-text-cut");
    expect(kit).toContain(".fd-text-cut { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
    expect(kit).toContain(".fd-table-stack .fd-text-cut { overflow: visible; white-space: normal; overflow-wrap: anywhere; }");
  });

  it("is plain text without it", () => {
    render(<Text>a few words</Text>);
    expect(screen.getByText("a few words")).not.toHaveClass("fd-text-cut");
  });
});

describe("a label over its control (Field over)", () => {
  it("marks a field and a group of controls, and a field without it stays a form row", () => {
    render(
      <>
        <Field label="http://llm.test:11434/v1 · Main model" group over>
          <Button onClick={() => {}}>pick</Button>
        </Field>
        <Field label="address" over>
          <Input defaultValue="" />
        </Field>
        <Field label="name">
          <Input defaultValue="" />
        </Field>
      </>,
    );
    expect(screen.getByRole("group", { name: "http://llm.test:11434/v1 · Main model" })).toHaveClass("fd-field", "fd-field-over");
    expect(screen.getByLabelText("address").closest(".fd-field")).toHaveClass("fd-field-over");
    expect(screen.getByLabelText("name").closest(".fd-field")).not.toHaveClass("fd-field-over");
    // from 36rem a form's fields are label | control rows; an over field keeps its label over the control there
    expect(kit).toContain(".fd-form-cols .fd-field.fd-field-over:not(.fd-form .fd-field) { display: flex; }");
  });
});

describe("a field's help", () => {
  it("stands under its control at every width, starting where the control starts, never in a column of its own", () => {
    // one query for form rows (36rem); no wider one moves the help beside the control
    expect(kit.match(/@container fd-fields \(width >= [\d.]+rem\)/g)).toEqual(["@container fd-fields (width >= 36rem)"]);
    expect(kit).not.toMatch(/\.fd-field-help \{[^}]*grid-column: 3/);
    expect(kit).toContain(".fd-form-cols .fd-field:not(.fd-form .fd-field) > :is(.fd-field-help, .fd-field-error) { grid-column: 2 / -1; }");
  });
});

describe("the page head and the notice", () => {
  it("keep their text to the prose measure; the head's buttons stand at the page's right edge, the notice's right after its text", () => {
    expect(kit).toMatch(/\.fd-head \{[^}]*justify-content: space-between;/);
    expect(kit).toMatch(/\.fd-head-text \{[^}]*max-width: var\(--measure-prose\);/);
    expect(kit).toMatch(/\.fd-notice \{[^}]*justify-content: flex-start;/);
    expect(kit).toMatch(/\.fd-notice-text \{[^}]*max-width: var\(--measure-prose\);/);
  });

  it("a phone's title shrinks to its line and wraps there, never standing past the left edge", () => {
    expect(kit).toContain(".fd-head:has(> .fd-head-text > :is(.fd-head-note, .fd-head-over)) h1 { order: 1; flex: 1 1 auto; min-width: 0; }");
    expect(kit).toMatch(/\.fd-head h1 \{[^}]*overflow-wrap: break-word;/);
  });
});

describe("the bottom bar", () => {
  it("shows four whole items (three at 360px or less) and comes to rest on an item's edge", () => {
    expect(kit).toMatch(/\.fd-bottom \{[^}]*grid-auto-columns: minmax\(calc\(100% \/ 4\), max-content\);[^}]*scroll-snap-type: x mandatory;/);
    expect(kit).toMatch(/\.fd-bottom-item \{ scroll-snap-align: start;/);
    expect(kit).toMatch(/@media \(max-width: 22\.5em\) \{ \.fd-bottom \{ grid-auto-columns: minmax\(calc\(100% \/ 3\), max-content\); \} \}/);
  });
});

describe("contrast", () => {
  it("draws a button or a field that cannot be used plainly in the dim colour, never see-through", () => {
    render(
      <Button disabled onClick={() => {}}>
        run
      </Button>,
    );
    expect(screen.getByRole("button", { name: "run" })).toBeDisabled();
    expect(kit).toMatch(/\.fd-btn\[disabled\], \.fd-btn\[aria-disabled="true"\] \{ border-style: dashed;[^}]*color: var\(--dim\);/);
    expect(kit).toMatch(/\.fd-input:disabled, \.fd-select:disabled, \.fd-textarea:disabled \{ border-style: dashed;[^}]*color: var\(--dim\);/);
    expect(kit).not.toMatch(/\.fd-btn[^{,]*\[disabled\][^{]*\{[^}]*opacity/);
    expect(kit).not.toMatch(/\.fd-(input|select|textarea):disabled[^{]*\{[^}]*opacity/);
  });
});

describe("the type floor", () => {
  // every rem size a rule sets: font-size, the size in a font shorthand (not its line height), a clamp's least size
  const sizes = (css: string) =>
    [
      ...[...css.matchAll(/font-size:\s*([\d.]+)rem/g)].map((m) => m[1]),
      ...[...css.matchAll(/font:\s*(?:\d{3}\s+)?(?:clamp\()?([\d.]+)rem/g)].map((m) => m[1]),
    ].map(Number);

  it.each([
    ["kit.css", kit],
    ["tokens.css", tokens],
  ])("%s sets no text under 0.875rem (14px)", (_, css) => {
    const found = sizes(css);
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter((size) => size < 0.875)).toEqual([]);
  });
});

describe("prose that wraps", () => {
  it("never leaves one short word alone on a paragraph's last line, and asks it only of prose, help and values", () => {
    expect(kit).toContain(".fd p, .fd-field-help, .fd-kv dd, .fd-md li { text-wrap: pretty; }");
    // not on every element: it costs layout time
    expect(kit).not.toMatch(/\*\s*\{[^}]*text-wrap/);
  });
});

describe("a list of names and values", () => {
  it("stands each name over its value in a narrow place (a records detail, a phone), the pairs apart", () => {
    expect(kit).toMatch(/@container fd-kv \(width < 26rem\) \{\s*\.fd-kv \{ grid-template-columns: minmax\(0, 1fr\); gap: 0; \}\s*\.fd-kv dd \+ dt \{ margin-top: var\(--space-3\); \}/);
  });
  it("asks the width of its own box, not of the main area around it (an unnamed query asks the nearest container)", () => {
    expect(kit).toContain(".fd-kv-box { container: fd-kv / inline-size; min-width: 0; }");
    expect(kit).not.toMatch(/@container \(width < 26rem\)/);
    const { container } = render(<KeyValue items={[["model", "qwen3"], ["endpoint", "http://gpu-box:8080/v1"]]} />);
    const box = container.firstElementChild as HTMLElement;
    expect(box.className).toBe("fd-kv-box");
    expect(box.firstElementChild?.tagName).toBe("DL");
    expect(box.firstElementChild?.className).toBe("fd-kv");
  });
});

describe("a panel's note", () => {
  it("puts a sentence on how to read the panel under its head in sans, apart from the mono meta beside the title", () => {
    render(<Panel title="Speed" meta="3 runs" note="tokens per second and time to the first token">rows</Panel>);
    const note = screen.getByText("tokens per second and time to the first token");
    expect(note.tagName).toBe("P");
    expect(note).toHaveClass("fd-panel-note");
    expect(note).not.toHaveClass("fd-meta");
    expect(note.closest(".fd-meta")).toBeNull();
    expect(screen.getByText("3 runs")).toHaveClass("fd-meta");
    expect(kit).toMatch(/\.fd-panel-note \{ margin: 0; padding: var\(--space-3\) var\(--space-5\) 0; color: var\(--dim\); \}/);
  });
});
