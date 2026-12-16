// The kit's parts for numbers of a conversation and of the models: Sheet, StackBar, MeterButton, an assist Pane drawn only
// beside its lead, and a table of figures whose names column grows.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cols, MeterButton, Pane, Sheet, StackBar, Table, Td, Tr } from "../../../src/kit";
import { installDialogBehaviour } from "./part1-support";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const readme = readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8");

let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
});
afterEach(() => {
  dialogs.remove();
  vi.restoreAllMocks();
});

describe("Sheet", () => {
  it("opens as a modal named by its title, with a close button in its head", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Sheet title="Numbers" onClose={onClose}>
        <p>inside</p>
      </Sheet>,
    );
    const sheet = screen.getByRole("dialog", { name: "Numbers" });
    expect(sheet).toHaveClass("fd-dialog", "fd-sheet");
    expect(dialogs.showModal).toHaveBeenCalledTimes(1);
    expect(within(sheet).getByText("inside")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a press on the page around it closes it; a press inside does not", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Sheet title="Numbers" onClose={onClose}>
        <p>inside</p>
      </Sheet>,
    );
    await user.click(screen.getByText("inside"));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("dialog", { name: "Numbers" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stands at the window's foot, its head staying in view as its body scrolls", () => {
    expect(kit).toMatch(/dialog\.fd-sheet/);
    expect(kit).toMatch(/\.fd-sheet > \.fd-dialog-body > h2 \{[^}]*position: sticky;[^}]*top: calc\(-1 \* var\(--fd-dialog-pad\)\);[^}]*background: var\(--panel\);/);
  });
});

describe("StackBar", () => {
  const parts = [
    { label: "system", value: 2000, tone: "text" as const, estimated: true },
    { label: "history", value: 6000, tone: "info" as const, estimated: true },
    { label: "reply", value: 200, tone: "ok" as const },
  ];

  it("draws each part in its share of the total and names it in the key, an estimate marked ≈", () => {
    render(<StackBar label="What fills the context" parts={parts} total={16400} mark={{ label: "cached", value: 4100 }} rest="free" />);
    const bar = screen.getByRole("figure", { name: "What fills the context" });
    const fills = bar.querySelectorAll<HTMLElement>(".fd-stackbar-bar > .fd-bar-fill:not(.fd-stackbar-mark)");
    expect([...fills].map((f) => [f.style.left, f.style.width])).toEqual([
      ["0%", "12.195121951219512%"],
      ["12.195121951219512%", "36.58536585365854%"],
      ["48.78048780487805%", "1.2195121951219512%"],
    ]);
    expect(bar.querySelector<HTMLElement>(".fd-stackbar-mark")!.style.width).toBe("25%");
    expect(bar).toHaveTextContent("system ≈2,000");
    expect(bar).toHaveTextContent("history ≈6,000");
    expect(bar).toHaveTextContent("reply 200");
    expect(bar).toHaveTextContent("cached 4,100");
    expect(bar).toHaveTextContent("free 8,200");
  });

  it("draws each swatch of the key as its part is drawn on the bar: the mark as its outline, the rest as the edged ground", () => {
    render(<StackBar label="What fills the context" parts={parts} total={16400} mark={{ label: "cached", value: 4100 }} rest="free" />);
    const bar = screen.getByRole("figure", { name: "What fills the context" });
    const lamp = (word: string) => within(bar).getByText(new RegExp(`^${word} `)).previousElementSibling!;
    expect(lamp("system")).toHaveClass("fd-lamp-text");
    expect(lamp("history")).toHaveClass("fd-lamp-info");
    expect(lamp("reply")).toHaveClass("fd-lamp-ok");
    // the mark: the bar's outline (2px in the text colour, nothing filled), not a fill in the text colour like system's
    expect(lamp("cached").className).toBe("fd-lamp fd-lamp-next");
    expect(kit).toMatch(/\.fd-lamp-next \{ background: transparent; box-shadow: inset 0 0 0 2px var\(--text\); \}/);
    expect(kit).toMatch(/\.fd-stackbar-mark \{[^}]*background: transparent; box-shadow: inset 0 0 0 2px var\(--text\);/);
    // the rest: the bar's ground, raised and edged in the line colour, on the bar and in the key
    expect(lamp("free").className).toBe("fd-lamp fd-lamp-ground");
    expect(kit).toMatch(/\.fd-lamp-ground \{ background: var\(--raised\); box-shadow: inset 0 0 0 1px var\(--line\); \}/);
    expect(kit).toMatch(/\.fd-bar \{[^}]*background: var\(--raised\);/);
    expect(kit).toMatch(/\.fd-stackbar-bar \{[^}]*box-shadow: inset 0 0 0 1px var\(--line\);/);
    // no word of a state beside a swatch: the key's words are the parts' own
    for (const word of ["cached", "free"]) expect(lamp(word).parentElement!.className).toBe("fd-status");
  });

  it("without a rest or a mark the key has the parts alone; an empty part is in the key but not drawn", () => {
    render(<StackBar label="prompt" parts={[{ label: "prompt", value: 900, tone: "info" }, { label: "reply", value: 0, tone: "ok" }]} total={900} />);
    const bar = screen.getByRole("figure", { name: "prompt" });
    expect(bar.querySelectorAll(".fd-stackbar-bar > .fd-bar-fill")).toHaveLength(1);
    expect(bar.querySelector(".fd-stackbar-mark")).toBeNull();
    expect(bar).toHaveTextContent("prompt 900");
    expect(bar).toHaveTextContent("reply 0");
    expect(bar).not.toHaveTextContent("free");
  });

  it("formats the numbers as it is told", () => {
    render(<StackBar label="gb" parts={[{ label: "used", value: 3, tone: "info" }]} total={4} rest="free" format={(n) => `${n} GB`} />);
    expect(screen.getByRole("figure", { name: "gb" })).toHaveTextContent(/used 3 GB.*free 1 GB/);
  });
});

describe("MeterButton", () => {
  it("is a small button with a meter and its words, named by both", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<MeterButton label="context used" value={3} max={10} text="ctx 30 %" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "context used: ctx 30 %" });
    expect(button).toHaveClass("fd-btn-small", "fd-meter-btn");
    expect(button).toHaveTextContent("ctx 30 %");
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("draws its empty cells in the line colour, apart from the button they stand on, and every empty cell with a strong outline (3 : 1)", () => {
    expect(kit).toMatch(/\.fd-meter-btn \{[^}]*--cell-empty: var\(--line\);/);
    expect(kit).toMatch(/^\.fd-cell \{[^}]*box-shadow: inset 0 0 0 1px var\(--line-strong\);/m);
    // a filled, planned or marker cell draws its own edge (or none)
    for (const own of ["fd-cell-ok", "fd-cell-warn", "fd-cell-crit", "fd-cell-info", "fd-cell-text", "fd-cell-next", "fd-cell-now"])
      expect(kit, own).toMatch(new RegExp(`^\\.${own} \\{[^}]*box-shadow:`, "m"));
  });

  it("keeps the room of its widest words, its words at its start, drawn by nothing a reader or a screen reader meets", () => {
    // lane 6 review, round 2: "ctx 37 %" was wider than "ctx —", so the composer's row changed when the first number came
    render(<MeterButton label="context used" value={0} max={1} text="ctx —" widest="ctx 100 %" onClick={() => {}} />);
    const button = screen.getByRole("button", { name: "context used: ctx —" });
    const words = button.querySelector(".fd-meter-btn-text")!;
    expect(words).toHaveAttribute("data-widest", "ctx 100 %");
    expect(button.textContent).toBe("ctx —");
    expect(kit).toMatch(/^\.fd-meter-btn-text\[data-widest\] \{ display: inline-flex; flex-direction: column; align-items: flex-start; \}$/m);
    expect(kit).toMatch(/^\.fd-meter-btn-text\[data-widest\]::after \{ content: attr\(data-widest\); display: block; height: 0; overflow: hidden; visibility: hidden; \}$/m);
    expect(readme).toContain("`widest` keeps the room of its widest words");
  });

  it("without widest is as wide as its words", () => {
    render(<MeterButton label="context used" value={3} max={10} text="ctx 30 %" onClick={() => {}} />);
    expect(screen.getByRole("button", { name: "context used: ctx 30 %" }).querySelector(".fd-meter-btn-text")).not.toHaveAttribute("data-widest");
  });

  it("is its words alone on a phone, documented in the README", () => {
    expect(kit).toMatch(/@media \(max-width: 760px\) \{ \.fd-meter-btn \.fd-cells \{ display: none; \} \}/);
    expect(readme).toContain("on a phone its words alone");
  });
});

describe("Pane beside", () => {
  it("marks an assist column that is drawn only beside its lead", () => {
    render(
      <Cols from="xl">
        <Pane label="lead">lead</Pane>
        <Pane assist beside label="numbers">
          numbers
        </Pane>
        <Pane assist label="plain">
          plain
        </Pane>
      </Cols>,
    );
    expect(screen.getByRole("region", { name: "numbers" })).toHaveClass("fd-col-assist", "fd-pane-beside");
    expect(screen.getByRole("region", { name: "plain" })).not.toHaveClass("fd-pane-beside");
    expect(screen.getByRole("region", { name: "lead" })).not.toHaveClass("fd-pane-beside");
  });

  it.each([
    ["m", "61rem"],
    ["l", "1024px"],
    ["xl", "1440px"],
    ["xxl", "2240px"],
  ])("below the width its Cols stack at (%s: %s) it is not drawn", (from, width) => {
    expect(kit).toContain(`@container fd-main (width < ${width}) { .fd-cols-${from} > .fd-pane-beside { display: none; } }`);
  });
});

describe("Table grow", () => {
  it("marks the column that takes the rest of a table of figures", () => {
    render(
      <Table head={[{ label: "server · model", role: "source", grow: true }, { label: "calls", role: "number" }]}>
        <tbody>
          <Tr>
            <Td>gpu-a · qwen</Td>
            <Td right>4</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    const [name, calls] = screen.getAllByRole("columnheader");
    expect(name).toHaveClass("fd-th-grow");
    expect(calls).not.toHaveClass("fd-th-grow");
  });

  it("spans its place where the cells stand on one line and shares the room with the figures, and no empty cell ends the row", () => {
    expect(kit).toContain(
      ".fd-table-wrap:not([data-tight], [data-measure]) > .fd-table[data-rooms]:not(:has(td.fd-cut, td.fd-fill)) { width: 100%; }",
    );
    // the figures' columns are no fixed measure here: they take their share of the spare room too
    expect(kit).toContain(
      ".fd-table-wrap:not([data-tight], [data-measure]) > .fd-table[data-rooms]:not(:has(td.fd-cut, td.fd-fill)) th.fd-th-number { width: auto; }",
    );
    expect(kit).not.toContain("th.fd-th-grow { width: 100%; }");
    expect(kit).toContain(".fd-table:not(.fd-table-fit, :has(td.fd-cut, td.fd-fill, th.fd-th-grow)) tr::after { content: \"\"; display: table-cell; width: 100%; }");
    expect(readme).toMatch(/gives the column of its rows' names `grow`/);
  });
});

describe("Hint near the window edge", () => {
  it("keeps an inline margin, so the browser shifts it inside the window a gap off the edge", () => {
    expect(kit).toContain(".fd-hint { inset: auto; margin: var(--space-1) var(--space-2); position-area: block-start; position-try-fallbacks: flip-block; }");
    // a hint that stands from its button's end keeps that end at the button's
    for (const at of [".fd-head-actions .fd-hint", ".fd-table td.fd-right .fd-hint", ".fd-command-actions .fd-hint"])
      expect(kit).toMatch(new RegExp(`${at.replace(/\./g, "\\.")} \\{[^}]*margin-inline-end: 0;`));
    expect(readme).toContain("shifted inside the window a small gap off the edge");
  });
});

describe("A table in an inset panel among a form's fields", () => {
  it("keeps the inset of a table in a panel, wide and stacked, its cells off the panel's border", () => {
    expect(kit).toContain(".fd-form-group .fd-panel-inset .fd-table :is(th, td):first-child { padding-left: var(--space-5); }");
    expect(kit).toContain(".fd-form-group .fd-panel-inset .fd-table :is(th, td):last-child { padding-right: var(--space-5); }");
    expect(kit).toContain(".fd-form-group .fd-panel-inset .fd-table-stack tr { padding-inline: var(--space-5); }");
    expect(kit).toContain(".fd-form-group .fd-panel-inset .fd-table-dense.fd-table-stack tr { padding-inline: var(--space-4); }");
    // stacked, the cells hold no inset of their own: it is the row's, after the cell rule so it wins at the same weight
    const stacked = ".fd-form-group .fd-panel-inset .fd-table-stack :is(th, td):is(:first-child, :last-child) { padding-inline: 0; }";
    expect(kit).toContain(stacked);
    expect(kit.indexOf(stacked)).toBeGreaterThan(kit.indexOf(".fd-form-group .fd-panel-inset .fd-table :is(th, td):last-child {"));
    // a table standing bare among the fields still starts and ends with them
    expect(kit).toContain(".fd-form-group .fd-table :is(th, td):first-child { padding-left: 0; }");
    expect(readme.replace(/\s+/g, " ")).toContain("keeps the inset of a table in a panel, its first and last cells off the panel's border");
  });
});
