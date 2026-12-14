// A box of quoted text (kit Code) that scrolls does so inside whole lines (`lines`), never inside a height in pixels: 200,
// 240, 320, 360 and 480px each cut a line in half at the kit's code line (0.9375rem at 1.5), the top of the next line
// standing in the box as if the text ended there.
import { render } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HostCommand } from "../../../src/components/HostCommand";
import { TestLog } from "../../../src/components/TestSteps";

const SRC = resolve(__dirname, "../../../src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "kit" ? [] : sources(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

describe("Code boxes scroll inside whole lines", () => {
  it("no page or part gives a Code box a height in pixels", () => {
    const found = sources(SRC).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line, i) => ({ where: `${path.slice(SRC.length + 1)}:${i + 1}`, line }))
        .filter(({ line }) => /<Code\b[^>]*\bmaxHeight=/.test(line))
        .map(({ where }) => where),
    );
    expect(found).toEqual([]);
  });

  it("a host command's output scrolls inside 15 lines", () => {
    const { container } = render(<HostCommand item={{ args: { command: "ls" }, reason: null, status: "executed", result: { exit_code: 0, output: "a\nb" } } as never} />);
    const out = Array.from(container.querySelectorAll("pre.fd-code")).find((el) => el.textContent === "a\nb") as HTMLElement;
    expect(out).toHaveClass("fd-code-lines");
    expect(out.style.getPropertyValue("--code-lines")).toBe("15");
    expect(out.style.maxHeight).toBe("");
  });

  it("a test's log shows every step: no scroll box of its own (on a phone its wrapped lines filled ten lines with three steps)", () => {
    const { container } = render(<TestLog steps={[{ t: 0, text: "connecting" }]} />);
    const log = container.querySelector("pre.fd-code") as HTMLElement;
    expect(log).not.toHaveClass("fd-code-scroll");
    expect(log).not.toHaveClass("fd-code-lines");
    expect(log.style.getPropertyValue("--code-lines")).toBe("");
    expect(log.style.maxHeight).toBe("");
  });

  it("a test's log is as wide as its place, not as its longest line (at 3440 it stood half the width of its panel: lane 6 shots)", () => {
    const { container } = render(<TestLog steps={[{ t: 0, text: "connecting" }]} />);
    expect(container.querySelector("pre.fd-code")).toHaveClass("fd-code-fill");
  });
});
