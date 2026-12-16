// The layout system (src/kit/README.md, "Layout system"): the columns of a page, the assist column, the overview grid,
// the measures every screen keeps, the roles of table columns, the page head, the bottom bar, the type floor and contrast.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Address,
  AssistSlot,
  Button,
  Cells,
  Code,
  Cols,
  Column,
  Counter,
  Counters,
  Field,
  Hero,
  Input,
  Joined,
  KeyValue,
  laneWidth,
  Meta,
  Overview,
  PageHeader,
  Pane,
  Panel,
  PanelLane,
  PanelLanes,
  Parts,
  partsText,
  roomsOf,
  Scroll,
  Stamp,
  Table,
  Td,
  Text,
  Tr,
} from "../../../src/kit";

const read = (file: string) =>
  readFileSync(resolve(process.cwd(), "src/kit", file), "utf8");
const tokens = read("tokens.css");
const kit = read("kit.css");
// the width classes Cols stands its columns side by side from, with the width of main each starts at: "m" where the
// narrowest lead and an assist fit (61rem), then L, XL and XXL
const CLASSES = [
  ["m", "61rem"],
  ["l", "1024px"],
  ["xl", "1440px"],
  ["xxl", "2240px"],
] as const;

describe("Cols", () => {
  it.each(["m", "l", "xl", "xxl"] as const)(
    "stands its columns side by side from the width class %s",
    (from) => {
      const { container } = render(
        <Cols from={from}>
          <Panel title="lead">a</Panel>
          <Panel title="beside">b</Panel>
        </Cols>,
      );
      const cols = container.firstElementChild!;
      expect(cols.className).toBe(`fd-cols fd-cols-${from}`);
      expect([...cols.children].map((c) => c.textContent)).toEqual([
        "leada",
        "besideb",
      ]);
    },
  );

  it("assist makes a Cols the assist column of the one it stands in", () => {
    const { container } = render(
      <Cols from="l">
        <Panel title="table">rows</Panel>
        <Cols from="xxl" assist>
          <Panel title="detail">one row</Panel>
        </Cols>
      </Cols>,
    );
    const outer = container.firstElementChild!;
    expect(outer.className).toBe("fd-cols fd-cols-l");
    expect(outer.lastElementChild!.className).toBe(
      "fd-cols fd-cols-xxl fd-col-assist",
    );
  });

  it("no column stops at a width of its own: side by side the columns share the row, in every width class", () => {
    // v0.20.0 kept a records table at 54rem and a form at 60rem, so half of a 3440px screen stayed empty
    expect(kit.split("& > * { flex: 1 1 0; --fd-fill: 1; }")).toHaveLength(5);
    for (const gone of [
      "fd-cols-records",
      "--records-lead",
      "--page-max",
      "--form-max",
      "--assist-max",
    ])
      expect(kit).not.toContain(gone);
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
    expect(screen.getByRole("region", { name: "Write with AI" })).toHaveClass(
      "fd-pane",
      "fd-col-assist",
    );
    expect(screen.getByRole("region", { name: "Script" })).not.toHaveClass(
      "fd-col-assist",
    );
  });

  it("a thread fills its pane: no reading column, no head padding to a measure, no composer at a measure", () => {
    expect(kit).not.toContain(
      ".fd-pane-thread > .fd-pane-scroll > :not(.fd-sr)",
    );
    expect(kit).not.toContain(
      ".fd-pane-thread > .fd-panel-head { padding-inline",
    );
    expect(kit).not.toContain(".fd-pane-thread > .fd-pane-foot > *");
    expect(kit).not.toContain("fd-col-beside");
  });

  it("a list's title wraps onto more lines instead of ending in an ellipsis", () => {
    expect(kit).toMatch(
      /\.fd-item-title \{ font-weight: 600; overflow-wrap: anywhere; \}/,
    );
  });

  it("a thread at the head of its columns fills their height, its own body the page's timeline", () => {
    expect(kit).toMatch(
      /\.fd-cols:has\(> \.fd-pane-thread:first-child\) \{ overflow: visible; scroll-timeline: none; \}/,
    );
    expect(kit).toMatch(
      /\.fd-cols > \.fd-pane-thread:first-child \{ flex: 1 1 0; min-height: 0; \}/,
    );
    expect(kit).toMatch(
      /\.fd-cols > \.fd-pane-thread:first-child > \.fd-pane-scroll \{ scroll-timeline: --fd-page block; \}/,
    );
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
    // the lead itself, or a lead pane together with its body (and its flow) when the slot is in the body (in its flow)
    for (const [from, w] of CLASSES)
      expect(kit).toContain(
        `@container fd-main (width < ${w}) {
  .fd-cols-${from} > :is(:has(> .fd-assist-slot), :has(> .fd-pane-scroll > .fd-assist-slot), :has(> .fd-pane-scroll > .fd-flow > .fd-assist-slot)),
  .fd-cols-${from} > * > .fd-pane-scroll:is(:has(> .fd-assist-slot), :has(> .fd-flow > .fd-assist-slot)), .fd-cols-${from} > * > .fd-pane-scroll > .fd-flow:has(> .fd-assist-slot) { display: contents; container-type: normal; }
  .fd-cols-${from} > :has(> .fd-assist-slot) > * { flex: none; }
  .fd-cols-${from} > * > .fd-pane-scroll > .fd-flow:has(> .fd-assist-slot) > * { margin-block-start: 0; }
}`,
      );
    // a part after a slot comes after the assist, also when it is an assist itself: the order-1 rule tests in :where (it
    // counts nothing), so the order-2 rule names more and wins
    const first = kit.indexOf(
      ".fd-cols:where(:has(> * > .fd-assist-slot), :has(> * > .fd-pane-scroll > .fd-assist-slot), :has(> * > .fd-pane-scroll > .fd-flow > .fd-assist-slot)) > .fd-col-assist { order: 1; }",
    );
    const after = kit.indexOf(
      ".fd-cols > :has(> .fd-assist-slot) > .fd-assist-slot ~ *, .fd-cols > * > .fd-pane-scroll > .fd-assist-slot ~ *, .fd-cols > * > .fd-pane-scroll > .fd-flow > .fd-assist-slot ~ * { order: 2; }",
    );
    expect(first).toBeGreaterThan(-1);
    expect(after).toBeGreaterThan(first);
    expect(read("README.md")).toContain(
      "A part after a slot comes after the assist column, also when it is an assist\nitself",
    );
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
  it("a framed column is as tall as its content up to the window, in every width class: no tall empty frame beside a long one", () => {
    for (const from of ["m", "l", "xl", "xxl"]) {
      const block = kit.slice(
        kit.indexOf(`  .fd-cols-${from}:not([data-stacked]) {\n    flex-direction: row;`),
      );
      const rules = block.slice(0, block.indexOf("\n  }\n"));
      expect(rules).toContain(
        "& > .fd-col-assist { flex: 0 0 max(var(--assist-min), var(--assist-share)); }",
      );
      // a pane or a panel ends with its content and scrolls past the window's height, a conversation's too
      expect(rules).toContain(
        "& > :is(.fd-pane, .fd-panel):not(.fd-pane-thread, .fd-pane-bare) { align-self: flex-start; max-height: 100%; }",
      );
      expect(rules).not.toContain("every column is as tall as the window");
      expect(rules).not.toContain("fd-editor-fill");
    }
    expect(read("README.md")).toContain(
      "Side by side a framed column (a `Pane`, a `Panel`) is as tall as its content, up to the window's height",
    );
  });

  it("Column assist is an assist column of several parts: they keep their heights, a pane in it at most the column's height", () => {
    const { container } = render(
      <Cols from="m">
        <Column>
          <Panel title="Script">editor</Panel>
        </Column>
        <Column assist gap={4}>
          <Pane label="Write with AI">help</Pane>
          <Panel title="Settings">fields</Panel>
        </Column>
      </Cols>,
    );
    const cols = container.firstElementChild!;
    expect(cols.firstElementChild).toHaveClass("fd-col");
    expect(cols.firstElementChild).not.toHaveClass("fd-col-assist");
    expect(cols.lastElementChild).toHaveClass("fd-col", "fd-col-assist");
    // the pane in it is no assist itself: the column is
    expect(screen.getByRole("region", { name: "Write with AI" })).not.toHaveClass("fd-col-assist");
    for (const from of ["m", "l", "xl", "xxl"]) {
      const block = kit.slice(kit.indexOf(`  .fd-cols-${from}:not([data-stacked]) {\n    flex-direction: row;`));
      const rules = block.slice(0, block.indexOf("\n  }\n"));
      expect(rules).toContain("& > .fd-col.fd-col-assist > .fd-pane { max-height: 100%; }");
    }
    // its parts keep their heights at every width: stacked, a pane's flex-basis of 0 shrank Write with AI to nothing and the
    // settings under it were drawn over its button
    expect(kit, "a rule of its own, outside any width query").toContain("\n.fd-cols > .fd-col.fd-col-assist > * { flex: none; }\n");
    expect(read("README.md")).toContain("A `Column assist` holds more than one part in the assist column");
  });

  it("a pane beside a list, or alone in main, is as tall as its content; a thread and a bare pane keep the whole height", () => {
    expect(kit).toContain(
      ".fd-panes > .fd-pane:not(.fd-pane-thread, .fd-pane-bare) { align-self: flex-start; max-height: 100%; }",
    );
    expect(kit).toContain(
      ".fd-main > .fd-pane:not(.fd-pane-thread, .fd-pane-bare) { flex-grow: 0; }",
    );
    expect(kit).not.toContain("are each as tall as the window");
    expect(kit).not.toContain(".fd-panes-stack");
    expect(read("README.md")).toContain(
      "each as tall as its content up to the window's height, so a short list or a one-line note is no tall empty",
    );
  });

  it("a chart's plot grows taller with its width, a quarter of it, from 11rem to 20rem", () => {
    expect(kit).toMatch(/\.fd-chart \{[^}]*container-type: inline-size; \}/);
    expect(kit).toContain(
      ".fd-chart-plot { height: clamp(11rem, 25cqi, 20rem); min-width: 0; }",
    );
  });

  it("a pane has no width of its own: it fills its column", () => {
    const { container } = render(
      <Pane bare label="Comparison">
        <Panel title="a">b</Panel>
      </Pane>,
    );
    expect(container.querySelector(".fd-pane")!.className).toBe(
      "fd-pane fd-pane-bare",
    );
    for (const gone of ["fd-pane-fit", "fd-pane-narrow"])
      expect(kit).not.toContain(gone);
  });

  it("a flow pane stands its panels in the panel grid, tracks of 40rem at least whatever its number of panels, in a box of its own inside the scrolling body", () => {
    const { container } = render(
      <Pane bare flow label="Service">
        <Panel title="a">b</Panel>
        <Panel title="c">
          <Table head={[{ label: "name" }]}>
            <Tr>
              <Td>x</Td>
            </Tr>
          </Table>
        </Panel>
      </Pane>,
    );
    expect(container.querySelector(".fd-pane")!.className).toBe(
      "fd-pane fd-pane-bare fd-pane-flow",
    );
    // the grid is not the scroller: a body as tall as the window would grow its rows to the window's height
    const flow = container.querySelector(".fd-pane-scroll > .fd-flow.fd-flow-grid")!;
    expect(flow.children).toHaveLength(2);
    // a panel of a table is no part of the columns: it takes the whole width
    expect(
      screen.getByRole("heading", { name: "c" }).closest("section"),
    ).toHaveClass("fd-panel-table");
    expect(
      screen.getByRole("heading", { name: "a" }).closest("section"),
    ).not.toHaveClass("fd-panel-table");
    // the same tracks on every section, as many as the width holds (no cap at the number of panels: a section of one
    // panel was the form's whole width, one of five four columns), one panel to a track, a row's panels one height
    expect(kit).toContain(
      ".fd-flow.fd-flow-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 40rem), 1fr)); gap: var(--flow-gap); }",
    );
    expect(kit).not.toMatch(/\.fd-flow-grid[^{]*\{[^}]*align-items/);
    expect(kit).toContain(".fd-flow-grid > * + * { margin-block-start: 0; }");
    expect(kit).toContain(
      ".fd-flow-grid > :not(:is(.fd-panel, .fd-form-group):not(.fd-panel-cards, .fd-panel-table)) { grid-column: 1 / -1; }",
    );
    // a flow of groups in a panel (FormGroups) is the column flow: as many columns as parts at most, the rule for the
    // fewest parts last
    expect(kit).toContain(
      ".fd-flow { --flow-gap: var(--space-4); columns: 40rem; column-gap: var(--flow-gap); }",
    );
    expect(kit).toContain(".fd-flow > * { break-inside: avoid; }");
    expect(kit).toContain(
      ".fd-flow > :not(:is(.fd-panel, .fd-form-group):not(.fd-panel-cards, .fd-panel-table)) { column-span: all; }",
    );
    const caps = [
      ...kit.matchAll(
        /\.fd-flow:not\(:has\(> :nth-child\((\d) of [^{]+\{ column-count: (\d); \}/g,
      ),
    ].map((m) => [Number(m[1]), Number(m[2])]);
    expect(caps).toEqual([8, 7, 6, 5, 4, 3, 2].map((n) => [n, n - 1]));
    // the scroller is no grid: the grid is the flow's own box
    expect(kit).not.toContain(
      ".fd-pane-flow > .fd-pane-scroll { display: grid",
    );
    expect(read("README.md")).toContain("`Pane flow`");
    expect(read("README.md")).toContain("*panel grid*");
  });

  describe("a panel that ends its row short of the last track takes the rest of that row (fillRows)", () => {
    // four tracks of 400px, 16px apart, from x 100: where each panel stands, by its title
    const AT: Record<string, number> = {};
    const track = (k: number) => 100 + k * 416;
    let tracks = "400px 400px 400px 400px";
    beforeEach(() => {
      tracks = "400px 400px 400px 400px";
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function (this: Element) {
          if (this.classList.contains("fd-flow-grid"))
            return { left: 100, width: 1648 } as DOMRect;
          const title = this.querySelector("h2")?.textContent ?? "";
          return { left: AT[title] ?? 100, width: 400 } as DOMRect;
        },
      );
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        (el: Element, pseudo?: string | null) => {
          const style = real(el, pseudo);
          if (!el.classList.contains("fd-flow-grid")) return style;
          return {
            gridTemplateColumns: tracks,
            columnGap: "16px",
            paddingLeft: "0px",
          } as CSSStyleDeclaration;
        },
      );
    });
    afterEach(() => vi.restoreAllMocks());
    const end = (title: string) =>
      (screen.getByRole("heading", { name: title }).closest("section") as HTMLElement)
        .style.gridColumnEnd;

    it("the last panel, alone under the first track (a model's Advanced at 3440), spans the four tracks", () => {
      Object.assign(AT, { a: track(0), b: track(1), c: track(2), d: track(3), e: track(0) });
      render(
        <Pane bare flow label="Model">
          {["a", "b", "c", "d", "e"].map((t) => (
            <Panel key={t} title={t}>
              x
            </Panel>
          ))}
        </Pane>,
      );
      // every panel before it keeps its track: the row it ends is the only one that changes
      expect(["a", "b", "c", "d"].map(end)).toEqual(["", "", "", ""]);
      expect(end("e")).toBe("span 4");
    });

    it("a panel a whole row's line follows takes the rest of its row; a full row needs nothing", () => {
      Object.assign(AT, { f: track(0), g: track(1), list: track(0), h: track(0), i: track(1), j: track(2), k: track(3) });
      render(
        <Pane bare flow label="Model">
          <Panel title="f">x</Panel>
          <Panel title="g">x</Panel>
          <Panel title="list">
            <Table head={[{ label: "name" }]}>
              <Tr>
                <Td>x</Td>
              </Tr>
            </Table>
          </Panel>
          {["h", "i", "j", "k"].map((t) => (
            <Panel key={t} title={t}>
              x
            </Panel>
          ))}
        </Pane>,
      );
      expect(end("f")).toBe("");
      expect(end("g")).toBe("span 3");
      // the panel of a table takes the whole row by the stylesheet, not by this measure
      expect(end("list")).toBe("");
      expect(["h", "i", "j", "k"].map(end)).toEqual(["", "", "", ""]);
    });

    it("one track (a phone, a tablet) changes nothing", () => {
      tracks = "400px";
      Object.assign(AT, { m: track(0), n: track(0) });
      render(
        <Pane bare flow label="Model">
          <Panel title="m">x</Panel>
          <Panel title="n">x</Panel>
        </Pane>,
      );
      expect(["m", "n"].map(end)).toEqual(["", ""]);
      expect(read("README.md")).toContain(
        "takes the rest of that row, so no track beside it stands empty",
      );
    });
  });

  it("the panel lanes (PanelLanes) stand the panels of comparisons in columns, a list of folds under them", () => {
    const { container } = render(
      <Pane bare label="Model">
        <PanelLanes>
          <Panel title="a">b</Panel>
          <Panel title="c">d</Panel>
        </PanelLanes>
        <Panel title="folds">e</Panel>
      </Pane>,
    );
    const lanes = container.querySelector(".fd-pane-scroll > .fd-lanes")!;
    expect(lanes.className).toBe("fd-lanes");
    expect([...lanes.children]).toEqual(["a", "c"].map((name) => screen.getByRole("heading", { name }).closest("section")));
    // a list of folds under the lanes is no part of them
    expect(lanes).not.toContainElement(screen.getByRole("heading", { name: "folds" }));
    // columns as wide as the widest comparison needs (40rem at least), each panel whole in one, never more columns than panels
    expect(kit).toContain(".fd-lanes { --flow-gap: var(--space-4); columns: max(40rem, var(--fd-lane, 0px)); column-gap: var(--flow-gap); }");
    expect(kit).toContain(".fd-lanes > * { break-inside: avoid; }");
    expect(kit).toContain(".fd-lanes > * + * { margin-block-start: var(--flow-gap); }");
    const caps = [...kit.matchAll(/\.fd-lanes:not\(:has\(> :nth-child\((\d)\)\)\) \{ column-count: (\d); \}/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(caps).toEqual([7, 6, 5, 4, 3, 2].map((n) => [n, n - 1]));
    // the panel grid of a flow pane holds no comparisons any more: its tracks are 40rem, whatever its tables
    expect(kit).not.toContain("--fd-grid-track");
    expect(read("README.md")).toContain("`PanelLanes`");
    expect(read("README.md")).toContain("*panel lanes*");
  });

  it("the page sets the lanes where a list of folds stands beside comparisons (PanelLane): a fold lengthens its own lane only", () => {
    const { container } = render(
      <Pane bare label="Model">
        <Panel title="facts">f</Panel>
        <PanelLanes>
          <PanelLane>
            <Panel title="levels">a</Panel>
            <Panel title="hardware">b</Panel>
          </PanelLane>
          <PanelLane>
            <Panel title="scenarios">c</Panel>
          </PanelLane>
        </PanelLanes>
      </Pane>,
    );
    const lanes = container.querySelector(".fd-pane-scroll > .fd-lanes")!;
    expect([...lanes.children].map((c) => c.className)).toEqual(["fd-lanes-lane", "fd-lanes-lane"]);
    const [first, second] = [...lanes.children];
    expect([...first.children]).toEqual(["levels", "hardware"].map((name) => screen.getByRole("heading", { name }).closest("section")));
    expect([...second.children]).toEqual([screen.getByRole("heading", { name: "scenarios" }).closest("section")]);
    // what the model is spans the pane over both lanes
    expect(lanes).not.toContainElement(screen.getByRole("heading", { name: "facts" }));
    // a grid of lanes, each 40rem or what the widest comparison needs, side by side where they fit; a lane a column of panels
    expect(kit).toContain(
      ".fd-lanes:has(> .fd-lanes-lane) { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, max(40rem, var(--fd-lane, 0px))), 1fr)); gap: var(--flow-gap); align-items: start; }",
    );
    expect(kit).toContain(".fd-lanes > .fd-lanes-lane { min-width: 0; display: flex; flex-direction: column; gap: var(--flow-gap); }");
    expect(read("README.md").replace(/\s+/g, " ")).toContain("`PanelLane` in `PanelLanes`, the comparisons in one lane and the lists of folds in the next");
  });

  it("the panel lanes are as many as each still hold what the widest comparison among them needs on one line", () => {
    // the widest need counts. At 1920 (lanes of 1652px, a gap of 16) a run's levels need 1090px: two lanes of 818 stood
    // them three lines a cell; one lane holds them on one line
    expect(laneWidth([1090.2, 700, 812], 1652, 16, 6)).toBe("1652px");
    // at 1440 (1172px) two lanes would be under 40rem: one, the whole room
    expect(laneWidth([1090], 1172, 16, 6)).toBe("1172px");
    // at 1280 (1012px, narrower than the need): one lane, as wide as the need (kit.css stands it in the room; the table wraps)
    expect(laneWidth([1090], 1012, 16, 6)).toBe("1090px");
    // at 2560 (2292px): two of 1138 hold 1090, three of 753 do not
    expect(laneWidth([1090], 2292, 16, 6)).toBe("1138px");
    // at 3440 (3172px): two of 1578 hold it; three of 1046 stood the levels on three lines a cell
    expect(laneWidth([1090], 3172, 16, 6)).toBe("1578px");
    // never more lanes than panels (or the lanes the page set): one panel, one lane
    expect(laneWidth([1090], 3172, 16, 1)).toBe("3172px");
    // a small need: as many lanes as hold it (and the panels allow), 40rem at least: four of 781 hold 700
    expect(laneWidth([700], 3172, 16, 6)).toBe("781px");
    expect(laneWidth([700], 3172, 16, 3)).toBe("1046px");
    // the need to the pixel: two of 1016 hold 1016, not 1016.4 (a cell would wrap); a fraction under the floor still holds
    expect(laneWidth([1016], 2048, 16, 6)).toBe("1016px");
    expect(laneWidth([1016.4], 2048, 16, 6)).toBe("2048px");
    expect(laneWidth([1015.6], 2048, 16, 6)).toBe("1016px");
    // nothing measured: the lanes keep their own 40rem
    expect(laneWidth([], 1652, 16, 6)).toBe("");
    // kit.css stands exactly that many: as many lanes of the width as fit in the room
    for (const [needs, room, most] of [[[1090], 1652.5, 6], [[1090], 3172.75, 6], [[700], 3172, 6], [[900], 2600.3, 6]] as [number[], number, number][]) {
      const width = parseFloat(laneWidth(needs, room, 16, most));
      const fit = Math.floor((room + 16) / (width + 16));
      expect(Math.abs((room - (fit - 1) * 16) / fit - width), `${room}: ${fit} lanes of ${width}px`).toBeLessThan(1);
    }
    expect(read("kit.css").replace(/\s+/g, " ")).toContain("columns as many as each still hold what the widest comparison among them needs");
    expect(read("README.md").replace(/\s+/g, " ")).toContain("as many columns as each still hold what the widest comparison among them needs to stand its cells on one line");
  });

  it("two tables of one panel stand apart by the panel gap under a rule across the panel: two lists, not one", () => {
    const { container } = render(
      <Panel title="How a model is rated">
        <Table stack head={["role", "what it does"]}>
          <tbody>
            <Tr>
              <Td>worker</Td>
              <Td fill>runs the checks</Td>
            </Tr>
          </tbody>
        </Table>
        <Table stack head={["category", "what it covers"]}>
          <tbody>
            <Tr>
              <Td>tool calls</Td>
              <Td fill>calls a tool with the right arguments</Td>
            </Tr>
          </tbody>
        </Table>
      </Panel>,
    );
    // the tables are the panel's own children, side by side in its markup, so the rule meets them
    expect(
      container.querySelectorAll(".fd-panel > .fd-table-wrap + .fd-table-wrap"),
    ).toHaveLength(1);
    expect(kit).toContain(
      ".fd-panel > .fd-table-wrap + .fd-table-wrap { margin-block-start: var(--space-5); border-block-start: 1px solid var(--line-strong); }",
    );
    expect(read("README.md")).toContain(
      "Two tables of one panel stand apart by the panel gap under a rule across the panel",
    );
  });

  it("a pane without flow keeps its parts straight in its body", () => {
    const { container } = render(
      <Pane bare label="Service">
        <Panel title="a">b</Panel>
      </Pane>,
    );
    expect(container.querySelector(".fd-flow")).toBeNull();
    expect(
      container.querySelector(".fd-pane-scroll > .fd-panel"),
    ).not.toBeNull();
  });

  it("a flow pane's parts join the stack of the page's columns where it holds the assist slot, without the flow's margins", () => {
    for (const k of ["m", "l", "xl", "xxl"]) {
      expect(kit).toContain(
        `.fd-cols-${k} > * > .fd-pane-scroll > .fd-flow:has(> .fd-assist-slot) { display: contents; container-type: normal; }`,
      );
      expect(kit).toContain(
        `.fd-cols-${k} > * > .fd-pane-scroll > .fd-flow:has(> .fd-assist-slot) > * { margin-block-start: 0; }`,
      );
    }
    expect(kit).toContain(
      ".fd-cols > * > .fd-pane-scroll > .fd-flow > .fd-assist-slot ~ * { order: 2; }",
    );
  });

  it("the field grid's rows run from its left edge to its right: the cells of a row share it, and a control fills its cell", () => {
    // wrapping cells of at least --field-min that grow, so a group of fewer fields than its row holds shares the row
    expect(kit).toContain(
      ":is(.fd-form-cols, .fd-form) { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--space-5) var(--space-6); }",
    );
    expect(kit).toContain(":is(.fd-form-cols, .fd-form) > * { flex: 1 1 var(--field-min); min-width: 0; }");
    expect(kit).not.toContain("grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--field-min))");
    expect(kit).not.toContain("--field-share");
    expect(kit).toContain(
      ':is(.fd-form-cols, .fd-form) .fd-field > :is(.fd-input, .fd-select):not([type="number"]),',
    );
    expect(kit).toContain(
      ':is(.fd-form-cols, .fd-form) .fd-field > .fd-joined > :is(.fd-input, .fd-select):not([type="number"]),',
    );
    // an input with its button beside it in a field (a condition's value and its remove) fills what the button leaves
    expect(kit).toContain(
      ':is(.fd-form-cols, .fd-form) .fd-field > .fd-inline > :is(.fd-input, .fd-select):not([type="number"]) { max-width: none; }',
    );
  });

  it("a Cols from XXL inside the lead does not scroll itself, so only one of its columns is the page's timeline", () => {
    expect(kit).toMatch(
      /:is\(\.fd-cols-m, \.fd-cols-l, \.fd-cols-xl\) > \.fd-cols-xxl:first-child \{ overflow: visible; scroll-timeline: none; \}/,
    );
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

  it("gives an open card the whole row, so the table in it reads across the whole width", () => {
    expect(kit).toContain(
      ".fd-overview > .fd-card-open { grid-column: 1 / -1; }",
    );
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
    expect(wrap.children[0]).toBe(
      screen.getByRole("group", { name: "Summaries" }),
    );
    expect(wrap.children[1]).toContainElement(
      screen.getByRole("heading", { name: "Clock" }),
    );
  });

  it("fill lets its items share their row whatever their count: one chart takes the whole panel, two half of it each", () => {
    render(
      <Overview fill label="Charts">
        <Panel title="Load">a</Panel>
      </Overview>,
    );
    expect(screen.getByRole("group", { name: "Charts" })).toHaveClass(
      "fd-overview",
      "fd-overview-fill",
    );
    expect(kit).toContain(
      ".fd-overview-fill { grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); }",
    );
  });

  it("without fill keeps its cards at their own width", () => {
    render(
      <Overview label="Cards">
        <Panel title="Disk">ok</Panel>
      </Overview>,
    );
    expect(screen.getByRole("group", { name: "Cards" })).not.toHaveClass(
      "fd-overview-fill",
    );
  });

  describe("even rows", () => {
    // jsdom lays nothing out: the Overview is given a width, its gap is 0 there, so 22rem (352px) cards fit width / 352 times
    const sized = (width: number) => {
      const was = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "clientWidth",
      )!;
      Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains("fd-overview") ? width : 0;
        },
      });
      return () =>
        Object.defineProperty(HTMLElement.prototype, "clientWidth", was);
    };
    const cards = (n: number) =>
      Array.from({ length: n }, (_, i) => (
        <Panel key={i} title={`card ${i}`}>
          x
        </Panel>
      ));

    it.each([
      // [width, cards, columns]: 3 fit in 1172px (the main of a 1440 window)
      [1172, 4, "2"],
      [1172, 5, "3"],
      [1172, 7, "3"],
      [1500, 5, "3"],
      [3172, 9, "5"],
    ])(
      "in %ipx stands %i cards in %s even columns, each an even share of the row",
      (width, n, cols) => {
        const restore = sized(width);
        try {
          render(<Overview label="Domains">{cards(n)}</Overview>);
          const group = screen.getByRole("group", { name: "Domains" });
          expect(group).toHaveAttribute("data-cols", cols);
          expect(group.style.getPropertyValue("--overview-cols")).toBe(cols);
        } finally {
          restore();
        }
      },
    );

    it.each([
      [1172, 3],
      [1500, 4],
      [3172, 8],
    ])(
      "in %ipx leaves %i cards (one row) to the grid's own columns, so a card does not grow to fill the row",
      (width, n) => {
        const restore = sized(width);
        try {
          render(<Overview label="Domains">{cards(n)}</Overview>);
          const group = screen.getByRole("group", { name: "Domains" });
          expect(group).not.toHaveAttribute("data-cols");
          expect(group.style.getPropertyValue("--overview-cols")).toBe("");
        } finally {
          restore();
        }
      },
    );

    it("does not count an open card, which takes a whole row of its own", () => {
      const restore = sized(1172);
      try {
        render(
          <Overview label="Domains">
            {cards(3)}
            <div className="fd-card-open">open</div>
          </Overview>,
        );
        expect(
          screen.getByRole("group", { name: "Domains" }),
        ).not.toHaveAttribute("data-cols");
      } finally {
        restore();
      }
    });

    it("sets nothing while the box is not measured", () => {
      render(<Overview label="Domains">{cards(6)}</Overview>);
      expect(
        screen.getByRole("group", { name: "Domains" }),
      ).not.toHaveAttribute("data-cols");
    });

    it("its columns, after the wide Overview's rules, hold there too", () => {
      const rule =
        ".fd-overview[data-cols] { grid-template-columns: repeat(var(--overview-cols), minmax(0, 1fr)); }";
      expect(kit).toContain(rule);
      expect(kit.indexOf(rule)).toBeGreaterThan(
        kit.indexOf(".fd-overview-wide > .fd-overview {"),
      );
    });
  });

  it("makes the cards of a row one height: a closed card's head and a summary's hero take the room", () => {
    expect(kit).not.toMatch(/\.fd-overview \{[^}]*align-items: start/);
    expect(kit).toContain(
      ".fd-overview > .fd-card:not(.fd-card-open) { display: flex; flex-direction: column; }",
    );
    expect(kit).toContain(
      ".fd-overview > .fd-card:not(.fd-card-open) > .fd-card-head { flex: 1 0 auto; }",
    );
    expect(kit).toContain(
      ".fd-overview > .fd-panel:has(> .fd-hero) { display: flex; flex-direction: column; }",
    );
    expect(kit).toContain(
      ".fd-overview > .fd-panel > .fd-hero { flex: 1 1 auto; }",
    );
    expect(kit).toMatch(
      /\.fd-hero-body \{ flex: 1 1 auto;[^}]*align-content: space-between;/,
    );
  });

  it("with a wide panel stands the cards above it, sharing their row, and beside it from 85rem, a third of the place, the panel 62rem at least, the two one height", () => {
    expect(kit).toMatch(
      /\.fd-overview-wide \{ display: flex; flex-direction: column;/,
    );
    expect(kit).toContain(
      ".fd-overview-wide > .fd-overview { grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); }",
    );
    expect(kit).toMatch(
      /@container \(width >= 85rem\) \{\s*\.fd-overview-wide \{ display: grid; grid-template-columns: minmax\(22rem, 1fr\) minmax\(62rem, 2fr\); \}/,
    );
    // beside each other the cards and the panel are one height (the row's), their bottoms level: no align-items: start
    expect(kit).not.toMatch(/\.fd-overview-wide \{[^}]*align-items: start/);
  });
});

describe("the measures", () => {
  it.each([
    ["--measure-prose", "46rem"],
    ["--measure-control", "26rem"],
    ["--measure-number", "10rem"],
    ["--field-min", "24rem"],
    ["--assist-min", "24rem"],
    ["--assist-share", "30%"],
    ["--band-height", "48px"],
  ])("%s is %s", (token, value) => {
    expect(tokens).toMatch(new RegExp(`${token}:\\s*${value};`));
  });

  it("asks main's width, not the window's, for the classes L, XL and XXL", () => {
    expect(kit).toMatch(/\.fd-main \{[^}]*container: fd-main \/ inline-size;/);
    for (const [from, w] of CLASSES)
      expect(kit).toMatch(
        new RegExp(
          `@container fd-main \\(width >= ${w}\\) \\{\\s*\\.fd-cols-${from}:not\\(\\[data-stacked\\]\\) \\{`,
        ),
      );
  });

  it("text, help, key/value lists and text boxes fill their place; a control keeps its measure alone and fills its cell in a form, a number keeps its measure", () => {
    expect(kit).not.toContain(".fd p, .fd-field-help, .fd-kv");
    expect(kit).not.toMatch(/\.fd-textarea \{ max-width/);
    expect(kit).toMatch(
      /\.fd-input, \.fd-select \{ max-width: var\(--measure-control\); \}/,
    );
    expect(kit).toMatch(
      /\.fd-input\[type="number"\] \{ max-width: var\(--measure-number\); \}/,
    );
    // in the field grid a cell is one track (24rem at least, as many as the row holds: at 3440 a timeout is no 1000px
    // bar), and its control fills it as its label and help do, so a field is one block of one width; a number keeps its
    // measure there too
    expect(kit).toContain(
      ':is(.fd-form-cols, .fd-form) .fd-field > :is(.fd-input, .fd-select):not([type="number"]),\n:is(.fd-form-cols, .fd-form) .fd-field > .fd-joined > :is(.fd-input, .fd-select):not([type="number"]),\n:is(.fd-form-cols, .fd-form) .fd-field > .fd-inline > :is(.fd-input, .fd-select):not([type="number"]) { max-width: none; }',
    );
    expect(kit).not.toMatch(/\.fd-form\)? :is\(\.fd-input, \.fd-select\) \{ max-width: none/);
    expect(read("README.md")).toMatch(/in a form \(the field grid, `FormGrid`\) a control fills its cell as\s+its label and its help do/);
    expect(read("README.md")).toMatch(/a number keeps the number measure/);
  });

  // (the width is measured in a browser: ui-check.ts "narrow code" finds a Code box narrower than its place in every open
  // state; this pins the rule's words)
  it("a block of code is as wide as its place; a Command with buttons beside it, and the markdown prose's pre, as wide as their longest line", () => {
    expect(kit).toContain(".fd-code:not(.fd-code-inline) { width: 100%; max-width: 100%; }");
    expect(kit).toContain(".fd-md pre { width: fit-content; max-width: 100%; }");
    expect(kit).toContain(".fd-command > .fd-code { flex: 1 1 auto; width: auto;");
    expect(kit).not.toContain("fd-code-fill");
    expect(read("README.md")).toContain("a `Command` with buttons beside it is as wide as its longest line");
  });

  it("Code takes no fill prop: every box fills its place", () => {
    const { container } = render(
      <>
        <Code wrap lines={5} comment="arguments">
          {'{"id": 7}'}
        </Code>
        <Code>echo hi</Code>
      </>,
    );
    for (const pre of Array.from(container.querySelectorAll("pre"))) expect(pre.className).not.toContain("fd-code-fill");
    expect(container.querySelector("pre")).toHaveClass("fd-code", "fd-code-wrap", "fd-code-lines");
  });

  it('Column measure="prose" keeps a column to a line of prose', () => {
    const { container } = render(
      <Column measure="prose">
        <p>a message</p>
      </Column>,
    );
    expect(container.firstElementChild).toHaveClass(
      "fd-col",
      "fd-measure-prose",
    );
    expect(kit).toMatch(
      /\.fd-measure-prose \{ max-width: var\(--measure-prose\); \}/,
    );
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
    expect(heads.map((th) => th.getAttribute("class"))).toEqual([
      "fd-th-time",
      "fd-th-status",
      "fd-th-source",
      "fd-th-number",
      null,
      "fd-th-wrap",
    ]);
  });

  it("a time column holds a day and a time of day on one line (10.5rem, its room as well): at 8.5rem every row of a log with dates was two lines tall", () => {
    expect(kit).toContain(".fd-table th.fd-th-time { width: 10.5rem; --fd-th-room: 10.5rem; }");
    expect(kit).not.toContain("8.5rem");
  });

  it.each([
    ["time", "width: 10\\.5rem; --fd-th-room: 10\\.5rem;"],
    ["status", "width: 8rem; --fd-th-room: 8rem;"],
    ["number", "width: var\\(--measure-number\\); text-align: right;"],
  ])("a %s column keeps one width on every table", (role, rule) => {
    expect(kit).toMatch(
      new RegExp(`\\.fd-table th\\.fd-th-${role} \\{ ${rule} \\}`),
    );
  });

  it("a source column asks for 14rem of room and takes its share of spare room", () => {
    expect(kit).toContain(".fd-table th.fd-th-source { --fd-th-room: 14rem; }");
    expect(kit).not.toMatch(/\.fd-table th\.fd-th-source \{ (min-)?width/);
  });

  it("a column keeps its room only where its table's place holds the rooms of all its columns: one step, not a slope", () => {
    expect(kit).toContain(
      ".fd-table th { min-width: max(clamp(0px, (100cqi - var(--fd-rooms, 100vw)) * 1000, var(--fd-th-room, 0px)), var(--fd-th-fit, 0px)); }",
    );
    expect(kit).not.toContain("@container (width >= 900px) { .fd-table th");
  });

  it("a head's tools fold on a phone and in a short window; opened there, they stay where they are and the page scrolls past them", () => {
    expect(kit).toContain(
      "@media (max-width: 760px), (max-height: 480px) {\n  .fd-head-fold { display: block; }",
    );
    const narrow = kit.slice(
      kit.indexOf(
        "@media (max-width: 760px), (max-height: 480px) {\n  .fd-head-fold { display: block; }",
      ),
    );
    expect(narrow.slice(0, narrow.indexOf("\n}\n"))).toContain(
      ".fd-head-sticky:has(> .fd-head-tools-folds.fd-head-tools-open) { position: static; }",
    );
    // a tablet (main 712px of a 768px window) shows them in their row, as a desktop does
    expect(kit).not.toContain("@media (max-width: 1023px) {\n  .fd-head-fold");
    expect(read("README.md")).toContain(
      "on a phone (760px and\n  less) it folds behind an icon of that name, from a tablet up it is the row under the title as on a desktop; in a short\n  window (480px tall or less, a phone on its side) it folds as on a phone",
    );
    render(
      <PageHeader
        title="MCP tools"
        tools={<Input aria-label="Search tools" />}
        fold="filters"
      />,
    );
    const head = screen.getByRole("banner");
    expect(head).toHaveClass("fd-head-sticky");
    expect(head.querySelector(".fd-head-tools")).toHaveClass(
      "fd-head-tools-folds",
    );
    expect(head.querySelector(".fd-head-tools")).not.toHaveClass(
      "fd-head-tools-open",
    );
    fireEvent.click(screen.getByRole("button", { name: "filters" }));
    expect(
      head.querySelector(":scope > .fd-head-tools-folds.fd-head-tools-open"),
    ).not.toBeNull();
  });

  it("a column name of parts breaks between its parts where its column squeezes, never inside one", () => {
    expect(kit).toContain(
      ".fd-table th:has(> .fd-whole, > .fd-parts) { white-space: normal; }",
    );
    expect(kit).toContain(
      ".fd-table th > .fd-whole, .fd-table th > .fd-parts > .fd-whole { white-space: nowrap; }",
    );
    render(
      <Table
        head={[
          {
            label: "purpose · model",
            head: (
              <Parts>
                {"purpose"}
                {"model"}
              </Parts>
            ),
          },
          "what",
        ]}
      >
        <tbody>
          <Tr>
            <Td>1</Td>
            <Td>2</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    const head = screen.getAllByRole("columnheader")[0];
    expect([...head.children].map((c) => c.className)).toEqual(["fd-parts"]);
    expect([...head.children[0].children].map((c) => c.className)).toEqual([
      "fd-whole",
      "fd-whole",
    ]);
  });

  it("adds up a table's rooms: a column's room, else its least width, else its role's room, else 8rem", () => {
    expect(
      roomsOf([
        "on",
        { label: "check", role: "source" },
        { label: "schedule", room: "11rem" },
        { label: "notify", room: "12rem" },
        "last result",
        "",
      ]),
    ).toBe(61);
    expect(
      roomsOf([
        { label: "time", role: "time" },
        { label: "state", role: "status" },
        { label: "n", role: "number" },
        { label: "n", role: "number", room: "14rem" },
      ]),
    ).toBe(10.5 + 8 + 10 + 14);
    expect(
      roomsOf([
        { label: "a", minWidth: "320px" },
        { label: "b", minWidth: "12rem", room: "6rem" },
        { label: "c", width: "5rem" },
      ]),
    ).toBe(20 + 6 + 8);
    expect(roomsOf([])).toBe(0);
  });

  it("gives every table the sum of its rooms", () => {
    render(
      <Table
        head={[
          { label: "time", role: "time" },
          { label: "who", role: "source" },
          "what",
        ]}
      >
        <tbody>
          <Tr>
            <Td>1</Td>
            <Td>2</Td>
            <Td>3</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByRole("table").style.getPropertyValue("--fd-rooms")).toBe(
      "32.5rem",
    );
  });

  it("a Column of panels in Cols is the place its tables ask about, so a sticky table's room follows the column, not main", () => {
    expect(kit).toContain(
      ".fd-cols > .fd-col { container-type: inline-size; }",
    );
  });

  it("names and titles in a table break between words only, never a letter a line", () => {
    expect(kit).toContain(
      ".fd-table .fd-entity-link.fd-name { overflow-wrap: break-word; }",
    );
    expect(kit).toContain(
      ".fd-table .fd-title-link { overflow-wrap: break-word; }",
    );
  });

  it("a stacked row names up to twelve cells, so a table of ten columns stacks on a phone too", () => {
    const { container } = render(
      <Table
        head={Array.from({ length: 12 }, (_, i) => `column ${i + 1}`)}
        stack
      >
        <tbody />
      </Table>,
    );
    const table = container.querySelector("table") as HTMLElement;
    for (let n = 1; n <= 12; n++) {
      expect(table.style.getPropertyValue(`--fd-l${n}`)).toBe(`"column ${n}"`);
      expect(kit).toContain(
        `.fd-table-stack td:nth-child(${n})::before { content: var(--fd-l${n}, none); }`,
      );
    }
  });

  it("a control in a stacked cell is never wider than its track, whatever width it was given", () => {
    const stacked = kit.slice(
      kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"),
    );
    expect(stacked.slice(0, stacked.indexOf("\n}\n"))).toContain(
      ".fd-table-stack td :is(.fd-input, .fd-select) { max-width: 100%; }",
    );
  });

  it("a stacked cell keeps its column's place (--fd-oN, a fact by default) and its width (--fd-wN, a line for line), before the text cells' rule, so theirs stands", () => {
    const stacked = kit.slice(
      kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"),
    );
    const block = stacked.slice(0, stacked.indexOf("\n}\n"));
    for (let n = 1; n <= 12; n++)
      expect(block).toContain(
        `.fd-table-stack tr:not(.fd-group) > td:nth-child(${n}) { order: var(--fd-o${n}, 4); flex: 0 1 var(--fd-w${n}, auto); }`,
      );
    expect(
      block.indexOf(".fd-table-stack tr:not(.fd-group) > td:nth-child(12) {"),
    ).toBeLessThan(
      block.indexOf(".fd-table-stack tr:not(.fd-group) > td:is(.fd-fill, .fd-wrap, .fd-cut, :has(.fd-input, .fd-select, .fd-clamp)) { order: 5; flex: 1 1 100%; }"),
    );
    // no grid of tracks is left: a record has lines, not tracks
    expect(kit).not.toContain("@container (width < 19.75rem)");
    expect(kit).not.toContain("minmax(min(100%, 8rem), 1fr)");
  });

  it("a stacked record is a few lines: its name heads it between the cells before it and its buttons, its facts follow with their names on their lines, its text last", () => {
    const stacked = kit.slice(
      kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"),
    );
    const block = stacked.slice(0, stacked.indexOf("\n}\n"));
    // the row wraps its cells into lines
    expect(block).toContain("display: flex; flex-wrap: wrap;");
    // the head line ends before the facts (an empty item a line wide, its gap taken back)
    expect(block).toContain(
      '.fd-table-stack[data-name] tr:not(.fd-group)::before { content: ""; order: 3; flex-basis: 100%; margin-block-end: calc(-1 * var(--fd-row-gap)); }',
    );
    // the name and the cells before it: first, with no column name; the name takes what its line leaves
    for (let n = 1; n <= 6; n++) {
      expect(block).toContain(`[data-name="${n}"] td:nth-child(-n + ${n})`);
      expect(block).toContain(`[data-name="${n}"] td:nth-child(${n})`);
    }
    expect(block).toContain("{ order: 1; flex: none; align-self: center; }");
    expect(block).toContain("{ flex: 1 1 0; }");
    expect(block).toContain(")::before { content: none; }");
    // a fact's name stands before its value; a text's over it
    expect(block).toContain(
      ".fd-table-stack td::before { display: inline; margin-inline-end: 1ch;",
    );
    expect(block).toContain(
      ".fd-table-stack td:is(.fd-fill, .fd-wrap, .fd-cut, :has(.fd-input, .fd-select, .fd-clamp))::before { display: block; margin-inline-end: 0; }",
    );
    // the filler that ends a row at 640px and more never stands in a record
    expect(block).toContain(
      ".fd-table-wrap:not([data-tight], [data-measure]) > .fd-table.fd-table-stack:not(.fd-table-fit) tr::after { content: none; }",
    );
    // a group row stays one band of its own grid
    expect(block).toContain(".fd-table-stack tr.fd-group { display: grid;");
  });

  it("Table names the record's name: the first source column among the first six (data-name), its buttons after it (--fd-oN 2), a line for a column with line after it", () => {
    const { container } = render(
      <Table stack head={["on", { label: "name", role: "source", line: true }, { label: "schedule", line: true }, "notify", "", "last result"]}>
        <tbody />
      </Table>,
    );
    const table = container.querySelector("table") as HTMLElement;
    expect(table).toHaveAttribute("data-name", "2");
    expect([1, 2, 3, 4, 5, 6].map((n) => table.style.getPropertyValue(`--fd-o${n}`))).toEqual(["", "", "", "", "2", ""]);
    expect([1, 2, 3, 4, 5, 6].map((n) => table.style.getPropertyValue(`--fd-w${n}`))).toEqual(["", "", "100%", "", "", ""]);
    // a column with name heads the record before any source column (a run, its models a source further on)
    const run = render(
      <Table stack head={[{ label: "run", name: true }, { label: "status", role: "status" }, { label: "model", role: "source" }, ""]}>
        <tbody />
      </Table>,
    ).container.querySelector("table") as HTMLElement;
    expect(run).toHaveAttribute("data-name", "1");
    expect(run.style.getPropertyValue("--fd-o4")).toBe("2");
    // no source column, or no stack: no head line
    const plain = render(
      <Table stack head={["param", "default", "what it does"]}>
        <tbody />
      </Table>,
    ).container.querySelector("table") as HTMLElement;
    expect(plain).not.toHaveAttribute("data-name");
    const unstacked = render(
      <Table head={[{ label: "name", role: "source" }, ""]}>
        <tbody />
      </Table>,
    ).container.querySelector("table") as HTMLElement;
    expect(unstacked).not.toHaveAttribute("data-name");
    expect(unstacked.style.getPropertyValue("--fd-o2")).toBe("");
  });

  it("a stacked group row puts its last cell before its text (edit) at the end of its first line, never its text", () => {
    const stacked = kit.slice(
      kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"),
    );
    const block = stacked.slice(0, stacked.indexOf("\n}\n"));
    // the text (Td fill) last in the row: in the max-content track it would make the row as wide as its longest line
    expect(block).toContain(
      ".fd-table-stack tr.fd-group td:not(:first-child, .fd-fill):not(:has(~ td:not(.fd-fill))) { grid-column: 3; grid-row: 1; justify-self: end; }",
    );
    expect(block).not.toContain("tr.fd-group td:last-child");
  });

  it("a stacked cell with a control or a folded description has a line of its own", () => {
    const stacked = kit.slice(
      kit.indexOf(".fd-table-stack, .fd-table-stack tbody { display: block; }"),
    );
    expect(stacked.slice(0, stacked.indexOf("\n}\n"))).toContain(
      ".fd-table-stack tr:not(.fd-group) > td:is(.fd-fill, .fd-wrap, .fd-cut, :has(.fd-input, .fd-select, .fd-clamp)) { order: 5; flex: 1 1 100%; }",
    );
  });

  it("a fit table (a comparison) is a table at every width, its first column standing still where it scrolls sideways", () => {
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
    expect(kit).toContain(
      ".fd-table { width: 100%; border-collapse: collapse; }",
    );
    // its columns are as wide as what they hold (one line from 640px, as every table), not equal shares cut to fit
    expect(kit).not.toContain("table-layout: fixed");
    expect(kit).toContain(
      ".fd-table-fit :is(th, td):first-child { position: sticky; left: 0; z-index: 1; background: var(--panel); }",
    );
    expect(kit).toContain(
      ".fd-panel-inset .fd-table-fit :is(th, td):first-child { background: var(--bg); }",
    );
    // a comparison is never stacked into blocks
    expect(fit).not.toHaveClass("fd-table-stack");
    expect(read("README.md")).toContain(
      "A comparison (`Table fit`) is a table at every width",
    );
  });
});

describe("a Fold inside a Pad", () => {
  // no page holds one at the moment (the help of a new run became the assist column), so the kit's rule is checked here
  it("takes no gutter of its own on its head and body: the Pad's padding is enough", () => {
    expect(kit).toContain(
      ".fd-panel-pad > .fd-fold > summary { padding-inline: 0; }",
    );
    expect(kit).toContain(
      ".fd-panel-pad > .fd-fold > .fd-fold-body { padding-inline: 0; }",
    );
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
    expect(kit).toContain(
      "a.fd-link { text-decoration: underline dotted 1px; text-underline-offset: 0.3em; }",
    );
  });

  it("keeps a segmented control as wide as its options while they fit one row", () => {
    expect(kit).toMatch(
      /\.fd-seg \{ display: flex; flex-wrap: wrap; gap: 1px; width: fit-content; max-width: 100%;/,
    );
  });
});

describe("an assist column beside its lead", () => {
  // jsdom lays nothing out: the rule is checked here, the widths in the e2e layout specs (the Workbench at 1280)
  it.each(["m", "l", "xl", "xxl"] as const)(
    "takes its share of the columns in the width class %s, never under its 24rem: the lead takes the rest",
    (from) => {
      const block = kit.slice(
        kit.indexOf(`  .fd-cols-${from}:not([data-stacked]) {\n    flex-direction: row;`),
      );
      const rules = block.slice(0, block.indexOf("\n  }\n"));
      expect(rules).toContain(
        "& > .fd-col-assist { flex: 0 0 max(var(--assist-min), var(--assist-share)); }",
      );
      // one that holds a table is as wide as its table needs on one line (--fd-assist-need, Table measures it; 40rem at
      // least) where the lead keeps at least as much, else half the row; where the row does not hold two such columns of
      // 40rem, its share: never the room in part, which left the lead at its least beside a table that stacked even so
      // (580px of a 1172px main at 1440)
      expect(rules).toContain(
        "& > .fd-col-assist:has(.fd-table, .fd-axis) { flex-basis: max(var(--assist-min), var(--assist-share), min(var(--fd-assist-need, var(--assist-table)), (100% - var(--space-4)) / 2, (100% - 2 * var(--assist-table) - var(--space-4)) * 1000)); }",
      );
      // its table measured (data-need): that need and no more where the row holds two such columns; its share where it
      // does not (the step: under 0 where it holds them, over the rest within a pixel of where it does not). At 3440 the
      // runs stood 952px beside a run whose reasons wrapped, where 726px hold them
      expect(rules).toContain(
        "& > .fd-col-assist[data-need]:has(.fd-table, .fd-axis) { flex-basis: max(var(--assist-min), min(var(--fd-assist-need), (100% - var(--space-4)) / 2, (100% - 2 * var(--assist-table) - var(--space-4)) * 1000), min(var(--assist-share), (2 * var(--assist-table) + var(--space-4) - 100%) * 1000)); }",
      );
    },
  );

  it("names the rule in the README, and the lead's least width is no token of its own any more", () => {
    expect(read("README.md").replace(/\s+/g, " ")).toContain(
      "cells on one line (Table measures it, its text whole too: `--fd-assist-need`, never under `--assist-min`; one not measured, `--assist-table`) where the lead keeps at least as much, else half the row, and no more than that need",
    );
    expect(read("README.md").replace(/\s+/g, " ")).toContain(
      "the columns stand under each other as below their class (`data-stacked`, which Table sets)",
    );
    expect(read("README.md")).toContain(
      "never the narrower column for the sake of a list beside it",
    );
    // bars on a shared scale (a call's timeline) read as a table's rows: they take the same room
    expect(read("README.md")).toContain("So does an assist that holds bars on\na shared scale (an `Axis`: the timeline beside an LLM call)");
    expect(tokens).not.toContain("--lead-min");
    expect(kit).not.toContain("--lead-min");
  });
});

describe("a line cut at its place's end (Text cut)", () => {
  it("is one line with an ellipsis, wrapping instead in a table's stacked rows", () => {
    render(<Text cut>called list_things with a long list of arguments</Text>);
    expect(screen.getByText(/called list_things/)).toHaveClass("fd-text-cut");
    expect(kit).toContain(
      ".fd-text-cut { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
    );
    expect(kit).toContain(
      ".fd-table-stack .fd-text-cut { overflow: visible; white-space: normal; overflow-wrap: anywhere; }",
    );
  });

  it("is plain text without it", () => {
    render(<Text>a few words</Text>);
    expect(screen.getByText("a few words")).not.toHaveClass("fd-text-cut");
  });
});

describe("a field", () => {
  it("stands its label over its control and its help under it, in every form at every width: there is no label column", () => {
    render(
      <>
        <Field
          label="http://llm.test:11434/v1 · Main model"
          group
          help="the model the jobs use"
        >
          <Button onClick={() => {}}>pick</Button>
        </Field>
        <Field label="name">
          <Input defaultValue="" />
        </Field>
      </>,
    );
    const group = screen.getByRole("group", {
      name: "http://llm.test:11434/v1 · Main model",
    });
    expect(group.className).toBe("fd-field");
    expect([...group.children].map((c) => c.className)).toEqual([
      "fd-field-label",
      "fd-btn",
      "fd-field-help",
    ]);
    expect(
      screen.getByLabelText("name").closest(".fd-field")!.firstElementChild,
    ).toHaveClass("fd-field-label");
    expect(kit).toContain(
      ".fd-field { min-width: 0; display: flex; flex-direction: column; gap: 6px; }",
    );
    for (const gone of [
      "fd-field-over",
      "@container fd-fields",
      "--label-col",
    ]) {
      expect(kit).not.toContain(gone);
      expect(tokens).not.toContain(gone);
    }
  });

  it("is a cell of the field grid: as many cells to a row as fit at --field-min, the cells of a row sharing it, a part that is no field a row of its own", () => {
    // the fields of a short group share the row: no cells at the left with the rest of the row empty
    expect(kit).toContain(":is(.fd-form-cols, .fd-form) > * { flex: 1 1 var(--field-min); min-width: 0; }");
    expect(kit).not.toContain("--fd-form-cells");
    expect(kit).not.toContain("--field-max");
    expect(tokens).not.toContain("--field-max");
    expect(tokens).toContain("--field-min: 24rem;");
    expect(kit).toContain(
      ".fd-form-cols > :not(.fd-field), :is(.fd-form-cols, .fd-form) > .fd-field-all { flex-basis: 100%; }",
    );
    expect(read("README.md")).toContain(
      "as many cells as fit at `--field-min` each, and the cells of a row share",
    );
  });
});

describe("the page head and the notice", () => {
  it("the head's title and note run the whole line (no measure), the notice's text takes the notice's width; the head's buttons stand at the page's right edge, the notice's right after its text", () => {
    expect(kit).toMatch(/\.fd-head h1 \{ flex: 1 1 0; max-width: 100%;/);
    expect(kit).not.toMatch(/\.fd-head h1 \{[^}]*--measure-prose/);
    expect(kit).not.toMatch(/\.fd-head-under \{[^}]*max-width/);
    expect(read("README.md")).toContain(
      "The title, the `meta` and the `note` run the whole line",
    );
    expect(kit).toMatch(/\.fd-head-actions \{[^}]*margin-left: auto;/);
    expect(kit).toMatch(/\.fd-notice \{[^}]*justify-content: flex-start;/);
    // a notice's text wrapped at 46rem left half of a wide notice empty
    expect(kit).toMatch(
      /\.fd-notice-text \{ flex: 1 1 320px; min-width: 0; display: flex;/,
    );
    expect(read("README.md")).toContain(
      "A `Notice`'s text takes the notice's width, its action right after it.",
    );
  });

  it("the title shows whole beside its buttons at every width, wrapping between its words, never standing past the left edge", () => {
    // it takes the room the way back and the buttons leave and wraps there, never narrower than its longest word (no
    // min-width: 0), held to the line (max-width: 100 %), its lines balanced. Cut at its end on one line, a rule's name read
    // "BATTERY LOW AND DI…" at 390 (lane 6 review, round 2: the whole title must show)
    const wide = kit.match(/\.fd-head h1 \{[^}]*\}/)![0];
    expect(wide).toContain("flex: 1 1 0; max-width: 100%;");
    expect(wide).toContain("overflow-wrap: break-word; text-wrap: balance;");
    for (const cut of ["min-width: 0", "white-space: nowrap", "overflow: hidden", "text-overflow: ellipsis"]) expect(wide).not.toContain(cut);
    expect(kit).toContain(".fd-head-title { flex: 1 1 0; max-width: 100%; display: flex;");
    // a tablet's and a phone's blocks change only its size
    const phone = kit.slice(kit.indexOf("@media (max-width: 760px)"));
    expect(phone).toContain(".fd-head h1 { font-size: 1.125rem; }");
    render(<PageHeader title="Battery below half and discharging" />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveAttribute("title", "Battery below half and discharging");
  });
});

describe("the bottom bar", () => {
  // the pages of a tablet and a phone: every window under 1024px
  const bar = kit.slice(
    kit.indexOf("@media (max-width: 1023px) {\n  .fd { padding-bottom"),
  );
  const tablet = kit.slice(
    kit.indexOf("@media (min-width: 761px) and (max-width: 1023px) {"),
  );
  const until = (css: string) => css.slice(0, css.indexOf("\n}\n"));

  it("shows four whole items (three at 360px or less) and comes to rest on an item's edge", () => {
    expect(kit).toMatch(
      /\.fd-bottom \{[^}]*grid-auto-columns: minmax\(calc\(100% \/ 4\), max-content\);[^}]*scroll-snap-type: x mandatory;/,
    );
    expect(kit).toMatch(/\.fd-bottom-item \{ scroll-snap-align: start;/);
    expect(kit).toMatch(
      /@media \(max-width: 22\.5em\) \{ \.fd-bottom \{ grid-auto-columns: minmax\(calc\(100% \/ 3\), max-content\); \} \}/,
    );
  });

  it("stands for the rail's list below 1024px, so a tablet's main has the whole width of the window", () => {
    expect(kit).toContain(".fd-bottom { display: none; }");
    expect(until(bar)).toContain(".fd-rail .fd-nav { display: none; }");
    expect(until(bar)).toContain(
      ".fd { padding-bottom: calc(var(--bottom-bar) + env(safe-area-inset-bottom)); }",
    );
    // the bar's own rules are in that block, not only a phone's
    expect(until(bar)).toMatch(
      /\.fd-bottom \{[^}]*grid-auto-columns: minmax\(calc\(100% \/ 4\), max-content\);/,
    );
    expect(read("README.md")).toContain(
      "the pages are the bottom bar, so main has the whole width of the window",
    );
  });

  it("puts a soft edge on the side that has more pages where the bar scrolls sideways", () => {
    // the scroll shadows: a cover in the page colour that scrolls with the items over a shade that stays at the edge
    expect(until(bar)).toContain(
      "linear-gradient(to right, var(--bg) 30%, transparent) left center / 32px 100% no-repeat local",
    );
    expect(until(bar)).toContain(
      "linear-gradient(to right, var(--scroll-edge), transparent) left center / 14px 100% no-repeat scroll",
    );
    expect(until(bar)).toContain(
      "linear-gradient(to left, var(--scroll-edge), transparent) right center / 14px 100% no-repeat scroll",
    );
  });

  it("on a tablet the rail is a band over main, every page of the bar in view, and the panes still scroll on their own", () => {
    const band = until(tablet);
    expect(band).toContain(".fd { flex-direction: column; }");
    expect(band).toMatch(
      /\.fd-rail \{ flex: none; flex-direction: row;[^}]*border-right: 0; border-bottom: 1px solid var\(--line\); \}/,
    );
    expect(band).toMatch(
      /\.fd-rail \.fd-gauges \{ order: 2; flex: 1 0 100%; display: grid;/,
    );
    expect(band).toContain(".fd-main { flex: 1 1 0; min-height: 0; }");
    expect(band).toContain(
      ".fd-bottom { grid-auto-columns: minmax(max-content, 1fr); scroll-snap-type: none; }",
    );
    // the page itself does not scroll there, as it does on a phone
    expect(band).not.toContain("scroll-timeline");
  });
});

describe("a conversation in an assist column (Scroll fill)", () => {
  it("keeps its limit where it stands alone and beside the lead is as tall as its content, up to what the column leaves", () => {
    const { container } = render(
      <Scroll fill max="24rem" label="conversation">
        <p>hello</p>
      </Scroll>,
    );
    const box = container.querySelector(".fd-scroll")!;
    expect(box).toHaveClass("fd-scroll-fill");
    // the limit is a custom property, so the column can lift it
    expect((box as HTMLElement).style.getPropertyValue("--fd-scroll-max")).toBe(
      "24rem",
    );
    expect((box as HTMLElement).style.maxHeight).toBe("");
    expect(kit).toContain(
      ".fd-scroll-fill { max-height: var(--fd-scroll-max); }",
    );
    // a column that holds a conversation is as tall as its content up to the window's height, as any framed column; there
    // the conversation scrolls in what its column leaves, the composer at the foot
    expect(kit).toContain(
      "& > .fd-col-assist:has(.fd-scroll-fill) :is(.fd-pane-scroll, .fd-pane-scroll :has(.fd-scroll-fill)) { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }",
    );
    expect(kit).toContain(
      "& > .fd-col-assist .fd-scroll-fill { flex: 0 1 auto; min-height: 0; max-height: none; }",
    );
    expect(kit).not.toContain(".fd-pane-bare, :has(.fd-scroll-fill))");
    expect(read("README.md")).toContain("`Scroll fill`");
  });

  it("is a plain limit without fill", () => {
    const { container } = render(
      <Scroll max="24rem">
        <p>hello</p>
      </Scroll>,
    );
    const box = container.querySelector(".fd-scroll") as HTMLElement;
    expect(box).not.toHaveClass("fd-scroll-fill");
    expect(box.style.maxHeight).toBe("24rem");
  });
});

describe("contrast", () => {
  it("draws a button or a field that cannot be used with a dashed frame, its text in the text colour, never see-through", () => {
    render(
      <Button disabled onClick={() => {}}>
        run
      </Button>,
    );
    expect(screen.getByRole("button", { name: "run" })).toBeDisabled();
    expect(kit).toMatch(
      /\.fd-btn\[disabled\], \.fd-btn\[aria-disabled="true"\] \{ border-style: dashed;[^}]*color: var\(--text\);/,
    );
    expect(kit).toMatch(
      /\.fd-input:disabled, \.fd-select:disabled, \.fd-textarea:disabled \{ border-style: dashed;[^}]*color: var\(--text\);/,
    );
    expect(kit).not.toMatch(/\.fd-btn[^{,]*\[disabled\][^{]*\{[^}]*opacity/);
    expect(kit).not.toMatch(
      /\.fd-(input|select|textarea):disabled[^{]*\{[^}]*opacity/,
    );
  });

  it("draws a switch or a checkbox that cannot be used dashed as well, never faded", () => {
    expect(kit).toContain(
      ".fd-switch:disabled::before { border-style: dashed; }",
    );
    expect(kit).toContain(
      ".fd-check input:disabled { border-style: dashed; cursor: not-allowed; }",
    );
    expect(kit).not.toMatch(/\.fd-switch:disabled[^{]*\{[^}]*opacity/);
    expect(kit).not.toMatch(/\.fd-check input:disabled[^{]*\{[^}]*opacity/);
  });

  // WCAG 2 relative luminance and contrast ratio of two #rrggbb colours
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  // the dark scheme (:root), the light one the system asks for, and the light one picked by hand (.fd-light)
  const schemes = [
    tokens.slice(0, tokens.indexOf("@media (prefers-color-scheme: light)")),
    ...tokens
      .split("@media (prefers-color-scheme: light)")[1]
      .split(".fd-light {"),
  ];

  it("has no muted text colour: what matters less is told by weight, size and font, never by a greyer text", () => {
    expect(tokens).not.toContain("--dim");
    expect(kit).not.toContain("--dim");
    expect(kit).not.toContain(".fd-dim");
    // every text colour is the text colour or a tone's: no grey of its own, and nothing that carries words made see-through
    const colours = new Set(
      [...kit.matchAll(/[^-]color: ([^;}]+)/g)].map((m) => m[1].trim()),
    );
    expect([...colours].sort()).toEqual([
      "inherit",
      "var(--crit-text)",
      "var(--info-text)",
      "var(--ok-text)",
      "var(--on-fill)",
      "var(--text)",
      "var(--warn-text)",
    ]);
    expect(kit).toContain(
      ".fd-seg-item:disabled { background: var(--panel); outline: 1px dashed var(--line-strong); outline-offset: -1px; color: var(--text); cursor: not-allowed; }",
    );
    expect(kit).not.toMatch(/\.fd-seg-item:disabled[^{]*\{[^}]*opacity/);
  });

  it.each(
    ["dark", "light (system)", "light (picked)"].map(
      (name, i) => [name, i] as const,
    ),
  )(
    "gives every text colour 4.5:1 or more on every surface in the %s scheme",
    (_, i) => {
      const token = (name: string) =>
        schemes[i].match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1];
      for (const text of [
        "text",
        "ok-text",
        "warn-text",
        "crit-text",
        "info-text",
      ]) {
        for (const surface of ["bg", "panel", "band", "raised"]) {
          expect({
            text,
            surface,
            ratio: ratio(token(text), token(surface)) >= 4.5,
          }).toEqual({ text, surface, ratio: true });
        }
      }
    },
  );
});

describe("a planned cell", () => {
  it("is a hollow cell with a solid outline in the text colour, in the strip and in its key, never dashed", () => {
    expect(kit).toContain(
      ".fd-cell-next { background: transparent; box-shadow: inset 0 0 0 clamp(1px, round(down, 100cqi / var(--fd-cells-n, 1) / 6, 1px), 2px) var(--text); }",
    );
    // the strip is the container its cells' width is read from: 2px on cells about 9 px wide or more, 1px on a narrower strip
    expect(kit).toContain(".fd-cells-planned { container-type: inline-size; }");
    expect(kit).toMatch(
      /\.fd-lamp-next \{ background: transparent; box-shadow: inset 0 0 0 2px var\(--text\); \}/,
    );
    expect(kit).not.toMatch(/\.fd-(cell|lamp)-next \{[^}]*dashed/);
  });
});

describe("the clock", () => {
  it("shares its columns between its lanes from 40rem, the axis taking what the names and notes leave", () => {
    expect(kit).toContain(".fd-clock { container: fd-clock / inline-size; }");
    expect(kit).toContain("@container fd-clock (width >= 40rem) {");
    expect(kit).toContain(
      ".fd-clock-lanes { display: grid; grid-template-columns: fit-content(190px) minmax(min-content, 1fr) auto; column-gap: var(--space-5); }",
    );
    // every lane spans the clock and takes its columns (subgrid), after the same columns as the fallback
    expect(kit).toMatch(
      /\.fd-clock-lanes > \.fd-lane \{\s*grid-column: 1 \/ -1;\s*display: grid;[^}]*grid-template-columns: fit-content\(190px\) minmax\(min-content, 1fr\) auto;\s*grid-template-columns: subgrid;\s*\}/,
    );
    // the axis at least 6px a cell (not the 2px "now" mark), so the least axis follows its cells
    expect(kit).toContain(".fd-lane .fd-cell:not(.fd-cell-now) { min-width: 6px; }");
    // the note: its times keep their line and go under the result where the two do not fit
    expect(kit).toContain(
      ".fd-lane-note { flex: 1 1 100%; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--space-1) var(--space-3); }",
    );
    expect(kit).toContain(".fd-lane-note .fd-meta { white-space: nowrap; }");
    // narrower than 40rem: the name, the axis and the note each a line
    expect(kit).toContain(".fd-lane-name { flex: 1 1 100%;");
    expect(kit).toContain(".fd-lane .fd-cells { flex: 1 1 100%; }");
    // the old fixed widths are gone
    expect(kit).not.toMatch(/\.fd-lane[^{]*\{[^}]*(380px|340px)/);
    expect(read("README.md")).toContain("The lanes of the clock (`Clock`) share their columns where it has 40rem");
  });
});

describe("a chart's colours", () => {
  it("are the text colour for the numbers and the line colour for the grid, both reached by the kit's CSS", () => {
    // the ticks take the chart's colour (their fill is currentColor), so the chart is in the text colour
    expect(kit).toMatch(/\.fd-chart \{[^}]*color: var\(--text\);/);
    // recharts gives the grid's class to each line, inside .recharts-cartesian-grid: the rule reaches the lines themselves
    expect(kit).toContain(
      ".fd-chart .recharts-cartesian-grid line { stroke: var(--line); }",
    );
    expect(kit).not.toContain(".fd-chart-grid line {");
  });
});

describe("a panel's head over its body", () => {
  it("stands over the body's sticky cells, so a comparison's sticky first column leaves its line whole", () => {
    expect(kit).toMatch(/\.fd-panel-head \{ position: relative; z-index: 2;/);
    expect(kit).toContain(
      ".fd-table-fit :is(th, td):first-child { position: sticky; left: 0; z-index: 1;",
    );
  });
});

describe("the type floor", () => {
  // every rem size a rule sets: font-size, the size in a font shorthand (not its line height), a clamp's least size
  const sizes = (css: string) =>
    [
      ...[...css.matchAll(/font-size:\s*([\d.]+)rem/g)].map((m) => m[1]),
      ...[...css.matchAll(/font:\s*(?:\d{3}\s+)?(?:clamp\()?([\d.]+)rem/g)].map(
        (m) => m[1],
      ),
    ].map(Number);

  it.each([
    ["kit.css", kit],
    ["tokens.css", tokens],
  ])("%s sets no text under 0.9375rem (15px)", (_, css) => {
    const found = sizes(css);
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter((size) => size < 0.9375)).toEqual([]);
  });
});

describe("prose that wraps", () => {
  it("never leaves one short word alone on a paragraph's last line, anywhere, and leaves a line that must not wrap whole", () => {
    // the style is inherited from the app's root; the wrap mode (nowrap) stays each element's own
    expect(kit).toContain(".fd { text-wrap-style: pretty; }");
    expect(kit).not.toContain(
      ".fd p, .fd-field-help, .fd-kv dd, .fd-md li { text-wrap: pretty; }",
    );
    // not set on every element one by one
    expect(kit).not.toMatch(/\*\s*\{[^}]*text-wrap/);
  });
});

describe("a list of names and values", () => {
  it("follows its pairs on the line, each as wide as it is, a regular gap apart, the next line taking the rest", () => {
    // a value is as wide as it is, not a share of the row: four short facts stood a quarter of a wide screen apart
    expect(kit).toContain(
      ".fd-kv { margin: 0; display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-7); font: 400 0.9375rem/1.375rem var(--font-mono); }",
    );
    expect(kit).toContain(
      ".fd-kv-pair { display: flex; gap: var(--space-3); min-width: 0; max-width: 100%; }",
    );
    expect(kit).toContain(
      ".fd-kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }",
    );
    const { container } = render(
      <KeyValue
        items={[
          ["model", "qwen3"],
          ["endpoint", "http://gpu-box:8080/v1"],
        ]}
      />,
    );
    const pairs = [...container.querySelectorAll(".fd-kv > .fd-kv-pair")];
    expect(pairs.map((p) => [...p.children].map((c) => c.tagName))).toEqual([
      ["DT", "DD"],
      ["DT", "DD"],
    ]);
    expect(pairs[1]).toHaveTextContent("endpointhttp://gpu-box:8080/v1");
    expect(read("README.md")).toContain(
      "the pairs follow each other on the line",
    );
  });
  it("stands the pairs under each other as a table's rows in a narrow place (a records detail, a phone): the names in a column, each value beside its name", () => {
    expect(kit).toMatch(
      /@container fd-kv \(width < 26rem\) \{\s*\.fd-kv \{ display: grid; grid-template-columns: fit-content\(45%\) minmax\(0, 1fr\); gap: var\(--space-2\) var\(--space-3\); \}\s*\.fd-kv-pair \{ display: grid; grid-column: 1 \/ -1; grid-template-columns: subgrid; \}/,
    );
    // no name stands over its value any more
    expect(kit).not.toContain(
      ".fd-kv-pair { flex-direction: column; gap: 0; }",
    );
    expect(read("README.md")).toContain(
      "the pairs are the rows of a table, the names in a column and each value beside its name",
    );
  });
  it("asks the width of its own box, not of the main area around it (an unnamed query asks the nearest container)", () => {
    expect(kit).toContain(
      ".fd-kv-box { container: fd-kv / inline-size; min-width: 0; }",
    );
    expect(kit).not.toMatch(/@container \(width < 26rem\)/);
    const { container } = render(
      <KeyValue
        items={[
          ["model", "qwen3"],
          ["endpoint", "http://gpu-box:8080/v1"],
        ]}
      />,
    );
    const box = container.firstElementChild as HTMLElement;
    expect(box.className).toBe("fd-kv-box");
    expect(box.firstElementChild?.tagName).toBe("DL");
    expect(box.firstElementChild?.className).toBe("fd-kv");
  });
});

describe("a panel's note", () => {
  it("puts a sentence on how to read the panel under its head in sans and the text colour, apart from the mono meta beside the title", () => {
    render(
      <Panel
        title="Speed"
        meta="3 runs"
        note="tokens per second and time to the first token"
      >
        rows
      </Panel>,
    );
    const note = screen.getByText(
      "tokens per second and time to the first token",
    );
    expect(note.tagName).toBe("P");
    expect(note).toHaveClass("fd-panel-note");
    expect(note).not.toHaveClass("fd-meta");
    expect(note.closest(".fd-meta")).toBeNull();
    expect(screen.getByText("3 runs")).toHaveClass("fd-meta");
    expect(kit).toMatch(
      /\.fd-panel-note \{ margin: 0; padding: var\(--space-3\) var\(--space-5\) 0; color: var\(--text\); \}/,
    );
  });
});

describe("Address", () => {
  it("offers a line break only after a separator of the address, never inside :// nor inside a name or a number", () => {
    const { container } = render(
      <Meta>
        <Address>{"http://host-a.lan:11434/v1/chat?x=1&y=2"}</Address>
      </Meta>,
    );
    // the text reads as the address, whole
    expect(container.textContent).toBe("http://host-a.lan:11434/v1/chat?x=1&y=2");
    // the pieces between break chances: each ends at a separator, "://" stays with the scheme
    const pieces: string[] = [""];
    container.querySelector(".fd-meta > .fd-address")!.childNodes.forEach((n) => {
      if (n.nodeName === "WBR") pieces.push("");
      else pieces[pieces.length - 1] += n.textContent;
    });
    expect(pieces).toEqual(["http://", "host-a.", "lan:", "11434/", "v1/", "chat?", "x=", "1&", "y=", "2"]);
  });

  it("each piece is a box of its own, so a hyphen inside a name is no place for a line to break", () => {
    const { container } = render(<Address>{"http://host-a.lan:11434/v1"}</Address>);
    const boxes = Array.from(container.querySelectorAll(".fd-address > span"));
    expect(boxes.map((b) => b.textContent)).toEqual(["http://", "host-a.", "lan:", "11434/", "v1"]);
    expect(kit).toContain(".fd-address > span { display: inline-block; max-width: 100%; overflow-wrap: anywhere;");
  });

  it("an address with no separator is one piece", () => {
    const { container } = render(<Address>{"localhost"}</Address>);
    expect(container.querySelectorAll("wbr")).toHaveLength(0);
    expect(container.textContent).toBe("localhost");
  });

  it("is in the rule book, and every address the app shows goes through it", () => {
    const readme = read("README.md").replace(/\s+/g, " ");
    expect(readme).toContain("`Address` shows an address (a URL): where its line ends it breaks after a separator");
    const page = (f: string) => readFileSync(resolve(process.cwd(), "src", f), "utf8");
    expect(page("pages/Benchmarks.tsx")).toContain("<Address>{model.base_url}</Address>");
    expect(page("pages/Benchmarks.tsx")).toContain("<Address>{b.base_url}</Address>");
    expect(page("pages/logs/CallDetail.tsx")).toContain("<Address>{call.base_url}</Address>");
    expect(page("components/SchemaForm.tsx")).toContain("<Address>{fields.url}</Address>");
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
    const parts = [...container.querySelectorAll(".fd-whole")].map(
      (p) => p.textContent,
    );
    expect(parts).toEqual(["ran 5m ago", " · next in 3h", " · 3 tool calls"]);
    expect(container.textContent).toBe(
      "ran 5m ago · next in 3h · 3 tool calls",
    );
    // a part breaks only inside itself when it is longer than its place; the line breaks between parts
    expect(kit).toMatch(/\.fd-whole \{[^}]*display: inline-block/);
  });

  it("one part is shown alone, with no dot", () => {
    const { container } = render(<Parts>{"v9.9.9"}</Parts>);
    expect(container.textContent).toBe("v9.9.9");
  });

  it("as text, glues each dot to the part before with a no-break space and leaves empty parts out", () => {
    expect(
      partsText("exit code 1", null, "", false, "0.2 s", undefined, "19 B"),
    ).toBe(
      ["exit code 1", "0.2 s", "19 B"].join(`${String.fromCharCode(0xa0)}· `),
    );
    expect(partsText("alone")).toBe("alone");
    expect(partsText()).toBe("");
  });
});

describe("the rules of the second review", () => {
  it("a text box is as tall as its text, three lines at least and 24 at most", () => {
    const at = kit.indexOf(".fd-textarea { display");
    const box = kit.slice(at, kit.indexOf("}", at));
    for (const part of [
      "field-sizing: content",
      "min-height: calc(3lh + 22px)",
      "max-height: calc(24lh + 22px)",
    ])
      expect(box).toContain(part);
  });

  it("a control in a band head is the small size, so it keeps clear of the band's rules", () => {
    expect(kit).toContain(
      ".fd-panel-head :is(.fd-btn, .fd-input, .fd-select) { min-height: 32px; }",
    );
    expect(kit).toContain(".fd-panel-head .fd-btn-icon { min-width: 32px; }");
  });

  it("every message starts at the column's start; the owner's is the framed one, at most 85%", () => {
    expect(kit).toContain(
      ".fd-msg-you { align-self: flex-start; align-items: flex-start; max-width: 85%; }",
    );
  });

  it("a switch that is off is framed in the text colour", () => {
    expect(kit).toMatch(
      /\.fd-switch::before \{[^}]*border: 1px solid var\(--text\)/,
    );
  });
});

describe("Counters beside", () => {
  it("without beside is the row of counters alone", () => {
    const { container } = render(
      <Counters flush>
        <Counter value={3} label="on" />
      </Counters>,
    );
    expect(container.firstElementChild).toHaveClass(
      "fd-counters",
      "fd-counters-flush",
    );
    expect(container.querySelector(".fd-counters-band")).toBeNull();
  });

  it("puts what the counters add up to beside them in one band, the counters at their own width", () => {
    const { container } = render(
      <Counters
        flush
        beside={<Cells cells={["ok", "next"]} label="tools" />}
        width="100%"
      >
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
    expect(kit).toContain(
      ".fd-counters-band { container: fd-band / inline-size; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-5) var(--space-7); }",
    );
    expect(kit).toContain(
      ".fd-counters-band > .fd-counters { flex: 1 1 auto; }",
    );
    expect(kit).toContain(
      ".fd-counters-beside { flex: 1000 1 24rem; min-width: 0; display: flex; flex-direction: column; gap: var(--space-2); }",
    );
  });

  it("in a wide band the strip takes all the room after the counters, and a panel that holds the band is as wide as its place", () => {
    // v0.20.0 stopped the strip at the prose measure and the panel at 95rem: half of a 3440px screen stayed empty
    const { container } = render(
      <Panel pad>
        <Counters beside={<Cells cells={["ok"]} label="tools" />}>
          <Counter value={1} label="on" />
        </Counters>
      </Panel>,
    );
    expect(
      container.querySelector(".fd-panel > .fd-panel-pad > .fd-counters-band"),
    ).not.toBeNull();
    expect(kit).not.toContain("@container fd-band (width >= 80rem)");
    expect(kit).not.toContain(".fd-panel:has(> .fd-counters-band");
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
    expect(
      container.querySelector(".fd-hero > .fd-hero-body > .fd-counters"),
    ).not.toBeNull();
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
    expect(kit).toContain(
      ".fd-hero { display: flex; flex-direction: column; gap: var(--space-4);",
    );
  });
});

describe("a cut link at its least", () => {
  it("asks for no room, so a long name is cut by a squeezed column instead of widening it; a name of several words keeps its longest word where a table wraps", () => {
    // the name's track: the whole name where its room holds it, nothing at its least (a job's or summary's name wraps instead)
    expect(kit).toContain(
      ".fd-entity-link:not(.fd-name) { display: inline-grid; grid-template-columns: auto minmax(0, max-content); }",
    );
    // in a tight table a name of several words wraps between them, so its track keeps the longest word
    expect(kit).toContain(
      ".fd-table-wrap[data-tight] > .fd-table td .fd-entity-link:has(> .fd-entity-text > .fd-entity-word) { grid-template-columns: auto minmax(min-content, max-content); }",
    );
    expect(read("README.md")).toContain(
      "it asks for no room at its\nleast, so a long name never makes its cell, its column or its line wider than its place: a squeezed column cuts it",
    );
  });
});

describe("an icon in a line of text", () => {
  it("stands centred on the line's capitals, not on its baseline (a card's title)", () => {
    expect(kit).toContain(
      ".fd-icon { flex: none; vertical-align: calc((1cap - 16px) / 2); }",
    );
  });
});

describe("a time stamp in a table", () => {
  it("stands its day over its time, each whole, and puts them on one line where the table stacks or its cells are on one line", () => {
    const { container } = render(
      <Stamp day={<a href="#/logs/llm">Dec 8</a>} time="09:54:07 AM" />,
    );
    const parts = [...container.querySelectorAll(".fd-stamp > .fd-meta")].map(
      (p) => p.textContent,
    );
    expect(parts).toEqual(["Dec 8", "09:54:07 AM"]);
    expect(screen.getByRole("link", { name: "Dec 8" })).toHaveAttribute(
      "href",
      "#/logs/llm",
    );
    expect(kit).toContain(
      ".fd-stamp { display: flex; flex-direction: column; gap: var(--space-1); }",
    );
    expect(kit).toContain(".fd-stamp > * { white-space: nowrap; }");
    const stacked = kit.slice(
      kit.indexOf(
        "@container (width < 640px) or style(--fd-stacked: 1) {\n  .fd-table-stack, .fd-table-stack tbody { display: block; }",
      ),
    );
    expect(stacked).toMatch(
      /^@container \(width < 640px\) or style\(--fd-stacked: 1\) \{[^@]*\.fd-table-stack \.fd-stamp \{ flex-direction: row; flex-wrap: wrap; column-gap: var\(--space-2\); \}/,
    );
    const oneLine = kit.slice(
      kit.indexOf(
        "@container (width >= 640px) {\n  .fd-table-wrap > .fd-table { --fd-one-line: 1; }",
      ),
    );
    expect(oneLine.slice(0, oneLine.indexOf("\n}\n"))).toContain(
      ".fd-table .fd-stamp { flex-direction: row; flex-wrap: wrap; column-gap: var(--space-2); }",
    );
  });
});

describe("cards in a panel", () => {
  it("are the panel's rows: no frame of their own inside the panel's, a hairline between them", () => {
    expect(kit).toContain(".fd-panel > .fd-cards:has(> .fd-card) { gap: 0; }");
    expect(kit).toContain(
      ".fd-panel > .fd-cards > .fd-card { border-width: 1px 0 0; border-color: var(--line); }",
    );
    // after the general card rule, so it wins
    expect(kit.indexOf(".fd-panel > .fd-cards > .fd-card {")).toBeGreaterThan(
      kit.indexOf(".fd-card { container-type"),
    );
  });
});

describe("the rules of the last review", () => {
  it("a search box in a page head's row of fields fills its field, so no gap opens beside it (the app log)", () => {
    const tools = kit.slice(
      kit.indexOf(
        ".fd-head-sticky:has(> .fd-head-tools > .fd-toolbar) > .fd-head-tools {",
      ),
    );
    // inside the head-tools block of the media query, which its closing brace ends
    const block = tools.slice(0, tools.indexOf("\n  }"));
    expect(block).toContain(
      "& .fd-field > .fd-input { min-width: calc(var(--fd-placeholder, 0ch) + 2 * var(--space-3) + 2px); max-width: none; }",
    );
  });

  it("a filter bar's search field is as wide as the control measure, so the filters stand together (it was 1500px at 1920)", () => {
    const tools = kit.slice(
      kit.indexOf(
        ".fd-head-sticky:has(> .fd-head-tools > .fd-toolbar) > .fd-head-tools {",
      ),
    );
    const block = tools.slice(0, tools.indexOf("\n  }"));
    // it asks the row for 12rem and grows to the measure: it gives up room before a select wraps (MCP at 768: three rows)
    expect(block).toContain(
      "& .fd-field:has(> .fd-input) { min-width: min-content; max-width: var(--measure-control); flex: 1 1 12rem !important; }",
    );
    expect(block).toContain(
      "& .fd-field:has(> .fd-select) { min-width: max-content; flex: 0 0 auto !important; }",
    );
    expect(read("README.md")).toContain(
      "the search field is as\n  wide as `--measure-control`",
    );
    expect(read("README.md")).toContain("The search field asks the row for 12rem only and grows");
  });

  it("on a phone a filter bar's fields fill its rows: the search field alone, the selects two to a row where they fit", () => {
    const phone = kit.slice(
      kit.indexOf(
        "@media (max-width: 760px) {\n  .fd-head-tools > .fd-toolbar > .fd-field",
      ),
    );
    const block = phone.slice(0, phone.indexOf("\n}"));
    // the selects a page keeps together (an Inline in the bar) fill a row of their own as the bar's own fields do
    expect(block).toContain(
      ".fd-head-tools > .fd-toolbar > .fd-field, .fd-head-tools > .fd-toolbar > .fd-inline > .fd-field:has(> .fd-select) { flex: 1 1 12rem; }",
    );
    expect(block).toContain(".fd-head-tools > .fd-toolbar > .fd-inline:has(> .fd-field > .fd-select) { flex: 1 1 100%; }");
    expect(read("README.md").replace(/\s+/g, " ")).toContain("selects that belong together stand in an `Inline` in the bar and take the next row together");
    expect(block).toContain(
      ".fd-head-tools > .fd-toolbar > .fd-field:has(> .fd-input) { flex-basis: 100%; }",
    );
    expect(block).toContain(
      ".fd-head-tools > .fd-toolbar :is(.fd-input, .fd-select) { max-width: none; }",
    );
  });

  it("a comparison's cells start at the row's top, so the first lines of the runs side by side stand on one line", () => {
    expect(kit).toContain(".fd-table-fit td { vertical-align: top; }");
    const { container } = render(
      <Table fit head={["", "run 1", "run 7"]}>
        <Tr>
          <Td>speed</Td>
          <Td>1</Td>
          <Td>7</Td>
        </Tr>
      </Table>,
    );
    expect(container.querySelector("table")).toHaveClass("fd-table-fit");
  });

  it("a comparison wider than its place as a table stays a table: each row's name on a line over its values, which share the width in equal columns", () => {
    const start = kit.indexOf("/* A comparison (Table fit) wider than its place as a table");
    expect(start).toBeGreaterThan(0);
    const block = kit.slice(start, kit.indexOf("\n\n", start));
    // by the measure (Table sets data-crowded="names"), not by the place's width: one that fits is a table at every width
    expect(block).not.toContain("@container");
    expect(read("index.tsx")).toContain('box.setAttribute("data-crowded", "names")');
    expect(block).toContain(".fd-table-wrap:is([data-crowded=\"names\"], [data-crowded=\"values\"]) > table.fd-table.fd-table-fit { display: block; min-width: 0 !important; }");
    expect(block).toContain(
      ".fd-table-wrap:is([data-crowded=\"names\"], [data-crowded=\"values\"]) > table.fd-table.fd-table-fit tr { display: grid; grid-template-columns: repeat(var(--fd-compared, 1), minmax(0, 1fr)); }",
    );
    // the name takes the whole first line, no longer standing still at the start; the head has no row name
    expect(block).toContain(
      ".fd-table-wrap:is([data-crowded=\"names\"], [data-crowded=\"values\"]) > table.fd-table.fd-table-fit :is(th, td):first-child { grid-column: 1 / -1; position: static; background: none; padding-inline: var(--space-1); }",
    );
    // four things compared at 390 are 89px each: a cell keeps 4px at each side and a status's lamp stands 4px from its word,
    // so "running" stands whole beside its lamp; a status word never breaks inside itself, whatever the cell breaks
    expect(block).toContain("overflow-wrap: anywhere; padding-inline: var(--space-1); }");
    expect(block).toContain(".fd-table-wrap:is([data-crowded=\"names\"], [data-crowded=\"values\"]) > table.fd-table.fd-table-fit .fd-status { gap: var(--space-1); }");
    expect(kit).toContain(".fd-status { overflow-wrap: normal; }");
    expect(block).toContain(".fd-table-wrap:is([data-crowded=\"names\"], [data-crowded=\"values\"]) > table.fd-table.fd-table-fit thead th:first-child { display: none; }");
    // the column widths Table measured for a row of one line do not hold here, nor a number head's measure: a cell is as
    // wide as its column of the row's grid
    expect(block).toContain(".fd-table-wrap:is([data-crowded=\"names\"], [data-crowded=\"values\"]) > table.fd-table.fd-table-fit :is(th, td) { width: auto; min-width: 0 !important;");
    // after the comparison's own rules, so these win
    expect(start).toBeGreaterThan(kit.indexOf(".fd-table-fit :is(th, td):first-child { position: sticky;"));
    // no comparison stacks into blocks any more
    expect(kit).not.toContain(".fd-table-fit.fd-table-stack");
    expect(read("index.tsx")).not.toContain("fit with stack");
    const { container } = render(
      <Table fit head={["", "a", "b", "c"]}>
        <tbody />
      </Table>,
    );
    expect((container.querySelector("table") as HTMLElement).style.getPropertyValue("--fd-compared")).toBe("3");
    const { container: plain } = render(
      <Table head={["a", "b"]}>
        <tbody />
      </Table>,
    );
    expect((plain.querySelector("table") as HTMLElement).style.getPropertyValue("--fd-compared")).toBe("");
    expect(read("README.md")).toContain("In a place under 640px (a phone, a narrow pane) a comparison is a table as anywhere where its values at their least");
    expect(read("README.md")).toContain(
      "| S | under 640px | one column; tables of records stack, a comparison stays a table: where it does not fit so, each row's name over its values, which share the width, or, with a text among them wider than the place side by side, under each other |",
    );
  });

  it("a comparison is never stacked: its head (the links to the things compared) stands once over its rows at every width", () => {
    const { container } = render(
      <Table
        fit
        head={[
          "",
          { label: "Run #1", head: <a href="#/benchmarks/1">Run #1</a> },
        ]}
      >
        <Tr>
          <Td>speed</Td>
          <Td>1</Td>
        </Tr>
      </Table>,
    );
    expect(container.querySelector("table")).not.toHaveClass("fd-table-stack");
    expect(container.querySelector("thead th:nth-child(2) a")).toHaveAttribute(
      "href",
      "#/benchmarks/1",
    );
  });

  it("an input joined to a button keeps the room of its placeholder, a stored secret's words never cut", () => {
    expect(kit).toContain(
      ".fd-joined > .fd-input { min-width: calc(var(--fd-placeholder, 0ch) + 2 * var(--space-3) + 2px); }",
    );
    // after the general rule of a joined input, so its min-width wins
    expect(
      kit.indexOf(".fd-joined > .fd-input { min-width: calc("),
    ).toBeGreaterThan(
      kit.indexOf(".fd-joined > .fd-input, .fd-joined > .fd-select {"),
    );
    render(
      <Joined>
        <Input aria-label="value" placeholder="Saved — type to replace" />
        <Button>clear</Button>
      </Joined>,
    );
    const input = screen.getByLabelText("value");
    expect(input.parentElement).toHaveClass("fd-joined");
    expect(input.style.getPropertyValue("--fd-placeholder")).toBe("23ch");
  });

  it("every dialog is as wide as the others and keeps the page's side margin on a phone, wherever it stands", () => {
    expect(kit).toMatch(
      /dialog\.fd-dialog \{[^}]*width: min\(440px, calc\(100vw - 32px\)\); max-width: none;/,
    );
  });

  it("a panel inside another region is a well with a control's fill, written in the rule book", () => {
    expect(kit).toContain(".fd-panel-inset { background: var(--bg); }");
    expect(kit).toMatch(
      /\.fd-input, \.fd-select, \.fd-textarea \{[^}]*background: var\(--bg\);/,
    );
    const { container } = render(
      <Panel inset title="Tools">
        <Text>list_things</Text>
      </Panel>,
    );
    expect(container.querySelector("section")).toHaveClass(
      "fd-panel",
      "fd-panel-inset",
    );
    expect(read("README.md")).toContain(
      "A panel that stands inside another region is `Panel inset`",
    );
  });
});

describe("a table in a place of 640px or more", () => {
  const wide = kit.slice(
    kit.indexOf(
      "@container (width >= 640px) {\n  .fd-table-wrap > .fd-table { --fd-one-line: 1; }",
    ),
  );
  const block = wide.slice(0, wide.indexOf("\n}\n"));
  // two lines a row: in a place of 640px or more (and the same rules again, after them, for a table that stacks only where
  // it must under 640px: review-rules-r3 holds the two the same)
  const two = kit.slice(kit.indexOf("@container (width >= 640px) {\n  /* line: a table with a text"));
  const lines = two.slice(0, two.indexOf("\n}\n"));
  const free = ".fd-table-wrap:not([data-tight]) > "; // the one-line rules hold where the cells fit on one line

  it("stands every cell on one line, each column as wide as what it holds; the text takes the rest of the row, so a table of records spans its column and its buttons stand right before the text", () => {
    const one = ".fd-table-wrap:not([data-tight], [data-measure]) > .fd-table";
    expect(block).toContain(free + ".fd-table td { white-space: nowrap; }");
    expect(block).toContain(
      ".fd-table-wrap[data-measure] > .fd-table { width: max-content; }",
    );
    // the text, a paragraph or lines, takes the rest of the row (two texts share it evenly): at 3440 the audit log is no
    // strip at the left of an empty row
    expect(block).toContain(
      `${one} td.fd-fill { width: 100%; max-width: none; }`,
    );
    expect(block).toContain(
      `${one} tr:has(> td.fd-fill ~ td.fd-fill) > td.fd-fill { width: 50%; }`,
    );
    expect(block).not.toContain(
      `${one}:has(td.fd-fill :is(p, pre)) td.fd-fill { width: 100%; max-width: none; }`,
    );
    // a text of lines is measured at its longest line, not at the 40rem of a narrow place, so the column Table holds is the
    // column it shows and the same column of two tables stands at one x
    expect(block).toContain(
      `${free}.fd-table:not(:has(td.fd-fill :is(p, pre))) td.fd-fill { max-width: none; }`,
    );
    // the empty cell that takes the rest of the row stands after the last column only in a table with no text, no cut
    // line and no column that grows, and never in a comparison (it shares the row among its columns)
    const filler = `${one}:not(.fd-table-fit, :has(td.fd-cut, td.fd-fill, th.fd-th-grow))`;
    expect(block).toContain(
      `${filler} tr::after { content: ""; display: table-cell; width: 100%; }`,
    );
    expect(block).toContain(
      `${filler} tbody tr::after { border-top: 1px solid var(--line); }`,
    );
    expect(block).not.toContain(":not(:has(td.fd-cut, td.fd-fill :is(p, pre))) tr::after");
    // a column is held at its one-line width, and the empty cell after the last column takes nothing from it
    expect(kit).toContain(
      ".fd-table th { min-width: max(clamp(0px, (100cqi - var(--fd-rooms, 100vw)) * 1000, var(--fd-th-room, 0px)), var(--fd-th-fit, 0px)); }",
    );
    const readme = read("README.md").replace(/\s+/g, " ");
    expect(readme).toContain(
      "takes the rest of the row (two texts share it evenly), so a table of records spans its column at every width",
    );
    expect(readme).toContain("the row's buttons (run, add, explain) stand right before it, beside the facts they act on and the text they make");
    expect(readme).toContain("never a wide window's width away from them at the row's far end");
    expect(readme).not.toContain("stand at the row's end");
    expect(readme).not.toContain(
      "a text of lines (a check's last result, what an example does) is as wide as its longest line",
    );
  });

  it("tight, the text takes the rest of the row keeping 20rem; several texts in a row (a run's verdict per role) keep 12rem each", () => {
    const { container } = render(
      <Table head={["model", "worker", "main", "decision"]}>
        <tbody>
          <Tr>
            <Td nowrap>m</Td>
            <Td fill>fits</Td>
            <Td fill>fits</Td>
            <Td fill>does not fit</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(container.querySelectorAll("td.fd-fill")).toHaveLength(3);
    expect(block).toContain(
      ".fd-table-wrap[data-tight] > .fd-table td.fd-fill { min-width: 20rem; max-width: none; }",
    );
    expect(block).toContain(
      ".fd-table-wrap[data-tight] > .fd-table tr:has(> td.fd-fill ~ td.fd-fill) > td.fd-fill { min-width: 12rem; }",
    );
    // two texts side by side share the rest evenly in every tight table, aligned or not: left to the table's own sharing, a
    // rule's long actions took nearly all of it and broke a condition beside them over two lines (3440); where the texts
    // stand on lines of their own under the facts (data-crowded) they span the row
    expect(block).toContain(
      ".fd-table-wrap[data-tight]:not([data-crowded]) > .fd-table tr:has(> td.fd-fill ~ td.fd-fill) > td.fd-fill { width: 50%; }",
    );
    expect(read("README.md")).toContain("the longer text never takes the shorter one's room");
    expect(read("README.md")).toContain(
      "where the cells on one line add up to more than its",
    );
  });

  it("wraps a paragraph in a one-line column at the control measure instead of stretching the row (a model's error)", () => {
    expect(block).toContain(
      free +
        ".fd-table td p { white-space: normal; max-inline-size: var(--measure-control); }",
    );
    // after the rule that keeps a cell on one line, so it wins
    expect(block.indexOf("td p {")).toBeGreaterThan(
      block.indexOf("td { white-space: nowrap; }"),
    );
  });

  it("keeps a linked name on one line too (the summary a check runs with), though it breaks between its words elsewhere", () => {
    expect(kit).toContain(
      ".fd-entity-link.fd-name { white-space: normal; overflow-wrap: anywhere; }",
    );
    expect(block).toContain(
      free + ".fd-table td .fd-entity-link.fd-name { white-space: nowrap; }",
    );
  });

  // jsdom lays nothing out: the widths are stubbed here, the tables in the e2e layout specs (the gallery at 1440)
  describe("keeps its cells on one line only where that fits", () => {
    let tableWidth = 0;
    let boxWidth = 0;
    // kit.css says a table's cells are on one line in its place (640px or more); "" is a place under 640px
    let oneLine = "1";
    // a column's width with its cells on one line, by its name
    const OWN: Record<string, number> = {
      name: 180,
      "what it does": 300,
      row: 120,
      "run a": 200,
      "run b": 260,
    };
    let watched: (() => void) | undefined;
    beforeEach(() => {
      oneLine = "1";
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function (this: Element) {
          if (this.tagName === "TABLE") return { width: tableWidth } as DOMRect;
          return {
            width:
              this.tagName === "TH" ? (OWN[this.textContent ?? ""] ?? 0) : 0,
          } as DOMRect;
        },
      );
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.classList.contains("fd-table-wrap") ? boxWidth : 0;
        },
      );
      // as in a browser, the box's whole width rounded (Table reads a place as the box's exact width less its scroll bar,
      // offsetWidth - clientWidth): it follows whatever box each test stubs
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
        function (this: HTMLElement) {
          return Math.round(this.getBoundingClientRect().width);
        },
      );
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        (el: Element, pseudo?: string | null) => {
          const style = real(el, pseudo);
          if (el.tagName !== "TABLE") return style;
          return {
            getPropertyValue: (name: string) =>
              name === "--fd-one-line" ? oneLine : style.getPropertyValue(name),
          } as CSSStyleDeclaration;
        },
      );
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            watched = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
        run(0);
        return 1;
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      watched = undefined;
    });
    const table = (fit?: boolean) => (
      <Table fit={fit} head={["name", "what it does"]}>
        <tbody>
          <Tr>
            <Td>Disk space of the root</Td>
            <Td fill>Disk space of the root volume.</Td>
          </Tr>
        </tbody>
      </Table>
    );
    const fits = (container: HTMLElement) =>
      [...container.querySelectorAll("table")].map((t) =>
        [...t.querySelectorAll("th")].map((th) =>
          th.style.getPropertyValue("--fd-th-fit"),
        ),
      );

    it("measures each column with its cells on one line and holds it at that width, the text column too", () => {
      tableWidth = 1000;
      boxWidth = 1172;
      const { container } = render(table());
      const box = container.querySelector(".fd-table-wrap")!;
      expect(fits(container)).toEqual([["180px", "300px"]]);
      // measured at its content's width, then back at its place's width with the empty cell after the last column
      expect(box).not.toHaveAttribute("data-measure");
      expect(box).not.toHaveAttribute("data-tight");
    });

    it("measures again when what its cells hold changes, its own size unchanged (a link that loads its name)", async () => {
      tableWidth = 1000;
      boxWidth = 1172;
      const cell = (text: string) => (
        <Table head={["name", "what it does"]}>
          <tbody>
            <Tr>
              <Td>{text}</Td>
              <Td fill>Disk space of the root volume.</Td>
            </Tr>
          </tbody>
        </Table>
      );
      const { container, rerender } = render(cell("run #41"));
      expect(fits(container)).toEqual([["180px", "300px"]]);
      // "run #41" became "run #41 of daily": the column held at the old width cut it to "run…"
      OWN.name = 240;
      try {
        rerender(cell("run #41 of daily"));
        await waitFor(() => expect(fits(container)).toEqual([["240px", "300px"]]));
      } finally {
        OWN.name = 180;
      }
    });

    it("measures again once the fonts have loaded: a name measured in the fallback font is held at its width in the real one", () => {
      tableWidth = 1000;
      boxWidth = 1172;
      // at 3440 a rule's long name was measured in the fallback font (827px) and held there; in IBM Plex it needs 867px and
      // wrapped, and its row, as tall as its seven conditions, changed no size the observers watch
      const fonts = new EventTarget();
      const removed = vi.spyOn(fonts, "removeEventListener");
      Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
      OWN.name = 160;
      try {
        const { container, unmount } = render(table());
        expect(fits(container)).toEqual([["160px", "300px"]]);
        OWN.name = 180;
        fonts.dispatchEvent(new Event("loadingdone"));
        expect(fits(container)).toEqual([["180px", "300px"]]);
        unmount();
        expect(removed).toHaveBeenCalledWith("loadingdone", expect.any(Function));
      } finally {
        OWN.name = 180;
        delete (document as { fonts?: unknown }).fonts;
      }
    });

    it("is tight where its cells on one line are wider than its place: the cells wrap and the columns are not held", () => {
      tableWidth = 1262;
      boxWidth = 1172;
      const { container } = render(table());
      expect(container.querySelector(".fd-table-wrap")).toHaveAttribute(
        "data-tight",
      );
      expect(fits(container)).toEqual([["", ""]]);
    });

    it("measures again when it or its place changes size, with the cells on one line each time", () => {
      tableWidth = 1262;
      boxWidth = 1172;
      const { container } = render(table());
      const box = container.querySelector(".fd-table-wrap")!;
      expect(box).toHaveAttribute("data-tight");
      // wider place: the table measured with its cells on one line fits it now
      boxWidth = 1400;
      watched!();
      expect(box).not.toHaveAttribute("data-tight");
      expect(fits(container)).toEqual([["180px", "300px"]]);
      boxWidth = 1000;
      watched!();
      expect(box).toHaveAttribute("data-tight");
    });

    it("marks nothing tight and holds no column in a place under 640px, where the cells wrap and share the width anyway", () => {
      oneLine = "";
      tableWidth = 1262;
      boxWidth = 600;
      const { container } = render(table());
      expect(container.querySelector(".fd-table-wrap")).not.toHaveAttribute(
        "data-tight",
      );
      expect(fits(container)).toEqual([["", ""]]);
    });

    it("measures a comparison (fit) as every table: one line where it fits, tight where it does not, never stacked", () => {
      tableWidth = 1000;
      boxWidth = 1172;
      const { container, unmount } = render(table(true));
      // the name at its one-line width, the thing compared the rest of the row (1172 − 180)
      expect(fits(container)).toEqual([["180px", "992px"]]);
      unmount();
      tableWidth = 1262;
      const tight = render(table(true)).container;
      expect(tight.querySelector(".fd-table-wrap")).toHaveAttribute(
        "data-tight",
      );
      expect(tight.querySelector("table")).not.toHaveClass("fd-table-stack");
    });

    it("holds a comparison's compared columns (all but the row's name) at one width: equal shares of what the name leaves of the row, at every width", () => {
      const compare = (
        <Table fit minWidth="30rem" head={["row", "run a", "run b"]}>
          <tbody>
            <Tr>
              <Td wrap>judge</Td>
              <Td wrap>a</Td>
              <Td wrap>b</Td>
            </Tr>
          </tbody>
        </Table>
      );
      // one line fits: the name at its width, the runs share what it leaves of the row ((1172 − 120) / 2 = 526), never the
      // widest run's 260 with the rest of the row empty after them (at 3440 a benchmark's runs stood in the left of the row)
      tableWidth = 1000;
      boxWidth = 1172;
      const one = render(compare);
      expect(fits(one.container)).toEqual([["120px", "526px", "526px"]]);
      const readme = read("README.md").replace(/\s+/g, " ");
      expect(readme).toContain(
        "each an equal share of what the name leaves of the row, so a comparison spans its place at every width",
      );
      expect(readme).not.toContain(
        "each as wide as the widest of them with its cells on one line, the rest of the row left empty after them",
      );
      // the least width that keeps it from squeezing where it scrolls is let go for the measure and put back
      expect(one.container.querySelector("table")!.style.minWidth).toBe(
        "30rem",
      );
      one.unmount();
      // tight: the runs share what the name (on one line) leaves of the row as well
      tableWidth = 1262;
      const tight = render(compare);
      expect(fits(tight.container)).toEqual([["120px", "526px", "526px"]]);
      tight.unmount();
      // a share of no whole pixel is not rounded down to one: the pixels left would go to one column more than the other
      boxWidth = 1173;
      const odd = render(compare);
      expect(fits(odd.container)).toEqual([["120px", "526.5px", "526.5px"]]);
      odd.unmount();
      boxWidth = 1172;
      // under 640px where the runs at their least (260) and the name do not fit beside each other (640 in 600): each row's
      // name takes a line over its values (`data-crowded="names"`), no column held at a width
      oneLine = "";
      boxWidth = 600;
      const narrow = render(compare);
      expect(narrow.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-crowded", "names");
      expect(fits(narrow.container)).toEqual([["", "", ""]]);
    });

    it("a comparison with a text among its values stands them under each other where they do not fit side by side (a verdict's reason on a phone)", () => {
      // the compared columns' width with their texts on one line (`data-measure="text"`); the other measures as the shared stub
      let text = 400;
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function (this: Element) {
          if (this.tagName === "TABLE") return { width: tableWidth } as DOMRect;
          const measure = this.closest(".fd-table-wrap")?.getAttribute("data-measure");
          const own: Record<string, number> = { "": 90, "run a": measure === "text" ? text : 100, "run b": measure === "text" ? text : 100 };
          return { width: this.tagName === "TH" ? (own[this.textContent ?? ""] ?? 0) : 0 } as DOMRect;
        },
      );
      const compare = (reason: boolean) => (
        <Table fit head={["", "run a", "run b"]}>
          <tbody>
            <Tr>
              <Td wrap>reason</Td>
              <Td wrap>{reason ? <p>The answer was cut off by the output limit.</p> : "98 %"}</Td>
              <Td wrap>{reason ? <p>The answer was whole and right.</p> : "100 %"}</Td>
            </Tr>
          </tbody>
        </Table>
      );
      oneLine = "";
      // wider than its place as a table (700 in 600) and the two texts on one line (2 x 400) wider than the place: under each other
      boxWidth = 600;
      tableWidth = 700;
      const long = render(compare(true));
      expect(long.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-crowded", "values");
      // the measure leaves nothing behind
      expect(long.container.querySelector(".fd-table-wrap")).not.toHaveAttribute("data-measure");
      long.unmount();
      // the texts fit side by side (2 x 250 in 600): the values share the width as before
      text = 250;
      const fit = render(compare(true));
      expect(fit.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-crowded", "names");
      fit.unmount();
      // no text among the values (the columns are as wide as that, 400 each on one line, but a figure wraps): names
      text = 400;
      const plain = render(compare(false));
      expect(plain.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-crowded", "names");
      plain.unmount();
      // a comparison that fits its place as a table stays one, a text or not
      tableWidth = 600;
      const table = render(compare(true));
      expect(table.container.querySelector(".fd-table-wrap")).not.toHaveAttribute("data-crowded");
      table.unmount();
      // kit.css stands each value on a line of its own under the row's name, its column's name before it; Table names them
      expect(kit).toContain('.fd-table-wrap[data-crowded="values"] > table.fd-table.fd-table-fit td:not(:first-child)::before {');
      expect(kit).toContain('.fd-table-wrap[data-crowded="values"] > table.fd-table.fd-table-fit tr { grid-template-columns: minmax(0, 1fr); }');
      expect(kit).toContain('td:nth-child(2)::before { content: var(--fd-l2, none); }');
      expect(kit).toContain('.fd-table-wrap[data-measure="text"] > .fd-table-fit :is(th, td):not(:first-child) p { white-space: nowrap; max-inline-size: none; }');
      expect(read("README.md")).toContain('(`data-crowded="values"`, set by `stackValues`)');
    });

    it("holds compared figures (a check's value and its limits) at a figure's width in a wide row, the rest of the row left at its end", () => {
      const figures = (
        <Table fit head={["row", { label: "run a", role: "number" }, { label: "run b", role: "number" }]}>
          <tbody>
            <Tr>
              <Td wrap>used</Td>
              <Td right>41%</Td>
              <Td right>80%</Td>
            </Tr>
          </tbody>
        </Table>
      );
      // the widest figure's column is 260 (a number column's measure, or the figure where wider): in a row of 1172 the
      // shares (526 each) would stand the figures far apart, so each is 260 and the wrap is marked to leave the rest
      tableWidth = 1000;
      boxWidth = 1172;
      const wide = render(figures);
      expect(fits(wide.container)).toEqual([["120px", "260px", "260px"]]);
      expect(wide.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-hug");
      wide.unmount();
      // a row whose shares are narrower than the figures: they share it, as any comparison, nothing left at its end
      boxWidth = 600;
      tableWidth = 600;
      const narrow = render(figures);
      expect(narrow.container.querySelector(".fd-table-wrap")).not.toHaveAttribute("data-hug");
      narrow.unmount();
      // things compared that are not figures (a run's verdicts) share the wide row as before
      boxWidth = 1172;
      tableWidth = 1000;
      const runs = render(
        <Table fit head={["row", "run a", "run b"]}>
          <tbody>
            <Tr>
              <Td wrap>judge</Td>
              <Td wrap>fits</Td>
              <Td wrap>does not fit</Td>
            </Tr>
          </tbody>
        </Table>,
      );
      expect(fits(runs.container)).toEqual([["120px", "526px", "526px"]]);
      expect(runs.container.querySelector(".fd-table-wrap")).not.toHaveAttribute("data-hug");
      runs.unmount();
      expect(kit).toContain(
        '.fd-table-wrap[data-hug]:not([data-measure], [data-crowded]) > .fd-table-fit tr::after { content: ""; display: table-cell; width: 100%; border-inline-start: 1px solid var(--line); }',
      );
      expect(kit).toContain(
        ".fd-table-wrap[data-hug]:not([data-measure], [data-crowded]) > .fd-table-fit tbody tr::after { border-top: 1px solid var(--line); }",
      );
      expect(read("README.md").replace(/\s+/g, " ")).toContain(
        "Figures compared (role `number`: a check's value and its limits) are the exception: each column is as wide as a figure's column in any table",
      );
    });

    it("draws a rule at the start of each thing compared, so each run reads as a band of its own however wide", () => {
      expect(kit).toContain(
        ".fd-table-fit :is(th, td):not(:first-child) { border-inline-start: 1px solid var(--line); }",
      );
    });

    it("measures the row's name on one line without the row's empty last cell, which took the room and left it at its least", () => {
      // the name: 90 at its least (its longest word), 200 on one line; a run's verdict 180 at its least. A table at its
      // content's width that still has the empty last cell of a one-line row (no `data-measure`) gives that cell the room
      // and every column its least
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function (this: Element) {
          if (this.tagName === "TABLE") return { width: tableWidth } as DOMRect;
          const table = this.closest("table") as HTMLElement | null;
          const measured =
            table?.parentElement?.hasAttribute("data-measure") ?? false;
          const least =
            table?.style.width === "0px" ||
            (table?.style.width === "max-content" && !measured);
          const own: Record<string, number> = {
            row: least ? 90 : 200,
            "run a": least ? 180 : 390,
            "run b": least ? 180 : 380,
          };
          return {
            width:
              this.tagName === "TH" ? (own[this.textContent ?? ""] ?? 0) : 0,
          } as DOMRect;
        },
      );
      tableWidth = 1000;
      boxWidth = 2200;
      const { container } = render(
        <Table fit head={["row", "run a", "run b"]}>
          <tbody>
            <Tr>
              <Td wrap>worker</Td>
              <Td wrap>fits: tool calls reach the pass score</Td>
              <Td wrap>does not fit: tool calls score 50</Td>
            </Tr>
          </tbody>
        </Table>,
      );
      // the name on its one line, the runs sharing what it leaves of the row ((2200 − 200) / 2), so a verdict's reason reads
      // on one line, not a word or two a line
      expect(fits(container)).toEqual([["200px", "1000px", "1000px"]]);
      expect(container.querySelector(".fd-table-wrap")).not.toHaveAttribute(
        "data-measure",
      );
    });

    it("gives a comparison's row name what the compared columns leave of the row where its one line does not fit beside them, never less than its longest word", () => {
      // the name at its least (the table at no width) is its longest word (90), on one line 200; each run at its least 260
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function (this: Element) {
          if (this.tagName === "TABLE") return { width: tableWidth } as DOMRect;
          const least =
            (this.closest("table") as HTMLElement | null)?.style.width ===
            "0px";
          const own: Record<string, number> = {
            "": least ? 90 : 200,
            "run a": 260,
            "run b": 260,
          };
          return {
            width:
              this.tagName === "TH" ? (own[this.textContent ?? ""] ?? 0) : 0,
          } as DOMRect;
        },
      );
      const compare = (
        <Table fit head={["", "run a", "run b"]}>
          <tbody>
            <Tr>
              <Td wrap>GPU busy</Td>
              <Td wrap>98 % (avg 74 %)</Td>
              <Td wrap>100 % (avg 91 %)</Td>
            </Tr>
          </tbody>
        </Table>
      );
      oneLine = "";
      // the runs at their least leave 180 of 700: the name takes that (it was squeezed to its least, a letter or two a line);
      // the table fits its place, so it is a table
      boxWidth = 700;
      tableWidth = 700;
      const between = render(compare);
      expect(fits(between.container)).toEqual([["180px", "260px", "260px"]]);
      expect(between.container.querySelector(".fd-table-wrap")).not.toHaveAttribute("data-crowded");
      between.unmount();
      // they leave 80 of 600, less than its longest word: the table does not fit its place (610 in 600), so each row's name
      // takes a line over its values (`data-crowded="names"`)
      boxWidth = 600;
      tableWidth = 610;
      const least = render(compare);
      expect(least.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-crowded", "names");
      least.unmount();
      // they leave more than its one line: one line, the runs share the rest
      boxWidth = 800;
      tableWidth = 800;
      const one = render(compare);
      expect(fits(one.container)).toEqual([["200px", "300px", "300px"]]);
      one.unmount();
      expect(kit).toContain(
        ".fd-table-fit td.fd-wrap:first-child { overflow-wrap: break-word; }",
      );
      expect(read("README.md")).toContain(
        "breaking between its words and never inside one, so\n  never narrower than its own longest word",
      );
      // the name of a thing compared breaks between its words: on one line it set every column's least width
      expect(kit).toContain(".fd-table-fit th:not(:first-child) { white-space: normal; }");
      expect(read("README.md")).toContain("the name of a thing compared breaks between its words");
    });

    it("holds a stickyHead table's card to its place while it measures, and watches the card's place", () => {
      // the card grows with a wider sticky table (its border goes round the whole table): grown, its wrap is as wide as the
      // table; held to its place (min-width 0) the wrap is the place's width
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
        function (this: HTMLElement) {
          if (!this.classList.contains("fd-table-wrap")) return 0;
          return this.parentElement!.style.minWidth === "0px"
            ? boxWidth
            : tableWidth;
        },
      );
      const observed: Element[] = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            watched = callback;
          }
          observe(target: Element) {
            observed.push(target);
          }
          disconnect() {}
        },
      );
      tableWidth = 1262;
      boxWidth = 1172;
      const { container } = render(
        <section className="place">
          <Panel title="Examples">
            <Table stickyHead head={["name", "what it does"]}>
              <tbody>
                <Tr>
                  <Td>Disk space of the root</Td>
                  <Td fill>Disk space of the root volume.</Td>
                </Tr>
              </tbody>
            </Table>
          </Panel>
        </section>,
      );
      const box = container.querySelector(".fd-table-wrap-sticky")!;
      const card = box.parentElement!;
      expect(card).toHaveClass("fd-panel");
      expect(box).toHaveAttribute("data-tight");
      // the hold is put back at once: the card keeps growing with a table that is wider still
      expect(card.style.minWidth).toBe("");
      expect(observed).toContain(container.querySelector(".place"));
      boxWidth = 1400;
      watched!();
      expect(box).not.toHaveAttribute("data-tight");
      expect(card.style.minWidth).toBe("");
    });

    describe("crowded: the rooms and the text's 20rem wider than the place even when tight", () => {
      // the table's width with its cells on one line, tight with its rooms, without them, and without the text's 20rem too
      let widths: Record<string, number> = {};
      beforeEach(() => {
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
          function (this: Element) {
            if (this.tagName !== "TABLE")
              return {
                width:
                  this.tagName === "TH"
                    ? (OWN[this.textContent ?? ""] ?? 0)
                    : 0,
              } as DOMRect;
            const wrap = this.parentElement!;
            return {
              width:
                widths[
                  wrap.getAttribute("data-crowded") ??
                    (wrap.hasAttribute("data-tight") ? "tight" : "one")
                ],
            } as DOMRect;
          },
        );
      });
      const crowded = () =>
        render(table()).container.querySelector(".fd-table-wrap")!;

      it("is not crowded where the tight table fits its place with its rooms", () => {
        boxWidth = 900;
        widths = { one: 1200, tight: 900 };
        const box = crowded();
        expect(box).toHaveAttribute("data-tight");
        expect(box).not.toHaveAttribute("data-crowded");
      });

      it("stands two lines a row where the tight table with the text's 20rem is wider than its place: the facts in their columns, the text under them", () => {
        boxWidth = 900;
        widths = { one: 1200, tight: 1088, line: 880 };
        const box = crowded();
        expect(box).toHaveAttribute("data-tight");
        expect(box).toHaveAttribute("data-crowded", "line");
        // the grid's columns are the facts: every column but the text, whose name is not shown
        expect(
          (box.querySelector("table") as HTMLElement).style.getPropertyValue(
            "--fd-facts",
          ),
        ).toBe("1");
        const [name, text] = [...box.querySelectorAll("th")];
        expect(name).not.toHaveAttribute("data-text");
        expect(text).toHaveAttribute("data-text");
      });

      it("holds no column at its one-line width on two lines a row: the facts share the row", () => {
        boxWidth = 900;
        widths = { one: 1200, tight: 1088, line: 880 };
        const box = crowded();
        expect(box).toHaveAttribute("data-crowded", "line");
        for (const th of box.querySelectorAll("th"))
          expect(
            (th as HTMLElement).style.getPropertyValue("--fd-th-fit"),
          ).toBe("");
      });

      it("measures afresh when its place grows: one line a row again where it fits", () => {
        boxWidth = 756;
        widths = { one: 1200, tight: 1088, line: 756 };
        const box = crowded();
        expect(box).toHaveAttribute("data-crowded", "line");
        boxWidth = 1100;
        watched!();
        expect(box).toHaveAttribute("data-tight");
        expect(box).not.toHaveAttribute("data-crowded");
      });

      // a table with no text (no Td fill): its rooms go where they hold it past its place
      const facts = () =>
        render(
          <Table head={["name", "what it does"]}>
            <tbody>
              <Tr>
                <Td>Disk space of the root</Td>
                <Td>Disk space of the root volume.</Td>
              </Tr>
            </tbody>
          </Table>,
        ).container.querySelector(".fd-table-wrap")!;

      it("drops the rooms of a table with no text where they hold it past its place, and never stands it two lines a row", () => {
        boxWidth = 756;
        widths = { one: 1200, tight: 1088, text: 880, rooms: 756 };
        const box = facts();
        expect(box).toHaveAttribute("data-crowded", "rooms");
        expect(
          (box.querySelector("table") as HTMLElement).style.getPropertyValue(
            "--fd-facts",
          ),
        ).toBe("2");
        expect(box.querySelector("th[data-text]")).toBeNull();
      });

      // a table of records (Table stack)
      const records = () =>
        render(
          <Table stack head={["name", "what it does"]}>
            <tbody>
              <Tr>
                <Td>Disk space of the root</Td>
                <Td fill>Disk space of the root volume.</Td>
              </Tr>
            </tbody>
          </Table>,
        ).container.querySelector(".fd-table-wrap")!;

      it("stacks a table of records whose facts are wider than its place even on two lines a row", () => {
        boxWidth = 710;
        widths = { one: 1650, tight: 1300, line: 900, stack: 710 };
        expect(records()).toHaveAttribute("data-crowded", "stack");
      });

      it("does not stack a table of records whose two lines a row fit, nor any table that is not one", () => {
        boxWidth = 960;
        widths = { one: 1650, tight: 1300, line: 957, stack: 960 };
        expect(records()).toHaveAttribute("data-crowded", "line");
        boxWidth = 710;
        expect(crowded()).toHaveAttribute("data-crowded", "line");
      });

      // a table of records that stacks only where it must (Table stack "over": a rule the chat drafted)
      const over = (fill: boolean) =>
        render(
          <Table stack="over" head={["name", "what it does"]}>
            <tbody>
              <Tr>
                <Td>Disk space of the root</Td>
                <Td fill={fill}>Disk space of the root volume.</Td>
              </Tr>
            </tbody>
          </Table>,
        ).container.querySelector(".fd-table-wrap")!;

      it("stands a table that stacks only where it must two lines a row in a place under 640px, where no text fits beside the facts", () => {
        // a column of the chat at 1280: its four columns shared 535px, and a command of two lines broke word by word
        oneLine = "";
        boxWidth = 535;
        widths = { one: 535, line: 535, stack: 535 };
        const box = over(true);
        expect(box).toHaveAttribute("data-crowded", "line");
        expect(box.querySelector("th[data-text]")).toHaveTextContent("what it does");
      });

      it("stacks it under 640px only where its facts are wider than its place even on two lines a row", () => {
        oneLine = "";
        boxWidth = 300;
        widths = { one: 300, line: 340, stack: 300 };
        expect(over(true)).toHaveAttribute("data-crowded", "stack");
      });

      it("keeps one with no text a table under 640px while its place holds it, and stacks it where it does not", () => {
        oneLine = "";
        boxWidth = 535;
        widths = { one: 535, stack: 535 };
        expect(over(false)).not.toHaveAttribute("data-crowded");
        boxWidth = 300;
        widths = { one: 340, stack: 300 };
        expect(over(false)).toHaveAttribute("data-crowded", "stack");
      });

      it("kit.css: two lines a row are a grid of the facts' columns, each row on it, the text across the row under the facts", () => {
        // the facts as wide as what they hold, the rest of the row after them; a table with a column that grows has its
        // own columns (--fd-line-cols): that column takes the rest of the facts' line
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table { display: grid; grid-template-columns: var(--fd-line-cols, repeat(var(--fd-facts, 1), auto) minmax(0, 1fr)); }',
        );
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table :is(thead, thead > tr, tbody) { display: contents; }',
        );
        // the head's band runs to the row's end over the rest of the row: the text's column name stands there, not shown
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table th { --fd-rooms: var(--fd-line-rooms, 100000vw); grid-row: 1; width: auto; white-space: normal; }',
        );
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table th[data-text] { grid-column: -2 / -1; padding-inline: 0; font-size: 0; }',
        );
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table tbody > tr { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; border-top: 1px solid var(--line); }',
        );
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill { grid-row: 2; grid-column: 1 / -1;',
        );
        // across the row, the text has the row's gutter at both ends: it starts where the row's first cell starts
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill { grid-row: 2; grid-column: 1 / -1; width: auto; max-width: none; padding-top: 0; padding-inline: var(--space-5); }',
        );
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table tr.fd-group > td:only-child { grid-column: 1 / -1; }',
        );
        expect(read("README.md")).toContain(
          "goes on a line of its own under the facts, across the whole row",
        );
        expect(read("README.md")).toContain(
          "puts the facts that go together in one column with `Parts`",
        );
      });

      it("kit.css: in a row with two texts under the facts, or a record's one row, each text names its column at its start; a list's row with one text has no name, a group's text none", () => {
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill::before { margin-inline-end: var(--space-3); font: 600 0.9375rem/1.375rem var(--font-mono); color: var(--text); }',
        );
        for (let n = 1; n <= 12; n++) {
          expect(lines).toContain(
            `.fd-table-wrap[data-crowded="line"] > .fd-table tr:is(:only-child, :has(> td.fd-fill ~ td.fd-fill)) > td.fd-fill:nth-child(${n})::before { content: var(--fd-l${n}, none); }`,
          );
          // a list's row with one text: its name in bold at the start of every row was a column of the same words down the list
          expect(lines).not.toContain(
            `.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill:nth-child(${n})::before`,
          );
        }
        expect(lines).toContain('.fd-table-wrap[data-crowded="line"] > .fd-table tr.fd-group td::before { content: none; }');
        expect(read("README.md")).toContain("a list's row with one text has it\n  as the line under the facts with no name");
        expect(read("README.md")).toContain(
          "or the one row of a record's facts (a run's MCP domains), each text's\n  column name stands at the start of the text instead of in the head",
        );
      });

      it("kit.css: a text of lines (a status over its message) keeps its name beside its first line, not on a line above it", () => {
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill:has(> .fd-stack:only-child) { display: flex; align-items: baseline; }',
        );
        expect(lines).toContain(
          '.fd-table-wrap[data-crowded="line"] > .fd-table td.fd-fill > .fd-stack:only-child { flex: 1; min-width: 0; }',
        );
        expect(read("README.md")).toContain("a text of lines keeps its name beside its first line");
      });

      it("kit.css: a stacked table's container says so, and both stacked blocks answer to it as to a place under 640px", () => {
        expect(kit).toContain(
          ".fd-table-wrap { container-type: inline-size; --fd-stacked: 0; --fd-stack-over: 0; }",
        );
        expect(kit).toContain(
          '.fd-table-wrap[data-crowded="stack"], .fd-pane-scroll:has(.fd-table-wrap-sticky[data-crowded="stack"]) { --fd-stacked: 1; }',
        );
        expect(kit).toContain(
          "@container (width < 640px) or style(--fd-stacked: 1) {\n  .fd-table-stack, .fd-table-stack tbody { display: block; }",
        );
        // a dense one keeps its lines close, each value under its column's name as in every stacked table
        expect(kit).toContain(
          "@container (width < 640px) or style(--fd-stacked: 1) {\n  .fd-table-dense.fd-table-stack tr { --fd-row-gap: 2px; gap: var(--fd-row-gap) var(--space-3);",
        );
        expect(kit).not.toContain(
          ".fd-table-dense.fd-table-stack td::before { content: none; }",
        );
        expect(read("README.md")).toContain(
          "stacks its rows there as it does under 640px",
        );
      });

      it("kit.css: crowded drops the text's least width, and the rooms only where it says rooms", () => {
        expect(block).toContain(
          ".fd-table-wrap[data-crowded] > .fd-table td.fd-fill,",
        );
        expect(block).toContain(
          ".fd-table-wrap[data-crowded] > .fd-table tr:has(> td.fd-fill ~ td.fd-fill) > td.fd-fill { min-width: 0; }",
        );
        expect(block).toContain(
          '.fd-table-wrap[data-crowded="rooms"] > .fd-table th { --fd-rooms: 100000vw; }',
        );
        // after the tight rules, which have the same weight
        expect(block.indexOf("[data-crowded]")).toBeGreaterThan(
          block.indexOf("td.fd-fill { min-width: 12rem; }"),
        );
        expect(read("README.md")).toContain(
          "A table with no text whose\n  columns' rooms hold it past its place is crowded: the rooms go",
        );
      });
    });

    describe("columnsWith: tables that stand their columns under each other", () => {
      // the width of a column, by its name: the summaries' name column is 10px wider than the checks'
      const COLUMN: Record<string, number> = {
        on: 88,
        check: 256,
        summary: 266,
        "last result": 800,
      };
      beforeEach(() => {
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
          function (this: Element) {
            if (this.tagName === "TABLE")
              return { width: tableWidth } as DOMRect;
            return {
              width:
                this.tagName === "TH"
                  ? (COLUMN[this.textContent ?? ""] ?? 0)
                  : 0,
            } as DOMRect;
          },
        );
      });
      const jobs = (name: string) => (
        <Panel title={name}>
          <Table
            stickyHead
            columnsWith="jobs"
            head={["on", name, "last result"]}
          >
            <tbody>
              <Tr>
                <Td>on</Td>
                <Td>{name} one</Td>
                <Td fill>Disk space of the root volume.</Td>
              </Tr>
            </tbody>
          </Table>
        </Panel>
      );
      const aligned = (container: HTMLElement) =>
        [...container.querySelectorAll("table")].map((t) =>
          [...t.querySelectorAll("th")].map((th) =>
            th.style.getPropertyValue("--fd-th-aligned"),
          ),
        );

      it("holds each column at the widest of it in the group's tables, on one line", () => {
        tableWidth = 1172;
        boxWidth = 1172;
        const { container } = render(
          <>
            {jobs("check")}
            {jobs("summary")}
          </>,
        );
        expect(fits(container)).toEqual([
          ["88px", "266px", "800px"],
          ["88px", "266px", "800px"],
        ]);
        expect(aligned(container)).toEqual([
          ["", "", ""],
          ["", "", ""],
        ]);
        for (const wrap of container.querySelectorAll(".fd-table-wrap")) {
          expect(wrap).toHaveAttribute("data-aligned");
          expect(wrap).not.toHaveAttribute("data-tight");
        }
        expect(read("README.md")).toContain("`columnsWith`");
      });

      it("under 640px sets each column but the text at the widest of it in the group, and the text takes the rest", () => {
        oneLine = "";
        tableWidth = 600;
        boxWidth = 600;
        const { container } = render(
          <>
            {jobs("check")}
            {jobs("summary")}
          </>,
        );
        expect(aligned(container)).toEqual([
          ["88px", "266px", ""],
          ["88px", "266px", ""],
        ]);
        expect(kit).toContain(
          ".fd-table-wrap[data-aligned] > .fd-table th { min-width: max(clamp(0px, (100cqi - var(--fd-rooms, 100vw)) * 1000, var(--fd-th-room, 0px)), var(--fd-th-aligned, 0px), var(--fd-th-fit, 0px)); }",
        );
        expect(kit).toMatch(
          /@container \(width < 640px\) \{\s*\.fd-table-wrap\[data-aligned\] > \.fd-table td\.fd-fill \{ width: 100%; max-width: none; \}/,
        );
      });

      it("keeps the columns' own widths where matching them makes a table wider than its place, and the group is tight", () => {
        tableWidth = 1262;
        boxWidth = 1172;
        const { container } = render(
          <>
            {jobs("check")}
            {jobs("summary")}
          </>,
        );
        expect(aligned(container)).toEqual([
          ["", "", ""],
          ["", "", ""],
        ]);
        for (const wrap of container.querySelectorAll(".fd-table-wrap"))
          expect(wrap).toHaveAttribute("data-tight");
      });

      it("measures the rest of the group again when a table goes, and a table alone keeps its own widths", () => {
        tableWidth = 1172;
        boxWidth = 1172;
        const { container, rerender } = render(
          <>
            {jobs("check")}
            {jobs("summary")}
          </>,
        );
        expect(fits(container)[0][1]).toBe("266px");
        rerender(<>{jobs("check")}</>);
        expect(fits(container)).toEqual([["88px", "256px", "800px"]]);
      });
    });

    describe("tight, keeps on one line the columns that still fit so", () => {
      // a column's width with its cells on one line, and at its narrowest (the table laid out at width 0, the text at 20rem)
      const ONE: Record<string, number> = {
        on: 88,
        check: 296,
        summary: 306,
        schedule: 210,
        notify: 235,
        "last result": 400,
      };
      const LEAST: Record<string, number> = {
        on: 88,
        check: 256,
        summary: 266,
        schedule: 192,
        notify: 160,
        "last result": 320,
      };
      beforeEach(() => {
        const narrow = (el: Element) =>
          (el.closest("table") as HTMLElement | null)?.style.width === "0px";
        // tight, the columns keepOneLine holds on one line fit the place (that is what it gives them): not crowded
        const tight = (el: Element) =>
          Boolean(el.parentElement?.hasAttribute("data-tight"));
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
          function (this: Element) {
            if (this.tagName === "TABLE")
              return {
                width: narrow(this)
                  ? 1016
                  : tight(this)
                    ? Math.min(tableWidth, boxWidth)
                    : tableWidth,
              } as DOMRect;
            if (this.tagName !== "TH") return { width: 0 } as DOMRect;
            return {
              width: (narrow(this) ? LEAST : ONE)[this.textContent ?? ""] ?? 0,
            } as DOMRect;
          },
        );
      });
      // text: its last result is the row's text (Td fill), which is not held; else it is a column as the others are
      const jobs = (name: string, group?: string, text = false) => (
        <Table
          columnsWith={group}
          head={["on", name, "schedule", "notify", "last result"]}
        >
          <tbody>
            <Tr>
              <Td>on</Td>
              <Td>{name} one</Td>
              <Td>with Example daily</Td>
              <Td>on warning, critical or error</Td>
              <Td fill={text}>Disk space of the root volume.</Td>
            </Tr>
          </tbody>
        </Table>
      );

      it("gives what the place has beyond the table at its narrowest to the columns, the one that needs least first", () => {
        // one line the table is 1274px in a place of 1100px: tight; at its narrowest it is 1016px, 84px to give. The schedule
        // needs 18px more for one line, the name 40px, whom it notifies 75px, the last result 80px: the schedule and the name
        // get them, 26px left
        tableWidth = 1274;
        boxWidth = 1100;
        const { container } = render(jobs("check"));
        const box = container.querySelector(".fd-table-wrap")!;
        expect(box).toHaveAttribute("data-tight");
        expect(fits(container)).toEqual([["", "296px", "210px", "", ""]]);
        // the table is put back as it was
        expect(container.querySelector("table")!.style.width).toBe("");
        expect(block).toContain(
          ".fd-table-wrap > .fd-table { --fd-one-line: 1; }",
        );
        expect(read("README.md")).toContain(
          "the columns that still fit on one line keep it",
        );
        // a wider place: on one line it fits, and every column is held at its one-line width
        boxWidth = 1300;
        watched!();
        expect(box).not.toHaveAttribute("data-tight");
        expect(fits(container)).toEqual([
          ["88px", "296px", "210px", "235px", "400px"],
        ]);
      });

      it("keeps the line of the column that grows (the rows' names) first, then the one that needs least (lane 6 shots)", () => {
        // 84px to give, as above: the last result grows (TableColumn grow) and needs 80px, so it keeps its line before the
        // schedule (18px) and the name (40px), which do not fit in the 4px it leaves. Least first, the Models table at 1280
        // kept its figures' names whole and broke a model's name after "test-"
        tableWidth = 1274;
        boxWidth = 1100;
        const { container } = render(
          <Table
            head={[
              "on",
              "check",
              "schedule",
              "notify",
              { label: "last result", role: "source", grow: true },
            ]}
          >
            <tbody>
              <Tr>
                <Td>on</Td>
                <Td>check one</Td>
                <Td>with Example daily</Td>
                <Td>on warning, critical or error</Td>
                <Td>Disk space of the root volume.</Td>
              </Tr>
            </tbody>
          </Table>,
        );
        expect(container.querySelector(".fd-table-wrap")).toHaveAttribute(
          "data-tight",
        );
        expect(fits(container)).toEqual([["", "", "", "", "400px"]]);
      });

      it("gives a group's tables the same columns, each at its widest in them, while every table has the room", () => {
        // the name: 306px on one line in the summaries, 50px more than the checks' narrowest and 40px more than the
        // summaries'; the schedule 18px in both: both fit in the 84px of each table, whom it notifies (75px) does not
        tableWidth = 1274;
        boxWidth = 1100;
        const { container } = render(
          <>
            {jobs("check", "jobs")}
            {jobs("summary", "jobs")}
          </>,
        );
        expect(fits(container)).toEqual([
          ["", "306px", "210px", "", ""],
          ["", "306px", "210px", "", ""],
        ]);
      });

      it("keeps a table with a text one line a row only where every column keeps its line beside the text's 20rem", () => {
        // 184px to give: the schedule, the name and whom it notifies need 133px; the text is not held
        tableWidth = 1274;
        boxWidth = 1200;
        const { container } = render(jobs("check", undefined, true));
        const box = container.querySelector(".fd-table-wrap")!;
        expect(box).toHaveAttribute("data-tight");
        expect(box).not.toHaveAttribute("data-crowded");
        expect(fits(container)).toEqual([["", "296px", "210px", "235px", ""]]);
        // 84px: whom it notifies does not keep its line, so the row is two lines, the facts sharing the first
        boxWidth = 1100;
        watched!();
        expect(box).toHaveAttribute("data-crowded", "line");
        expect(fits(container)).toEqual([["", "", "", "", ""]]);
        expect(
          (
            container.querySelector("table") as HTMLElement
          ).style.getPropertyValue("--fd-facts"),
        ).toBe("4");
      });

      it("never breaks a part of a column of whole parts (breaks) inside itself: the table names those columns for kit.css", () => {
        tableWidth = 1000;
        boxWidth = 1172;
        const { container } = render(
          <Table head={["role", { label: "needs", breaks: true }, "what it does", { label: "notify", breaks: true }]}>
            <tbody>
              <Tr>
                <Td>decision</Td>
                <Td>
                  <Parts>{"Chat domain pick"}{"Command labels"}</Parts>
                </Td>
                <Td fill>Decides what a request is about.</Td>
                <Td>on error</Td>
              </Tr>
            </tbody>
          </Table>,
        );
        expect(container.querySelector("table")).toHaveAttribute("data-breaks", "2 4");
        // at 1920 a role's "needs" stood "Chat domain" over "pick": a part keeps its line, the column never narrower than it
        for (let n = 1; n <= 12; n++)
          expect(kit).toContain(`.fd-table[data-breaks~="${n}"] tr:not(.fd-group) > td:nth-child(${n}) .fd-parts > .fd-whole`);
        expect(kit).toContain(`.fd-table[data-breaks~="12"] tr:not(.fd-group) > td:nth-child(12) .fd-parts > .fd-whole { white-space: nowrap; }`);
        expect(read("README.md").replace(/\s+/g, " ")).toContain("whose parts break onto lines of their own where the row is tight, never inside one");
        // a table without such a column names none
        const other = render(table());
        expect(other.container.querySelector("table")).not.toHaveAttribute("data-breaks");
      });

      it("sizes an assist column that holds a table to the table's one-line need with its sides (--fd-assist-need)", () => {
        tableWidth = 1000;
        boxWidth = 1172;
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          if (this.tagName === "TABLE") return { width: tableWidth } as DOMRect;
          if (this.classList.contains("fd-col-assist")) return { width: 702 } as DOMRect;
          if (this.classList.contains("fd-table-wrap")) return { width: 700 } as DOMRect;
          return { width: this.tagName === "TH" ? (OWN[this.textContent ?? ""] ?? 0) : 0 } as DOMRect;
        });
        const view = (shown: boolean) => <div className="fd-col-assist">{shown && table()}</div>;
        const { container, rerender } = render(view(true));
        const assist = container.querySelector<HTMLElement>(".fd-col-assist")!;
        // the table's one-line need (1000px: its columns and what the table adds round them) and the 2px round the table
        expect(container.querySelector(".fd-table-wrap")).toHaveAttribute("data-need", "1000");
        expect(assist.style.getPropertyValue("--fd-assist-need")).toBe("1002px");
        // the column says it was measured: kit.css gives it that need and not its share
        expect(assist).toHaveAttribute("data-need");
        // a table not on one line (a place under 640px) asks for nothing: the assist has kit.css's 40rem
        oneLine = "";
        watched!();
        expect(assist.style.getPropertyValue("--fd-assist-need")).toBe("");
        expect(assist).not.toHaveAttribute("data-need");
        oneLine = "1";
        watched!();
        expect(assist.style.getPropertyValue("--fd-assist-need")).toBe("1002px");
        // gone, the table asks for nothing any more
        rerender(view(false));
        expect(assist.style.getPropertyValue("--fd-assist-need")).toBe("");
        expect(assist).not.toHaveAttribute("data-need");
      });

      it("counts a table's text whole in what it needs, its columns held as they are with the text at its measure", () => {
        // on one line with its text at the measure the table is 1000px; its text whole (a finding's detail on one line) 1400px
        tableWidth = 1000;
        boxWidth = 1172;
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          if (this.tagName === "TABLE")
            return { width: this.parentElement?.getAttribute("data-measure") === "whole" ? 1400 : tableWidth } as DOMRect;
          return { width: this.tagName === "TH" ? (OWN[this.textContent ?? ""] ?? 0) : 0 } as DOMRect;
        });
        const view = (paragraph: boolean) => (
          <Table head={["name", "what it does"]}>
            <tbody>
              <Tr>
                <Td>Disk space of the root</Td>
                <Td fill>{paragraph ? <p>Disk space of the root volume, by the free blocks of its file system.</p> : "Disk space."}</Td>
              </Tr>
            </tbody>
          </Table>
        );
        const { container } = render(view(true));
        const box = container.querySelector(".fd-table-wrap")!;
        expect(box).toHaveAttribute("data-need", "1400");
        expect(fits(container)).toEqual([["180px", "300px"]]);
        expect(box).not.toHaveAttribute("data-measure");
        expect(box).not.toHaveAttribute("data-tight");
        // a text that is no paragraph is on one line in the first measure already
        const other = render(view(false));
        expect(other.container.querySelector(".fd-table-wrap")).toHaveAttribute("data-need", "1000");
        expect(kit).toContain(
          '.fd-table-wrap[data-measure="whole"] > .fd-table td.fd-fill :is(p, pre) { max-width: none; max-inline-size: none; }',
        );
        // a comparison's short paragraph (a verdict's reason) is whole where it is not tight; an error keeps the measure
        expect(kit).toContain(".fd-table-wrap:not([data-tight]) > .fd-table-fit td p:not(.fd-error) { max-inline-size: none; }");
      });

      it("stands the columns under each other where the lead's comparison does not stand on one line beside the assist (data-stacked)", () => {
        // the run's comparison needs 1400px on one line, in a panel 2px wider than its table and a column 48px wider than
        // the panel: 1450px. The runs beside it need 1002px
        tableWidth = 1000;
        boxWidth = 1200;
        let row = 2500;
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          if (this.tagName === "TABLE") return { width: this.classList.contains("fd-table-fit") ? 1400 : 1000 } as DOMRect;
          if (this.classList.contains("fd-cols")) return { width: row } as DOMRect;
          if (this.classList.contains("fd-col-assist")) return { width: 702 } as DOMRect;
          if (this.classList.contains("fd-col")) return { width: 1250 } as DOMRect;
          if (this.classList.contains("fd-panel")) return { width: 1202 } as DOMRect;
          // the runs' table in its 700px; the run's in its 1200px
          if (this.classList.contains("fd-table-wrap")) return { width: this.closest(".fd-col-assist") ? 700 : boxWidth } as DOMRect;
          return { width: this.tagName === "TH" ? (OWN[this.textContent ?? ""] ?? 0) : 0 } as DOMRect;
        });
        const { container } = render(
          <Cols from="l">
            <Column>
              <Panel title="Run">{table(true)}</Panel>
            </Column>
            <Column assist>
              <Panel title="Runs">{table()}</Panel>
            </Column>
          </Cols>,
        );
        const cols = container.querySelector(".fd-cols")!;
        // 2500px: the run has 1498px beside the runs, its comparison 1450px; side by side
        expect(cols).not.toHaveAttribute("data-stacked");
        // 2400px: 1398px beside the runs; the run's values would wrap: under each other
        row = 2400;
        watched!();
        expect(cols).toHaveAttribute("data-stacked");
        // the runs asking for nothing (a place under 640px): side by side, the assist at its share
        oneLine = "";
        watched!();
        expect(cols).not.toHaveAttribute("data-stacked");
      });

      it("stands the columns under each other where an assist whose table is not measured leaves the lead's comparison too little", () => {
        // the runs not measured (their place 384px, under 640px); the run's comparison needs 1450px with its sides: 1172px
        // less the gap and the runs' 384px leave it less
        tableWidth = 1000;
        boxWidth = 1200;
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          if (this.tagName === "TABLE") return { width: this.classList.contains("fd-table-fit") ? 1400 : 1000 } as DOMRect;
          if (this.classList.contains("fd-cols")) return { width: 1172 } as DOMRect;
          if (this.classList.contains("fd-col-assist")) return { width: 384 } as DOMRect;
          if (this.classList.contains("fd-col")) return { width: 1250 } as DOMRect;
          if (this.classList.contains("fd-panel")) return { width: 1202 } as DOMRect;
          // the runs' table in its 700px; the run's in its 1200px
          if (this.classList.contains("fd-table-wrap")) return { width: this.closest(".fd-col-assist") ? 700 : boxWidth } as DOMRect;
          return { width: this.tagName === "TH" ? (OWN[this.textContent ?? ""] ?? 0) : 0 } as DOMRect;
        });
        const { container } = render(
          <Cols from="l">
            <Column>
              <Panel title="Run">{table(true)}</Panel>
            </Column>
            <Column assist>
              <Panel title="Runs">{table()}</Panel>
            </Column>
          </Cols>,
        );
        // the runs' table in a place under 640px (not on one line), the run's comparison on one line
        const prior = vi.mocked(window.getComputedStyle).getMockImplementation()!;
        vi.mocked(window.getComputedStyle).mockImplementation((el: Element, pseudo?: string | null) => {
          const style = prior(el, pseudo);
          if (el.tagName !== "TABLE" || el.classList.contains("fd-table-fit")) return style;
          return { getPropertyValue: (name: string) => (name === "--fd-one-line" ? "" : style.getPropertyValue(name)) } as CSSStyleDeclaration;
        });
        watched!();
        const assist = container.querySelector<HTMLElement>(".fd-col-assist")!;
        expect(assist.querySelector(".fd-table-wrap"), "the runs ask for nothing").not.toHaveAttribute("data-need");
        expect(container.querySelector(".fd-cols")).toHaveAttribute("data-stacked");
      });

      it("keeps a table with a text one line a row where only a column of whole parts (breaks) does not keep its line", () => {
        // 84px: the schedule and the name keep their lines; whom it notifies does not, but its parts break onto lines of
        // their own (breaks): the row stays one line, the text beside the facts
        tableWidth = 1274;
        boxWidth = 1100;
        const { container } = render(
          <Table head={["on", "check", "schedule", { label: "notify", breaks: true }, "last result"]}>
            <tbody>
              <Tr>
                <Td>on</Td>
                <Td>check one</Td>
                <Td>with Example daily</Td>
                <Td>on warning, critical or error</Td>
                <Td fill>Disk space of the root volume.</Td>
              </Tr>
            </tbody>
          </Table>,
        );
        const box = container.querySelector(".fd-table-wrap")!;
        expect(box.querySelectorAll("th[data-breaks]")).toHaveLength(1);
        expect(box).toHaveAttribute("data-tight");
        expect(box).not.toHaveAttribute("data-crowded");
        expect(fits(container)).toEqual([["", "296px", "210px", "", ""]]);
        expect(read("README.md")).toContain("but a column of whole parts (`breaks`");
      });
    });
  });
});
