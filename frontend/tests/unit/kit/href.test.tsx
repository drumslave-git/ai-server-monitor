// The numbers and words of the kit that open a filtered list: a real link with the kit's link look, the same
// markup as the unlinked part otherwise (so the layout does not move), and plain text when there is no address.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Count, Counter, Link, Rich, Status, Tag } from "../../../src/kit";

describe("Counter with an href", () => {
  it("is one link around the number and the label, with the link class", () => {
    render(<Counter value={3} label="critical" tone="crit" href="#/jobs?status=crit" />);
    const link = screen.getByRole("link", { name: "3 critical" });
    expect(link).toHaveAttribute("href", "#/jobs?status=crit");
    expect(link).toHaveClass("fd-counter", "fd-link");
  });

  it("is no link without an href, and keeps the same classes otherwise", () => {
    const { container } = render(<Counter value={3} label="critical" tone="crit" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelector(".fd-counter")).not.toHaveClass("fd-link");
  });
});

describe("Status with an href", () => {
  it("makes the word a link and keeps the lamp", () => {
    const { container } = render(<Status tone="crit" href="#/logs/llm?status=error">failed</Status>);
    expect(screen.getByRole("link", { name: "failed" })).toHaveAttribute("href", "#/logs/llm?status=error");
    expect(container.querySelector(".fd-lamp")).not.toBeNull();
  });

  it("stays text without an href", () => {
    render(<Status tone="ok">fine</Status>);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("Tag and Count with an href", () => {
  it("are links when given an address", () => {
    render(
      <>
        <Tag href="#/mcp?kind=write">write</Tag>
        <Count href="#/jobs?kind=summary">4</Count>
      </>,
    );
    expect(screen.getByRole("link", { name: "write" })).toHaveAttribute("href", "#/mcp?kind=write");
    expect(screen.getByRole("link", { name: "4" })).toHaveAttribute("href", "#/jobs?kind=summary");
  });

  it("are text without one", () => {
    render(
      <>
        <Tag>read</Tag>
        <Count>2</Count>
      </>,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("Link and Rich", () => {
  it("Link is an anchor with the link class", () => {
    render(<Link href="#/jobs/daily">Example daily</Link>);
    expect(screen.getByRole("link", { name: "Example daily" })).toHaveClass("fd-link");
  });

  it("Rich puts ready markup in a span", () => {
    const { container } = render(<Rich html="a <strong>b</strong>" />);
    expect(container.querySelector("span strong")).toHaveTextContent("b");
  });
});
