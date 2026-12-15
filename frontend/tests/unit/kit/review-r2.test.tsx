// The kit parts of the second visual review: the decisions of a card that share their line, a button whose word may be cut,
// a link button in a meta line, the fill of a tag by tone. (happy-dom applies no layout, so the rules are pinned in kit.css
// and the markup the rules hang on is checked here; how they look is measured in a browser.)
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Actions, Button, Meta, Parts, Tag } from "../../../src/kit";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const rule = (selector: string) => {
  const start = kit.indexOf(`${selector} {`);
  expect(start, `kit.css has ${selector}`).toBeGreaterThan(-1);
  return kit.slice(start, kit.indexOf("}", start));
};

describe("review r2 (kit)", () => {
  it("Actions fill: the decisions stand in tracks of one width that a wide card does not stretch, a link keeps its own", () => {
    render(
      <Actions fill>
        <Button variant="primary">approve all</Button>
        <Button>reject all</Button>
        <Button variant="link">details</Button>
      </Actions>,
    );
    expect(screen.getByRole("button", { name: "approve all" }).parentElement).toHaveClass("fd-actions", "fd-actions-fill");
    // a track is the longest decision's width and its share of the spare room; the tracks a card has room for stay, empty
    // ones too, so three buttons in a 1400px card are not three thirds of it (v0.20.0 stretched them to 530-800px)
    expect(rule(".fd-actions-fill")).toContain("grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--fill-button)), 1fr));");
    expect(rule(".fd-actions-fill > .fd-btn-link")).toContain("justify-self: start;");
    expect(readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8")).not.toContain("flex: 1 1 var(--fill-button)");
    expect(readFileSync(resolve(process.cwd(), "src/kit/tokens.css"), "utf8")).toContain("--fill-button: 17rem;");
  });

  it("Actions without fill stays as it was", () => {
    render(
      <Actions>
        <Button>save</Button>
      </Actions>,
    );
    expect(screen.getByRole("button", { name: "save" }).parentElement).not.toHaveClass("fd-actions-fill");
  });

  it("Button cut: its word is a span that may end in an ellipsis, its icon stays whole", () => {
    render(
      <Button variant="link" icon="mcp" cut>
        test-server__check_host
      </Button>,
    );
    const button = screen.getByRole("button", { name: "test-server__check_host" });
    expect(button).toHaveClass("fd-btn-link", "fd-btn-cut");
    expect(button.querySelector(":scope > .fd-btn-text")).toHaveTextContent("test-server__check_host");
    expect(rule(".fd-btn-cut")).toContain("min-width: 0");
    const text = rule(".fd-btn-cut > .fd-btn-text");
    for (const part of ["overflow: hidden", "text-overflow: ellipsis"]) expect(text).toContain(part);
  });

  it("a Button without cut has no text span", () => {
    render(<Button>save</Button>);
    expect(screen.getByRole("button", { name: "save" }).querySelector(".fd-btn-text")).toBeNull();
  });

  it("a link button in a meta line is in the line's own type", () => {
    render(
      <Meta>
        <Parts>
          {"requested 3 min ago"}
          <Button variant="link">show in the audit log</Button>
        </Parts>
      </Meta>,
    );
    expect(screen.getByRole("button", { name: "show in the audit log" }).closest(".fd-meta")).not.toBeNull();
    expect(rule(".fd-meta .fd-btn-link")).toContain("font: inherit");
  });

  it("a tag that asks for attention is filled, an ok or info tag is outlined", () => {
    render(
      <>
        <Tag tone="ok">100</Tag>
        <Tag tone="crit">50</Tag>
      </>,
    );
    expect(screen.getByText("100").closest(".fd-tag")).toHaveClass("fd-tag-ok");
    expect(screen.getByText("50").closest(".fd-tag")).toHaveClass("fd-tag-crit");
    expect(rule(".fd-tag-ok")).not.toContain("background");
    expect(rule(".fd-tag-info")).not.toContain("background");
    expect(rule(".fd-tag-crit")).toContain("background: var(--crit)");
    expect(rule(".fd-tag-warn")).toContain("background: var(--warn)");
  });

  it("the lines of a panel start their text at the inset of its head", () => {
    expect(rule(".fd-panel-head")).toContain("var(--space-5)");
    expect(rule(".fd-item-main")).toContain("padding: var(--space-2) var(--space-5)");
    expect(rule(".fd-item-action")).toContain("padding-right: var(--space-5)");
    expect(rule(".fd-picker-head")).toContain("padding: var(--space-2) var(--space-5)");
    expect(rule(".fd-row")).toContain("padding: 14px var(--space-5)");
    expect(rule(".fd-table th:first-child, .fd-table td:first-child")).toContain("padding-left: var(--space-5)");
    expect(rule(".fd-panel-pad")).toContain("var(--space-4) var(--space-5)");
    // a card is a row of its panel (an MCP server, a proposal): its head and its form keep the same inset
    expect(rule(".fd-card-head")).toContain("padding: var(--space-1) var(--space-2) var(--space-1) var(--space-5)");
    expect(rule(".fd-card-body")).toContain("padding: var(--space-4) var(--space-5)");
  });
});
