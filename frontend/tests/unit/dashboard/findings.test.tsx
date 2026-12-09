import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { takeExplain } from "../../../src/components/Explain";
import { Findings } from "../../../src/components/Findings";
import type { Finding } from "../../../src/jobs";

const finding = (over: Partial<Finding> & Pick<Finding, "title" | "severity">): Finding => ({ detail: "", evidence: [], ...over });

afterEach(() => {
  location.hash = "";
});

describe("Findings", () => {
  it("shows the worst first and keeps the stored order among equals", () => {
    render(
      <Findings
        findings={[
          finding({ severity: "info", title: "Info A" }),
          finding({ severity: "warn", title: "Warn A" }),
          finding({ severity: "crit", title: "Crit A" }),
          finding({ severity: "warn", title: "Warn B" }),
          finding({ severity: "crit", title: "Crit B" }),
        ]}
      />,
    );
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Crit A", "Crit B", "Warn A", "Warn B", "Info A"]);
  });

  it("names the severity of each finding in words", () => {
    render(
      <Findings
        findings={[finding({ severity: "info", title: "Info A" }), finding({ severity: "warn", title: "Warn A" }), finding({ severity: "crit", title: "Crit A" })]}
      />,
    );
    const word = (title: string) => screen.getByRole("heading", { name: title }).closest("tr")!.querySelector(".fd-status")!.textContent;
    expect(word("Crit A")).toBe("critical");
    expect(word("Warn A")).toBe("warning");
    expect(word("Info A")).toBe("info");
  });

  it("shows the detail and the evidence lines in one block", () => {
    render(<Findings findings={[finding({ severity: "crit", title: "Disk full", detail: "No space left.", evidence: ["line one", "line two"] })]} />);
    const row = screen.getByRole("heading", { name: "Disk full" }).closest("tr")!;
    expect(within(row).getByText("No space left.")).toBeInTheDocument();
    expect(row.querySelector("pre")).toHaveTextContent("line one line two");
    expect(row.querySelector("pre")!.textContent).toBe("line one\nline two");
  });

  it("shows no evidence block and no detail when there are none", () => {
    render(<Findings findings={[finding({ severity: "info", title: "Plain" })]} />);
    const row = screen.getByRole("heading", { name: "Plain" }).closest("tr")!;
    expect(row.querySelector("pre")).toBeNull();
    expect(row.querySelector(".fd-dim")).toBeNull();
  });

  it("adds the unconfirmed note only when the finding says it was not verified", () => {
    render(
      <Findings
        findings={[
          finding({ severity: "warn", title: "Unverified", detail: "Maybe.", verified: false }),
          finding({ severity: "warn", title: "Verified", detail: "Sure.", verified: true }),
          finding({ severity: "warn", title: "Unknown", detail: "Unsaid.", verified: null }),
          finding({ severity: "warn", title: "Only note", verified: false }),
        ]}
      />,
    );
    expect(screen.getByText("Maybe. Not confirmed by command output.")).toBeInTheDocument();
    expect(screen.getByText("Sure.")).toBeInTheDocument();
    expect(screen.getByText("Unsaid.")).toBeInTheDocument();
    expect(screen.getByText("Not confirmed by command output.")).toBeInTheDocument();
    expect(screen.getAllByText(/Not confirmed/)).toHaveLength(2);
  });

  it("shows the source beside the severity of every finding", () => {
    render(<Findings findings={[finding({ severity: "warn", title: "One" })]} source={<a href="#/jobs/x">Example job</a>} />);
    expect(screen.getByRole("link", { name: "Example job" })).toHaveAttribute("href", "#/jobs/x");
  });

  it("has no Explain button without a run id", () => {
    render(<Findings findings={[finding({ severity: "warn", title: "One" })]} />);
    expect(screen.queryByRole("button", { name: "explain" })).not.toBeInTheDocument();
  });

  it("gives each finding an Explain button that names it by its stored index, not its place on the screen", async () => {
    const user = userEvent.setup();
    render(<Findings runId={5} findings={[finding({ severity: "info", title: "Stored first" }), finding({ severity: "crit", title: "Stored second" })]} />);
    // on screen the critical one comes first, the Explain button still means index 1
    const first = screen.getAllByRole("heading", { level: 3 })[0].closest("tr")!;
    expect(first).toHaveTextContent("Stored second");
    await user.click(within(first).getByRole("button", { name: "explain" }));
    expect(location.hash).toBe("#/chat/new");
    expect(takeExplain()).toEqual({ runId: 5, finding: 1 });
    expect(takeExplain()).toBeNull();
  });

  it("is one table: severity, the Explain buttons, then the finding (the text column that takes the rest)", () => {
    render(<Findings runId={3} findings={[finding({ severity: "warn", title: "One" }), finding({ severity: "crit", title: "Two" })]} />);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["severity", "", "finding"]);
    const cells = screen.getByRole("heading", { name: "Two" }).closest("tr")!.querySelectorAll("td");
    // explain stands before the finding it explains, never past its text at the row's far end
    expect(within(cells[1]).getByRole("button", { name: "explain" })).toBeInTheDocument();
    expect(cells[2]).toHaveClass("fd-fill");
  });

  it("without a run id there is no column for buttons", () => {
    render(<Findings findings={[finding({ severity: "warn", title: "One" })]} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["severity", "finding"]);
  });

  it("the findings of several runs share one table, worst first across them, each with its run and its own Explain", async () => {
    const user = userEvent.setup();
    render(
      <Findings
        runs={[
          { findings: [finding({ severity: "info", title: "A info" }), finding({ severity: "warn", title: "A warn" })], runId: 7, source: <a href="#/a">Job A</a> },
          { findings: [finding({ severity: "crit", title: "B crit" })], runId: 9, source: <a href="#/b">Job B</a> },
        ]}
      />,
    );
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["severity", "from", "", "finding"]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["B crit", "A warn", "A info"]);
    const warn = screen.getByRole("heading", { name: "A warn" }).closest("tr")!;
    expect(within(warn).getByRole("link", { name: "Job A" })).toBeInTheDocument();
    await user.click(within(warn).getByRole("button", { name: "explain" }));
    expect(takeExplain()).toEqual({ runId: 7, finding: 1 });
  });

  it("only: just the findings of one severity, the Explain button still naming the stored index", async () => {
    const user = userEvent.setup();
    render(<Findings runId={4} only="warn" findings={[finding({ severity: "crit", title: "Crit" }), finding({ severity: "warn", title: "Warn" })]} />);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Warn"]);
    await user.click(screen.getByRole("button", { name: "explain" }));
    expect(takeExplain()).toEqual({ runId: 4, finding: 1 });
  });

  it("shows nothing when no finding has the severity asked for", () => {
    const { container } = render(<Findings only="crit" findings={[finding({ severity: "info", title: "Info" })]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing for an empty list", () => {
    const { container } = render(<Findings findings={[]} runId={1} />);
    expect(container).toBeEmptyDOMElement();
  });
});
