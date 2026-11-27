// The filter button of a page head that folds its tools says how many of them are set, so a list opened by a link on a
// phone does not look unfiltered.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageHeader } from "../../../src/kit";

describe("PageHeader's filter button", () => {
  it("shows the number of filters that are set", () => {
    render(<PageHeader title="Logs" tools={<p>tools</p>} fold="filters" active={2} />);
    const button = screen.getByRole("button", { name: "filters (2)" });
    expect(button).toHaveTextContent("2");
  });

  it("shows no number when none is set", () => {
    render(<PageHeader title="Logs" tools={<p>tools</p>} fold="filters" active={0} />);
    expect(screen.getByRole("button", { name: "filters" })).toHaveTextContent("");
  });
});
