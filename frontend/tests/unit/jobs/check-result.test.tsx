// The shared pieces of the check pages: CheckResult (full and compact), ScriptDiff, the helpers in jobs.ts, the kit's icons.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CheckResult, resultFacts, type CheckOutcome } from "../../../src/components/CheckResult";
import { takeExplain } from "../../../src/components/Explain";
import { ScriptDiff } from "../../../src/components/ScriptDiff";
import { exampleSummary, galleryHref, paramFields, paramValues } from "../../../src/jobs";
import { GLYPHS } from "../../../src/kit/icons";

const result = (over: Partial<CheckOutcome> = {}): CheckOutcome => ({
  status: "warn",
  summary: "Disk 91 %",
  findings: [],
  perf: [{ label: "used", uom: "%", value: 91, warn: "80", crit: "95", warn_value: 80, crit_value: 95, min: 0, max: 100 }],
  output: "WARNING - disk 91 %",
  output_bytes: 19,
  duration_s: 0.2,
  exit_code: 1,
  ...over,
});

describe("CheckResult explain", () => {
  it("a stored run (runId) has Explain for the run and for each finding; a Test run has none", async () => {
    const findings = [{ severity: "warn" as const, title: "Disk is filling", detail: "d", evidence: [] }];
    const { unmount } = render(<CheckResult result={result({ findings })} runId={5} />);
    expect(screen.getAllByRole("button", { name: "explain" })).toHaveLength(2);
    await userEvent.setup().click(screen.getAllByRole("button", { name: "explain" })[1]);
    expect(takeExplain()).toEqual({ runId: 5, finding: 0 });
    unmount();
    history.replaceState(null, "", "#/");
    render(<CheckResult result={result({ findings })} />);
    expect(screen.queryByRole("button", { name: "explain" })).not.toBeInTheDocument();
  });
});

describe("CheckResult", () => {
  it("shows the status word, the summary, the facts, the numbers and the whole output", () => {
    render(<CheckResult result={result({ findings: [{ severity: "warn", title: "Disk is filling", detail: "d", evidence: [] }] })} />);
    expect(screen.getAllByText("warning").length).toBeGreaterThan(0);
    expect(screen.getByText("Disk 91 %")).toBeInTheDocument();
    expect(document.body).toHaveTextContent("exit code 1 · 0.2 s · 19 B");
    expect(screen.getByRole("row", { name: /used 91% 80% 95% 0% 100%/ })).toBeInTheDocument();
    expect(screen.getByText("WARNING - disk 91 %")).toBeInTheDocument();
    expect(screen.getByText("Disk is filling")).toBeInTheDocument();
  });

  it("stands its numbers right, under columns of the number role, so their digits stand under each other", () => {
    render(<CheckResult result={result()} />);
    const heads = screen.getAllByRole("columnheader");
    expect(heads.map((h) => h.textContent)).toEqual(["number", "value", "warn", "crit", "min", "max"]);
    heads.slice(1).forEach((h) => expect(h).toHaveClass("fd-th-number"));
    const cells = [...screen.getByRole("row", { name: /used 91%/ }).querySelectorAll("td")];
    expect(cells[0]).not.toHaveClass("fd-right");
    cells.slice(1).forEach((c) => expect(c).toHaveClass("fd-right"));
  });

  it("shares the row among the numbers' columns: a comparison, a table at every width, never blocks of a name over each value", () => {
    render(<CheckResult result={result()} />);
    const table = screen.getByRole("table");
    // a comparison: a table that spans its place; under 640px each number's name takes a line over its value and limits,
    // which share the width under their names in the head (kit.css), never stacked blocks
    expect(table).toHaveClass("fd-table-fit");
    expect(table).not.toHaveClass("fd-table-stack");
    // the five things compared share the width under the name (kit.css reads --fd-compared)
    expect(table.style.getPropertyValue("--fd-compared")).toBe("5");
  });

  it("writes the limits as the script printed them when it gave no number, and a dash for a missing one", () => {
    render(<CheckResult result={result({ perf: [{ label: "load", uom: "", value: 1, warn: "10:20", crit: null, warn_value: null, crit_value: null, min: null, max: null }] })} />);
    expect(screen.getByRole("row", { name: /load 1 10:20 — — —/ })).toBeInTheDocument();
  });

  it("says so when the script printed nothing, and shows an error", () => {
    render(<CheckResult result={result({ output: "", error: "timed out", perf: [], status: "error", exit_code: null, output_bytes: null, duration_s: null })} />);
    expect(screen.getByText("The script printed nothing.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("timed out");
  });

  it.each([false, true])("does not show the first line twice when the error quotes it (compact: %s)", (compact) => {
    const failed = result({ status: "error", summary: "df: command not found", error: "exit code 127: df: command not found", exit_code: 127, perf: [], output: "df: command not found\n" });
    render(<CheckResult compact={compact} result={failed} />);
    expect(screen.getByRole("alert")).toHaveTextContent(compact ? "exit code 127: df: command not found" : "exit code 127");
    expect(screen.queryByText("df: command not found", { selector: ".fd-data" })).not.toBeInTheDocument();
  });

  it.each([false, true])("does not say the exit code twice when the error opens with it (compact: %s)", (compact) => {
    const failed = result({ status: "error", summary: "df: command not found", error: "exit code 127: df: command not found", exit_code: 127, duration_s: 0.1, output_bytes: 22, perf: [] });
    render(<CheckResult compact={compact} result={failed} />);
    expect(screen.getByRole("alert")).toHaveTextContent("exit code 127: df: command not found");
    expect(document.body).toHaveTextContent("0.1 s · 22 B");
    expect(screen.getAllByText(/exit code 127/)).toHaveLength(1);
  });

  it("keeps the exit code in the facts when the error says something else", () => {
    render(<CheckResult result={result({ status: "error", error: "timed out after 20s", exit_code: 1, duration_s: 0.2, output_bytes: 19 })} />);
    expect(document.body).toHaveTextContent("exit code 1 · 0.2 s · 19 B");
  });

  it("keeps the first line in the head when the error says something else", () => {
    render(<CheckResult result={result({ status: "error", summary: "DISK OK - 40% used", error: "timed out after 20s" })} />);
    expect(screen.getByText("DISK OK - 40% used", { selector: ".fd-data" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("timed out after 20s");
  });

  it("the copy button puts the output on the clipboard and says it did", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<CheckResult result={result()} />);
    await user.click(screen.getByRole("button", { name: "copy output" }));
    expect(writeText).toHaveBeenCalledWith("WARNING - disk 91 %");
    expect(await screen.findByRole("button", { name: "copied" })).toBeInTheDocument();
    writeText.mockRestore();
  });

  it("a blocked clipboard leaves the button as it was", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("blocked"));
    render(<CheckResult result={result()} />);
    await user.click(screen.getByRole("button", { name: "copy output" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "copy output" })).toBeInTheDocument();
    writeText.mockRestore();
  });

  it("the compact form has the status, the facts, the finding titles and the numbers in a line, and no raw output", () => {
    render(<CheckResult compact result={result({ error: "oops", findings: [{ severity: "crit", title: "Disk is full", detail: "d", evidence: [] }] })} />);
    expect(screen.getByText("warning")).toBeInTheDocument();
    expect(screen.getByText("Disk is full")).toBeInTheDocument();
    expect(screen.getByText("used 91%")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("oops");
    expect(screen.queryByText("WARNING - disk 91 %")).not.toBeInTheDocument();
  });

  it("resultFacts leaves out what is not known", () => {
    expect(resultFacts({})).toBe("");
    expect(resultFacts({ exit_code: 0 })).toBe("exit code 0");
  });
});

describe("ScriptDiff", () => {
  it("shows a new script as it is when there is nothing before", async () => {
    render(<ScriptDiff before="" after={"#!/bin/bash\necho new"} />);
    // a caption, not data: text at the body size in the text colour, not Meta
    expect(screen.getByText("New script", { selector: "span" })).not.toHaveClass("fd-meta");
    expect(await screen.findByRole("textbox", { name: "New script" })).toHaveTextContent("echo new");
  });

  it("says when the two are the same", () => {
    render(<ScriptDiff before="echo a" after="echo a" />);
    expect(screen.getByText("The script is unchanged.")).toBeInTheDocument();
  });

  it("shows old against new", async () => {
    const { container } = render(<ScriptDiff before="echo old" after="echo new" />);
    await waitFor(() => expect(container.querySelectorAll(".cm-editor")).toHaveLength(2));
  });
});

describe("jobs.ts helpers", () => {
  it("exampleSummary is the first comment line under the shebang that is not a param", () => {
    expect(exampleSummary("#!/bin/bash\n# param A=1 what\n# Disk space.\necho")).toBe("Disk space.");
    expect(exampleSummary("#!/bin/bash\necho")).toBe("");
    expect(exampleSummary("#!/bin/bash\n#\n# param A=1 x\necho")).toBe("");
  });

  it("params: only filled fields are sent, and a field shows what differs from the default", () => {
    expect(paramValues({ A: "1", B: " ", C: "" })).toEqual({ A: "1" });
    expect(paramFields([
      { name: "A", default: "1", description: "", value: "1" },
      { name: "B", default: "1", description: "", value: "2" },
    ])).toEqual({ A: "", B: "2" });
  });

  it("the gallery link names an example", () => {
    expect(galleryHref()).toBe("#/jobs?view=gallery");
    expect(galleryHref("disk")).toBe("#/jobs?view=gallery&example=disk");
  });
});

describe("kit icons", () => {
  it("has the icons the script-check pages use", () => {
    for (const name of ["proposals", "scripts", "gallery", "ai", "chart", "diff", "update", "fix", "secret", "test"]) expect(GLYPHS, name).toHaveProperty(name);
  });
});
