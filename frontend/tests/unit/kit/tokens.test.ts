// The light colours are written twice in tokens.css: once for a system that asks for light, once as the class `.fd-light` that
// the box the PDF's charts are drawn in wears (so they are light whatever the page is). The two lists must stay equal.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/kit/tokens.css"), "utf8");

const declarations = (block: string) => [...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]);

describe("the light colours", () => {
  it("are the same for the system's light and for the .fd-light class", () => {
    const media = /@media \(prefers-color-scheme: light\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1];
    const forced = /\.fd-light \{([^}]*)\}/.exec(css)?.[1];
    expect(media).toBeDefined();
    expect(forced).toBeDefined();
    const system = declarations(media!);
    expect(system.length).toBeGreaterThan(10);
    expect(declarations(forced!)).toEqual(system);
    expect(forced).toContain("color-scheme: light");
  });
});
