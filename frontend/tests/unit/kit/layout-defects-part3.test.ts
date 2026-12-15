// The style rules behind four layout defects the automated UI check found. jsdom has no layout, so these read the rules:
// that the boxes really keep their size, clip or wrap is proved by the e2e states check (ui-states.spec.ts) in the Linux gate.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const kit = readFileSync(resolve(process.cwd(), "src/kit/kit.css"), "utf8");
const tokens = readFileSync(resolve(process.cwd(), "src/kit/tokens.css"), "utf8");

/** The declaration block of the rule with exactly this selector (the first one). */
function rule(selector: string): string {
  const at = kit.split("\n").find((line) => line.startsWith(`${selector} {`));
  if (!at) throw new Error(`no rule ${selector}`);
  return at;
}

describe("a pane's head keeps the height of its lines", () => {
  it("does not shrink in the pane's column, so wrapped meta never runs over the body", () => {
    expect(rule(".fd-pane > .fd-panel-head")).toContain("flex: none");
  });
});

describe("the page head's under-row clips at its foot only", () => {
  it("shows what stands past its sides and clips the block axis", () => {
    const line = rule(".fd-head-sticky > .fd-head-under");
    expect(line).toContain("overflow-x: visible");
    expect(line).toContain("overflow-y: clip");
  });
});

describe("text sizes that multiply lh are whole pixels", () => {
  const rem = 16;
  const lineHeights = [...kit.matchAll(/font:[^;]*?\/(\d*\.?\d+)(rem)?\b/g), ...tokens.matchAll(/line-height:\s*(\d*\.?\d+)(rem)?/g)];

  it("no mono or sans body font of 0.9375rem uses a unitless line height (22.5px)", () => {
    expect(kit).not.toMatch(/0\.9375rem\/1\.5\b/);
    expect(tokens).not.toMatch(/font-size: 0\.9375rem; line-height: 1\.5\b/);
  });

  it("every 0.9375rem line height is a whole number of pixels", () => {
    const found = [...kit.matchAll(/0\.9375rem\/([\d.]+)rem/g)].map((m) => Number(m[1]) * rem);
    expect(found.length).toBeGreaterThan(0);
    for (const px of found) expect(Number.isInteger(px)).toBe(true);
    expect(lineHeights.length).toBeGreaterThan(0);
  });

  it("the composer text and the text box (both field-sizing: content) use it", () => {
    expect(rule(".fd-composer-text")).toContain("0.9375rem/1.375rem");
    expect(rule(".fd-input, .fd-select, .fd-textarea")).toContain("0.9375rem/1.375rem");
  });
});
