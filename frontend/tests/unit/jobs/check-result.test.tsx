// The shared pieces of the check pages: CheckResult (full and compact), ScriptDiff, the helpers in jobs.ts, the kit's icons.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { CheckResult, resultFacts, type CheckOutcome } from "../../../src/components/CheckResult";
import { ScriptDiff } from "../../../src/components/ScriptDiff";
import { ApiError } from "../../../src/api";
import { exampleSummary, galleryHref, lastReading, paramFields, paramValues, postCancelable } from "../../../src/jobs";
import { GLYPHS } from "../../../src/kit/icons";
import { server } from "../../mocks/server";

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

describe("CheckResult", () => {
  it("shows the status word, the summary, the facts, the numbers and the whole output", () => {
    render(<CheckResult result={result({ findings: [{ severity: "warn", title: "Disk is filling", detail: "d", evidence: [] }] })} />);
    expect(screen.getAllByText("warning").length).toBeGreaterThan(0);
    expect(screen.getByText("Disk 91 %")).toBeInTheDocument();
    expect(screen.getByText("exit code 1 · 0.2 s · 19 B")).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /used 91% 80% 95% 0% 100%/ })).toBeInTheDocument();
    expect(screen.getByText("WARNING - disk 91 %")).toBeInTheDocument();
    expect(screen.getByText("Disk is filling")).toBeInTheDocument();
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
    expect(screen.getByRole("alert")).toHaveTextContent("exit code 127: df: command not found");
    expect(screen.queryByText("df: command not found", { selector: ".fd-data" })).not.toBeInTheDocument();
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
    expect(screen.getByText("New script", { selector: ".fd-meta" })).toBeInTheDocument();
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

  it("lastReading is the last point of a series", () => {
    expect(lastReading({ label: "a", uom: "", points: [[1, 2], [3, 4]], min: null, max: null } as never)).toBe(4);
    expect(lastReading({ label: "a", uom: "", points: [], min: null, max: null } as never)).toBeNull();
  });

  it("the gallery link names an example", () => {
    expect(galleryHref()).toBe("#/jobs?view=gallery");
    expect(galleryHref("disk")).toBe("#/jobs?view=gallery&example=disk");
  });

  it("postCancelable posts JSON with a signal and reads the answer; an error answer is an ApiError", async () => {
    let body: unknown;
    server.use(
      http.post("/api/t/ok", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ a: 1 });
      }),
      http.post("/api/t/bad", () => HttpResponse.json({ detail: "No." }, { status: 422 })),
    );
    expect(await postCancelable("/api/t/ok", { x: 1 }, new AbortController().signal)).toEqual({ a: 1 });
    expect(body).toEqual({ x: 1 });
    await expect(postCancelable("/api/t/bad", undefined, new AbortController().signal)).rejects.toBeInstanceOf(ApiError);
  });
});

describe("kit icons", () => {
  it("has the icons the script-check pages use", () => {
    for (const name of ["proposals", "scripts", "gallery", "ai", "chart", "diff", "update", "fix", "secret", "test"]) expect(GLYPHS, name).toHaveProperty(name);
  });
});
