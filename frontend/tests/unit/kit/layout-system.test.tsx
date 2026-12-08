// The layout system (src/kit/README.md, "Layout system"): the columns of a page, the assist column, the overview grid,
// the measures every screen keeps, the roles of table columns, the page head, the bottom bar, the type floor and contrast.
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AssistSlot, Button, Cells, Cols, Column, Counter, Counters, Field, Hero, Input, Joined, KeyValue, Meta, Overview, PageHeader, Pane, Panel, Parts, partsText, roomsOf, Stamp, Table, Td, Text, Tr } from "../../../src/kit";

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
    const lead = "&.fd-cols-records > :first-child { flex: 1 1 var(--records-lead); max-width: min(100%, var(--records-lead)); }";
    expect(kit.split(lead)).toHaveLength(5);
    expect(kit).not.toContain("flex: 1 1 var(--records-lead-min)");
  });

  it("a records column never outgrows the Cols: the measure is capped at 100%, so a Pane fit's least width cannot widen the page", () => {
    // the measure came later than .fd-pane-fit's own cap (max-width: 100%) and won: the comparison's table (697px at least)
    // then widened the page past a phone's and a tablet's window
    expect(kit).toContain(".fd-cols-records > * { max-width: min(100%, var(--records-lead)); }");
    expect(kit).not.toMatch(/max-width: var\(--records-lead\);/);
    // the one uncapped use is an open card of the dashboard, inside a grid track that already holds it
    expect(kit.split("max-width: calc(var(--records-lead) + var(--space-4) + var(--assist-max));")).toHaveLength(2);
  });

  it('records "wide" is a records page whose table takes the room of a table and its detail, the page as wide', () => {
    const { container } = render(
      <Cols from="l" records="wide">
        <Panel title="jobs">rows</Panel>
      </Cols>,
    );
    expect(container.firstElementChild).toHaveClass("fd-cols", "fd-cols-l", "fd-cols-records", "fd-cols-records-wide");
    const whole = "calc(var(--records-lead) + var(--space-4) + var(--assist-max))";
    expect(kit).toContain(`.fd-cols-records-wide > * { max-width: min(100%, ${whole}); }`);
    expect(kit.split(`&.fd-cols-records-wide > :first-child { max-width: min(100%, ${whole}); }`)).toHaveLength(5);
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

  it("a pane of its own (a records table, a short form) is as tall as its content up to the whole height too, in every width class; a thread fills it", () => {
    const hugs = kit.split("& > .fd-pane:not(.fd-pane-thread) { align-self: flex-start; max-height: 100%; }");
    expect(hugs).toHaveLength(5);
  });

  it("a Pane fit is as wide as its widest table, never wider than its place, and does not grow in the columns", () => {
    expect(kit).toContain(".fd-pane-fit { width: fit-content; max-width: 100%; }");
    expect(kit).toContain(".fd-pane-fit .fd-table-fit { width: 100%; }");
    // a table's wrap is the container of its stacked layout, which would give the wrap no width of its own: in a fit pane it is
    // no container, so the widest table sizes the pane (a comparison scrolls sideways and never stacks)
    expect(kit).toContain(".fd-table-wrap { container-type: inline-size;");
    expect(kit).toContain(".fd-pane-fit .fd-table-wrap { container-type: normal; }");
    expect(kit.indexOf(".fd-pane-fit .fd-table-wrap {")).toBeGreaterThan(kit.indexOf(".fd-table-wrap { container-type: inline-size;"));
    // once in each width class; the lead of a records Cols (the comparison's place) does not grow either
    expect(kit.split("& > .fd-pane-fit, &.fd-cols-records > .fd-pane-fit:first-child { flex: 0 1 auto; }")).toHaveLength(5);
    const { container } = render(
      <Pane bare fit label="Comparison">
        <Panel title="a">b</Panel>
      </Pane>,
    );
    expect(container.querySelector(".fd-pane")).toHaveClass("fd-pane-fit");
    const plain = render(<Pane label="list">x</Pane>);
    expect(plain.container.querySelector(".fd-pane")).not.toHaveClass("fd-pane-fit");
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

  describe("even rows", () => {
    // jsdom lays nothing out: the Overview is given a width, its gap is 0 there, so 22rem (352px) cards fit width / 352 times
    const sized = (width: number) => {
      const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!;
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("fd-overview") ? width : 0;
        },
      });
      return () => Object.defineProperty(HTMLElement.prototype, "clientWidth", was);
    };
    const cards = (n: number) => Array.from({ length: n }, (_, i) => <Panel key={i} title={`card ${i}`}>x</Panel>);

    it.each([
      // [width, cards, columns]: 3 fit in 1172px (the main of a 1440 window)
      [1172, 4, "2"],
      [1172, 5, "3"],
      [1172, 7, "3"],
      [1500, 5, "3"],
      [3172, 9, "5"],
    ])("in %ipx stands %i cards in %s even columns, each an even share of the row", (width, n, cols) => {
      const restore = sized(width);
      try {
        render(<Overview label="Domains">{cards(n)}</Overview>);
        const group = screen.getByRole("group", { name: "Domains" });
        expect(group).toHaveAttribute("data-cols", cols);
        expect(group.style.getPropertyValue("--overview-cols")).toBe(cols);
      } finally {
        restore();
      }
    });

    it.each([
      [1172, 3],
      [1500, 4],
      [3172, 8],
    ])("in %ipx leaves %i cards (one row) to the grid's own columns, so a card does not grow to fill the row", (width, n) => {
      const restore = sized(width);
      try {
        render(<Overview label="Domains">{cards(n)}</Overview>);
        const group = screen.getByRole("group", { name: "Domains" });
        expect(group).not.toHaveAttribute("data-cols");
        expect(group.style.getPropertyValue("--overview-cols")).toBe("");
      } finally {
        restore();
      }
    });

    it("does not count an open card, which takes a whole row of its own", () => {
      const restore = sized(1172);
      try {
        render(
          <Overview label="Domains">
            {cards(3)}
            <div className="fd-card-open">open</div>
          </Overview>,
        );
        expect(screen.getByRole("group", { name: "Domains" })).not.toHaveAttribute("data-cols");
      } finally {
        restore();
      }
    });

    it("sets nothing while the box is not measured", () => {
      render(<Overview label="Domains">{cards(6)}</Overview>);
      expect(screen.getByRole("group", { name: "Domains" })).not.toHaveAttribute("data-cols");
    });

    it("its columns, after the wide Overview's rules, hold there too", () => {
      const rule = ".fd-overview[data-cols] { grid-template-columns: repeat(var(--overview-cols), minmax(0, 1fr)); }";
      expect(kit).toContain(rule);
      expect(kit.indexOf(rule)).toBeGreaterThan(kit.indexOf(".fd-overview-wide > .fd-overview {"));
    });
  });

  it("makes the cards of a row one height: a closed card's head and a summary's hero take the room", () => {
    expect(kit).not.toMatch(/\.fd-overview \{[^}]*align-items: start/);
    expect(kit).toContain(".fd-overview > .fd-card:not(.fd-card-open) { display: flex; flex-direction: column; }");
    expect(kit).toContain(".fd-overview > .fd-card:not(.fd-card-open) > .fd-card-head { flex: 1 0 auto; }");
    expect(kit).toContain(".fd-overview > .fd-panel:has(> .fd-hero) { display: flex; flex-direction: column; }");
    expect(kit).toContain(".fd-overview > .fd-panel > .fd-hero { flex: 1 1 auto; }");
    expect(kit).toMatch(/\.fd-hero-body \{ flex: 1 1 auto;[^}]*align-content: space-between;/);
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

  it("a block of code fills its place, so blocks one under another end at one edge; a longer line scrolls sideways", () => {
    expect(kit).toContain(".fd-code:not(.fd-code-inline), .fd-md pre { width: 100%; }");
    expect(kit).not.toContain("min-width: min(100%, var(--measure-prose))");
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
    ["time", "width: 8\\.5rem; --fd-th-room: 8\\.5rem;"],
    ["status", "width: 8rem; --fd-th-room: 8rem;"],
    ["number", "width: var\\(--measure-number\\); text-align: right;"],
  ])("a %s column keeps one width on every table", (role, rule) => {
    expect(kit).toMatch(new RegExp(`\\.fd-table th\\.fd-th-${role} \\{ ${rule} \\}`));
  });

  it("a source column asks for 14rem of room and takes its share of spare room", () => {
    expect(kit).toContain(".fd-table th.fd-th-source { --fd-th-room: 14rem; }");
    expect(kit).not.toMatch(/\.fd-table th\.fd-th-source \{ (min-)?width/);
  });

  it("a column keeps its room only where its table's place holds the rooms of all its columns: one step, not a slope", () => {
    expect(kit).toContain(".fd-table th { min-width: clamp(0px, (100cqi - var(--fd-rooms, 100vw)) * 1000, var(--fd-th-room, 0px)); }");
    expect(kit).not.toContain("@container (width >= 900px) { .fd-table th");
  });

  it("a head's folded tools, opened below a wide window, stay where they are and the page scrolls past them", () => {
    const narrow = kit.slice(kit.indexOf("@media (max-width: 1023px) {\n  .fd-head-fold { display: block; }"));
    expect(narrow.slice(0, narrow.indexOf("\n}\n"))).toContain(".fd-head-sticky:has(> .fd-head-tools-folds.fd-head-tools-open) { position: static; }");
    render(<PageHeader title="MCP tools" tools={<Input aria-label="Search tools" />} fold="filters" />);
    const head = screen.getByRole("banner");
    expect(head).toHaveClass("fd-head-sticky");
    expect(head.querySelector(".fd-head-tools")).toHaveClass("fd-head-tools-folds");
    expect(head.querySelector(".fd-head-tools")).not.toHaveClass("fd-head-tools-open");
    fireEvent.click(screen.getByRole("button", { name: "filters" }));
    expect(head.querySelector(":scope > .fd-head-tools-folds.fd-head-tools-open")).not.toBeNull();
  });

  it("a column name of parts breaks between its parts where its column squeezes, never inside one", () => {
    expect(kit).toContain(".fd-table th:has(> .fd-whole) { white-space: normal; }");
    expect(kit).toContain(".fd-table th > .fd-whole { white-space: nowrap; }");
    render(
      <Table head={[{ label: "purpose · model", head: <Parts>{"purpose"}{"model"}</Parts> }, "what"]}>
        <tbody>
          <Tr>
            <Td>1</Td>
            <Td>2</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    const head = screen.getAllByRole("columnheader")[0];
    expect([...head.children].map((c) => c.className)).toEqual(["fd-whole fd-whole-more", "fd-whole"]);
  });

  it("adds up a table's rooms: a column's room, else its least width, else its role's room, else 8rem", () => {
    expect(roomsOf(["on", { label: "check", role: "source" }, { label: "schedule", room: "11rem" }, { label: "notify", room: "12rem" }, "last result", ""])).toBe(61);
    expect(roomsOf([{ label: "time", role: "time" }, { label: "state", role: "status" }, { label: "n", role: "number" }, { label: "n", role: "number", room: "14rem" }])).toBe(8.5 + 8 + 10 + 14);
    expect(roomsOf([{ label: "a", minWidth: "320px" }, { label: "b", minWidth: "12rem", room: "6rem" }, { label: "c", width: "5rem" }])).toBe(20 + 6 + 8);
    expect(roomsOf([])).toBe(0);
  });

  it("gives every table the sum of its rooms", () => {
    render(
      <Table head={[{ label: "time", role: "time" }, { label: "who", role: "source" }, "what"]}>
        <tbody>
          <Tr>
            <Td>1</Td>
            <Td>2</Td>
            <Td>3</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByRole("table").style.getPropertyValue("--fd-rooms")).toBe("30.5rem");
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

  it("a control in a stacked cell is never wider than its track, whatever width it was given", () => {
    const stacked = kit.slice(kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"));
    expect(stacked.slice(0, stacked.indexOf("\n}\n"))).toContain(".fd-table-stack td :is(.fd-input, .fd-select) { max-width: 100%; }");
  });

  it("a stacked cell of a column with line has a line of its own, before the text cells' rule, so theirs stands", () => {
    const stacked = kit.slice(kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"));
    const block = stacked.slice(0, stacked.indexOf("\n}\n"));
    for (let n = 1; n <= 12; n++) expect(block).toContain(`.fd-table-stack td:nth-child(${n}) { grid-column: var(--fd-w${n}, auto); }`);
    expect(block.indexOf(".fd-table-stack td:nth-child(12) { grid-column")).toBeLessThan(block.indexOf(".fd-table-stack td.fd-fill, .fd-table-stack td.fd-wrap"));
  });

  it("a stacked row of one track stands every cell on its own line, so a column with line (two tracks) makes no track it lacks", () => {
    // two tracks of 8rem, the row's gap (20px) and its padding (2 × 20px): 19.75rem
    const guard = kit.slice(kit.indexOf("@container (width < 19.75rem) {"));
    expect(guard.slice(0, guard.indexOf("\n}\n"))).toContain(".fd-table-stack td:nth-child(n) { grid-column: 1 / -1; }");
    // after the stacked rules, so it wins over a column's two tracks
    expect(kit.indexOf("@container (width < 19.75rem) {")).toBeGreaterThan(kit.indexOf(".fd-table-stack td:nth-child(12) { grid-column"));
  });

  it("a stacked cell with a control or a folded description has a line of its own", () => {
    const stacked = kit.slice(kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"));
    expect(stacked.slice(0, stacked.indexOf("\n}\n"))).toContain(".fd-table-stack td:has(.fd-input, .fd-select, .fd-clamp) { grid-column: 1 / -1; }");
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
    // 30%: a 1px underline stands a pixel and more under an underscore of IBM Plex Mono (test-server__check_host)
    expect(kit).toContain(":where(body) { text-underline-offset: 30%; }");
    expect(kit).toContain("a.fd-link { text-decoration: underline dotted 1px; text-underline-offset: 0.3em; }");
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

  // WCAG 2 relative luminance and contrast ratio of two #rrggbb colours
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  // the dark scheme (:root), the light one the system asks for, and the light one picked by hand (.fd-light)
  const schemes = [tokens.slice(0, tokens.indexOf("@media (prefers-color-scheme: light)")), ...tokens.split("@media (prefers-color-scheme: light)")[1].split(".fd-light {")];

  it.each(["dark", "light (system)", "light (picked)"].map((name, i) => [name, i] as const))("gives every text colour 4.5:1 or more on every surface in the %s scheme", (_, i) => {
    const token = (name: string) => schemes[i].match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1];
    for (const text of ["text", "dim", "ok-text", "warn-text", "crit-text", "info-text"]) {
      for (const surface of ["bg", "panel", "band", "raised"]) {
        expect({ text, surface, ratio: ratio(token(text), token(surface)) >= 4.5 }).toEqual({ text, surface, ratio: true });
      }
    }
  });
});

describe("a planned cell", () => {
  it("is a hollow cell with a solid outline in the text colour, in the strip and in its key, never dashed", () => {
    expect(kit).toContain(
      ".fd-cell-next { background: transparent; box-shadow: inset 0 0 0 clamp(1px, round(down, 100cqi / var(--fd-cells-n, 1) / 6, 1px), 2px) var(--text); }",
    );
    // the strip is the container its cells' width is read from: 2px on cells about 9 px wide or more, 1px on a narrower strip
    expect(kit).toContain(".fd-cells-planned { container-type: inline-size; }");
    expect(kit).toMatch(/\.fd-lamp-next \{ background: transparent; box-shadow: inset 0 0 0 2px var\(--text\); \}/);
    expect(kit).not.toMatch(/\.fd-(cell|lamp)-next \{[^}]*dashed/);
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
  it("never leaves one short word alone on a paragraph's last line, anywhere, and leaves a line that must not wrap whole", () => {
    // the style is inherited from the app's root; the wrap mode (nowrap) stays each element's own
    expect(kit).toContain(".fd { text-wrap-style: pretty; }");
    expect(kit).not.toContain(".fd p, .fd-field-help, .fd-kv dd, .fd-md li { text-wrap: pretty; }");
    // not set on every element one by one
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

describe("Parts", () => {
  it("joins the parts of a line with dots glued to the part before, each part kept whole, empty parts left out", () => {
    const { container } = render(
      <Meta>
        <Parts>
          {"ran 5m ago"}
          {false}
          {""}
          {"next in 3h"}
          {null}
          {"3 tool calls"}
        </Parts>
      </Meta>,
    );
    const parts = [...container.querySelectorAll(".fd-whole")].map((p) => p.textContent);
    expect(parts).toEqual(["ran 5m ago ·", "next in 3h ·", "3 tool calls"]);
    expect(container.textContent).toBe("ran 5m ago · next in 3h · 3 tool calls");
    // a part breaks only inside itself when it is longer than its place; the line breaks between parts
    expect(kit).toMatch(/\.fd-whole \{[^}]*display: inline-block/);
  });

  it("one part is shown alone, with no dot", () => {
    const { container } = render(<Parts>{"v9.9.9"}</Parts>);
    expect(container.textContent).toBe("v9.9.9");
  });

  it("as text, glues each dot to the part before with a no-break space and leaves empty parts out", () => {
    expect(partsText("exit code 1", null, "", false, "0.2 s", undefined, "19 B")).toBe(["exit code 1", "0.2 s", "19 B"].join(`${String.fromCharCode(0xa0)}· `));
    expect(partsText("alone")).toBe("alone");
    expect(partsText()).toBe("");
  });
});

describe("the rules of the second review", () => {
  it("the label column of a form row holds the longest label on one line (15rem), in both form-row grids", () => {
    expect(tokens).toContain("--label-col: 15rem;");
    expect(kit).not.toContain("grid-template-columns: 11rem");
    expect(kit.split("grid-template-columns: calc(var(--label-col) + var(--space-5))").length).toBeGreaterThanOrEqual(3);
    // the space after the label is the label's own, so a control and a whole-line control under it are one width while the
    // row is narrower than the label and the control's measure (no gap before an empty last column)
    expect(kit).toContain("align-items: start; gap: var(--space-1) 0; }");
    expect(kit).toContain("padding-top: calc((var(--control) - 1lh) / 2); padding-right: var(--space-5); }");
  });

  it("a text box is as tall as its text, three lines at least and 24 at most", () => {
    const at = kit.indexOf(".fd-textarea { display");
    const box = kit.slice(at, kit.indexOf("}", at));
    for (const part of ["field-sizing: content", "min-height: calc(3lh + 22px)", "max-height: calc(24lh + 22px)"]) expect(box).toContain(part);
  });

  it("a control in a band head is the small size, so it keeps clear of the band's rules", () => {
    expect(kit).toContain(".fd-panel-head :is(.fd-btn, .fd-input, .fd-select) { min-height: 32px; }");
    expect(kit).toContain(".fd-panel-head .fd-btn-icon { min-width: 32px; }");
  });

  it("every message starts at the column's start; the owner's is the framed one, at most 85%", () => {
    expect(kit).toContain(".fd-msg-you { align-self: flex-start; align-items: flex-start; max-width: 85%; }");
  });

  it("a switch that is off is framed in the dim colour", () => {
    expect(kit).toMatch(/\.fd-switch::before \{[^}]*border: 1px solid var\(--dim\)/);
  });
});

describe("Counters beside", () => {
  it("without beside is the row of counters alone", () => {
    const { container } = render(
      <Counters flush>
        <Counter value={3} label="on" />
      </Counters>,
    );
    expect(container.firstElementChild).toHaveClass("fd-counters", "fd-counters-flush");
    expect(container.querySelector(".fd-counters-band")).toBeNull();
  });

  it("puts what the counters add up to beside them in one band, the counters at their own width", () => {
    const { container } = render(
      <Counters flush beside={<Cells cells={["ok", "next"]} label="tools" />} width="100%">
        <Counter value={3} label="on" />
        <Counter value={1} label="off" />
      </Counters>,
    );
    const band = container.firstElementChild as HTMLElement;
    expect(band).toHaveClass("fd-counters-band");
    expect(band.style.width).toBe("100%");
    const [counters, beside] = [...band.children] as HTMLElement[];
    expect(counters).toHaveClass("fd-counters", "fd-counters-flush");
    expect(counters.style.width).toBe("");
    expect(counters.querySelectorAll(".fd-counter")).toHaveLength(2);
    expect(beside).toHaveClass("fd-counters-beside");
    expect(beside.querySelector(".fd-cells")).not.toBeNull();
  });

  it("wraps the strip under the counters below its 24rem, the counters then sharing the whole line", () => {
    expect(kit).toContain(".fd-counters-band { container: fd-band / inline-size; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-5) var(--space-7); }");
    expect(kit).toContain(".fd-counters-band > .fd-counters { flex: 1 1 auto; }");
    expect(kit).toContain(".fd-counters-beside { flex: 1000 1 24rem; min-width: 0; display: flex; flex-direction: column; gap: var(--space-2); }");
  });

  it("in a wide band the strip stops at the prose measure right after the counters, instead of stretching its cells", () => {
    const wide = kit.slice(kit.indexOf("@container fd-band (width >= 80rem) {"));
    expect(wide.length).toBeLessThan(kit.length);
    const block = wide.slice(0, wide.indexOf("\n}"));
    expect(block).toContain(".fd-counters-band > .fd-counters { flex: none; }");
    expect(block).toContain(".fd-counters-beside { flex: 0 1 var(--measure-prose); }");
  });

  it("a panel that holds the band stops at a wide records table's width, padded or not, so its frame does not run on", () => {
    // the MCP tools summary at 3440: 3172px of frame around four counters and a strip of the prose measure
    const { container } = render(
      <Panel pad>
        <Counters beside={<Cells cells={["ok"]} label="tools" />}>
          <Counter value={1} label="on" />
        </Counters>
      </Panel>,
    );
    expect(container.querySelector(".fd-panel > .fd-panel-pad > .fd-counters-band")).not.toBeNull();
    expect(kit).toContain(
      ".fd-panel:has(> .fd-counters-band, > .fd-panel-pad > .fd-counters-band) { max-width: min(100%, calc(var(--records-lead) + var(--space-4) + var(--assist-max))); }",
    );
  });
});

describe("a hero's counters", () => {
  it("stand beside the text at their own width and fill the line under it once they wrap", () => {
    const { container } = render(
      <Hero
        compact
        headline="All good"
        aside={
          <Counters>
            <Counter size="sm" value={0} label="critical" />
          </Counters>
        }
      />,
    );
    expect(container.querySelector(".fd-hero > .fd-hero-body > .fd-counters")).not.toBeNull();
    expect(kit).toContain(".fd-hero-text { flex: 1000 1 520px;");
    expect(kit).toContain(".fd-hero-body > .fd-counters { flex: 1 1 auto; }");
  });

  it("stand under the meta: the meta is a line over the text and the counters both", () => {
    const { container } = render(
      <Hero
        compact
        meta="Example daily · at 06:00 · ran 5m ago"
        headline="All good"
        aside={
          <Counters>
            <Counter size="sm" value={0} label="critical" />
          </Counters>
        }
      />,
    );
    const meta = container.querySelector(".fd-hero > .fd-meta");
    expect(meta).toHaveTextContent("Example daily · at 06:00 · ran 5m ago");
    expect(meta?.nextElementSibling).toHaveClass("fd-hero-body");
    expect(container.querySelector(".fd-hero-text .fd-meta")).toBeNull();
    expect(kit).toContain(".fd-hero { display: flex; flex-direction: column; gap: var(--space-4);");
  });
});

describe("an icon in a line of text", () => {
  it("stands centred on the line's capitals, not on its baseline (a card's title)", () => {
    expect(kit).toContain(".fd-icon { flex: none; vertical-align: calc((1cap - 16px) / 2); }");
  });
});

describe("a time stamp in a table", () => {
  it("stands its day over its time, each whole, and puts them on one line where the table stacks", () => {
    const { container } = render(<Stamp day={<a href="#/logs/llm">Dec 8</a>} time="09:54:07 AM" />);
    const parts = [...container.querySelectorAll(".fd-stamp > .fd-meta")].map((p) => p.textContent);
    expect(parts).toEqual(["Dec 8", "09:54:07 AM"]);
    expect(screen.getByRole("link", { name: "Dec 8" })).toHaveAttribute("href", "#/logs/llm");
    expect(kit).toContain(".fd-stamp { display: flex; flex-direction: column; gap: var(--space-1); }");
    expect(kit).toContain(".fd-stamp > * { white-space: nowrap; }");
    const stacked = kit.slice(kit.indexOf("@container (width < 640px) {"));
    expect(stacked).toMatch(/^@container \(width < 640px\) \{[^@]*\.fd-table-stack \.fd-stamp \{ flex-direction: row; flex-wrap: wrap; column-gap: var\(--space-2\); \}/);
  });
});

describe("cards in a panel", () => {
  it("are the panel's rows: no frame of their own inside the panel's, a hairline between them", () => {
    expect(kit).toContain(".fd-panel > .fd-cards:has(> .fd-card) { gap: 0; }");
    expect(kit).toContain(".fd-panel > .fd-cards > .fd-card { border-width: 1px 0 0; border-color: var(--line); }");
    // after the general card rule, so it wins
    expect(kit.indexOf(".fd-panel > .fd-cards > .fd-card {")).toBeGreaterThan(kit.indexOf(".fd-card { container-type"));
  });
});

describe("the rules of the last review", () => {
  it("a search box in a page head's row of fields fills its field, so no gap opens beside it (the app log)", () => {
    const tools = kit.slice(kit.indexOf(".fd-head-sticky:has(> .fd-head-tools > .fd-toolbar:not(.fd-toolbar-panes)) > .fd-head-tools {"));
    // inside the head-tools block of the media query, which its closing brace ends
    const block = tools.slice(0, tools.indexOf("\n  }"));
    expect(block).toContain("& .fd-field > .fd-input { min-width: calc(var(--fd-placeholder, 0ch) + 2 * var(--space-3) + 2px); max-width: none; }");
  });

  it("a comparison's cells start at the row's top, so the first lines of the runs side by side stand on one line", () => {
    expect(kit).toContain(".fd-table-fit td { vertical-align: top; }");
    const { container } = render(<Table fit head={["", "run 1", "run 7"]}><Tr><Td>speed</Td><Td>1</Td><Td>7</Td></Tr></Table>);
    expect(container.querySelector("table")).toHaveClass("fd-table-fit");
  });

  it("an input joined to a button keeps the room of its placeholder, a stored secret's words never cut", () => {
    expect(kit).toContain(".fd-joined > .fd-input { min-width: calc(var(--fd-placeholder, 0ch) + 2 * var(--space-3) + 2px); }");
    // after the general rule of a joined input, so its min-width wins
    expect(kit.indexOf(".fd-joined > .fd-input { min-width: calc(")).toBeGreaterThan(kit.indexOf(".fd-joined > .fd-input, .fd-joined > .fd-select {"));
    render(<Joined><Input aria-label="value" placeholder="Saved — type to replace" /><Button>clear</Button></Joined>);
    const input = screen.getByLabelText("value");
    expect(input.parentElement).toHaveClass("fd-joined");
    expect(input.style.getPropertyValue("--fd-placeholder")).toBe("23ch");
  });

  it("every dialog is as wide as the others and keeps the page's side margin on a phone, wherever it stands", () => {
    expect(kit).toMatch(/dialog\.fd-dialog \{[^}]*width: min\(440px, calc\(100vw - 32px\)\); max-width: none;/);
  });

  it("a panel inside another region is a well with a control's fill, written in the rule book", () => {
    expect(kit).toContain(".fd-panel-inset { background: var(--bg); }");
    expect(kit).toMatch(/\.fd-input, \.fd-select, \.fd-textarea \{[^}]*background: var\(--bg\);/);
    const { container } = render(<Panel inset title="Tools"><Text>list_things</Text></Panel>);
    expect(container.querySelector("section")).toHaveClass("fd-panel", "fd-panel-inset");
    expect(read("README.md")).toContain("A panel that stands inside another region is `Panel inset`");
  });
});
