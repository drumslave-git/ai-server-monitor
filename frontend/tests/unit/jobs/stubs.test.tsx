import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CheckResult } from "../../../src/components/CheckResult";
import { CheckProposals } from "../../../src/components/Proposals";
import { ScriptDiff } from "../../../src/components/ScriptDiff";
import { GLYPHS } from "../../../src/kit/icons";

describe("stubs of the script-check lanes", () => {
  it("CheckProposals renders nothing yet", () => {
    const { container } = render(<CheckProposals slug="docker:status" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("CheckResult shows the status word and the output", () => {
    render(
      <CheckResult
        result={{ status: "warn", summary: "Disk 91 %", findings: [], perf: [], output: "WARNING - disk 91 %", output_bytes: 19, duration_s: 0.2, params: [], secrets: [] }}
      />,
    );
    expect(screen.getByText("warning")).toBeInTheDocument();
    expect(screen.getByText("WARNING - disk 91 %").tagName).toBe("PRE");
  });

  it("ScriptDiff shows both texts", () => {
    render(<ScriptDiff before="echo old" after="echo new" />);
    expect(screen.getByText("echo old")).toBeInTheDocument();
    expect(screen.getByText("echo new")).toBeInTheDocument();
  });

  it("the kit has the icons the script-check pages use", () => {
    for (const name of ["proposals", "scripts", "gallery", "ai", "chart", "diff", "update", "fix", "secret", "test"]) expect(GLYPHS, name).toHaveProperty(name);
  });
});
