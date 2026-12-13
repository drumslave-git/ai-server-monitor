// The kit parts of the rules' fourth review: a phone's head keeps the page's main action (save) beside the title, its icon
// at work while it works; the menu "more actions" opens keeps the page's edge; and a short desktop window's rail leaves
// the brand's two lines out, named as a choice. (happy-dom applies no layout, so the rules are pinned in kit.css and the
// markup they hang on is checked here; how they look is measured in a browser, tests/e2e/page-head.fixed.spec.ts.)
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Button, IconButton, PageHeader } from "../../../src/kit";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const readme = readFileSync(resolve(process.cwd(), "src/kit/README.md"), "utf8");
const phone = () => {
  const from = kit.lastIndexOf("@media (max-width: 760px) {", kit.indexOf(".fd-head h1 { font-size: 1.125rem; }"));
  const block = kit.slice(from);
  return block.slice(0, block.indexOf("\n}\n"));
};
const anchored = () => {
  const from = kit.indexOf("@supports (position-area: block-end) {\n  .fd-head-more .fd-btn-icon");
  const block = kit.slice(from);
  return block.slice(0, block.indexOf("\n}\n"));
};

describe("a phone's head keeps the page's main action beside the title", () => {
  it("marks the page's main action and leaves it out of what the menu folds", () => {
    render(
      <PageHeader title="Battery below half">
        <Button icon="remove" variant="danger">
          delete
        </Button>
        <Button icon="discard">discard</Button>
        <Button icon="save" variant="primary">
          save
        </Button>
      </PageHeader>,
    );
    const save = screen.getByRole("button", { name: "save" });
    expect(save).toHaveClass("fd-btn-head-main");
    for (const name of ["delete", "discard"]) expect(screen.getByRole("button", { name })).not.toHaveClass("fd-btn-head-main");
    // one save: the button beside the title is the page's own, not a copy of the one in the menu
    expect(screen.getAllByRole("button", { name: "save" })).toHaveLength(1);
    expect(save.parentElement).toHaveClass("fd-head-acts");
  });

  it("kit.css: only two or more other buttons fold; the main action stays out of the closed menu", () => {
    const block = phone();
    expect(block).toContain(
      ".fd-head-acts:has(> .fd-btn:not(.fd-btn-head-main) ~ .fd-btn:not(.fd-btn-head-main)):not(:popover-open) > .fd-btn:not(.fd-btn-head-main) { display: none; }",
    );
    expect(block).toContain(
      ".fd-head-actions:has(> .fd-head-acts > .fd-btn:not(.fd-btn-head-main) ~ .fd-btn:not(.fd-btn-head-main)) > .fd-head-more { display: block; }",
    );
    // the main action is its icon alone on a phone, its word its name
    expect(block).toContain(".fd-head .fd-head-acts > .fd-btn.fd-btn-head-main { position: relative; width: var(--control); padding-inline: 0; }");
    // the old rule folded every button, save too (two taps, and "saving…" out of view as the menu shut)
    expect(kit).not.toContain(".fd-head-acts:has(> .fd-btn ~ .fd-btn):not(:popover-open) > .fd-btn { display: none; }");
  });

  it("kit.css: while the menu is open the main action stays where it stood, its icon alone beside \"more actions\"", () => {
    const block = anchored();
    expect(block).toContain(
      ".fd-head .fd-head-acts:popover-open > .fd-btn.fd-btn-head-main { position: fixed; inset: auto; margin: 0 10px 0 0; position-anchor: --fd-head-more; position-area: center inline-start; width: var(--control); padding: 0; justify-content: center; }",
    );
    expect(block).toContain(
      ".fd-head-acts:popover-open > .fd-btn-head-main > .fd-btn-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }",
    );
    // the line keeps its width: "more actions" keeps the room the main action took
    expect(block).toContain(
      ".fd-head-actions:has(> .fd-head-acts:popover-open > .fd-btn-head-main) > .fd-head-more { margin-inline-start: calc(var(--control) + 10px); }",
    );
    // a browser without anchor positioning shows it in the menu then (named in the README)
    expect(readme).toContain("a browser without anchor positioning shows it in\n  the menu then");
  });

  it("kit.css: a button at work blinks its icon as the spinner does, still under reduced motion", () => {
    expect(kit).toContain('.fd-btn[aria-busy="true"] > .fd-icon { animation: fd-blink 1s step-end infinite; }');
    expect(kit).toContain('@media (prefers-reduced-motion: reduce) { .fd-spin, .fd-btn[aria-busy="true"] > .fd-icon { animation: none; } }');
    render(
      <Button icon="save" variant="primary" aria-busy>
        saving…
      </Button>,
    );
    const button = screen.getByRole("button", { name: "saving…" });
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector(":scope > .fd-icon")).not.toBeNull();
  });
});

describe("the menu \"more actions\" opens keeps the page's edge", () => {
  it("kit.css: its start keeps the page's padding from the window's edge, as its end does under the button", () => {
    // a check's menu (its run button's long name wrapped) was as wide as the window allows and touched its left edge
    expect(anchored()).toContain(
      ".fd-head-acts:popover-open { inset: auto; margin: var(--space-1) 0 0 var(--fd-main-x); position-anchor: --fd-head-more; position-area: block-end span-inline-start; }",
    );
    expect(kit).toMatch(/\.fd-main \{ --fd-main-y: var\(--space-4\); --fd-main-x: var\(--space-4\); \}/);
    expect(readme).toContain("the menu keeping the page's edge (its padding) at\n  both sides");
  });

  it("is still the page's own buttons, its trigger an icon button", () => {
    render(
      <PageHeader title="Disk usage">
        <IconButton icon="run" label="Run Disk usage alone, without Example daily" />
        <Button icon="discard">discard</Button>
        <Button icon="save" variant="primary">
          save
        </Button>
      </PageHeader>,
    );
    const more = screen.getByRole("button", { name: "more actions" });
    expect(more).toHaveAttribute("popovertarget", document.querySelector(".fd-head-acts")!.id);
  });
});

describe("a short desktop window's rail", () => {
  it("leaves the brand's two lines out under 900px, named in the README as a choice", () => {
    expect(kit).toContain("@media (min-width: 761px) and (max-height: 899px) {\n  .fd-rail .fd-brand .fd-meta { display: none; }\n}");
    expect(readme).toContain("beside the page in a window shorter than 900 px (a laptop's 1280x800 included) the brand's two lines under the mark go");
    expect(readme).toContain("a choice, the mark's lamp still says live or reconnecting (its hint), and the version is then out of view");
  });
});
