// The links to proposals: the address helpers and the reference the cards and the chat show.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProposalRef, proposalHref, proposalsHref } from "../../../src/components/EntityRefs";

describe("proposal links", () => {
  it("a proposal has its own address", () => {
    expect(proposalHref(7)).toBe("#/proposals/7");
  });

  it("the list's address carries only the filters that are set", () => {
    expect(proposalsHref({})).toBe("#/proposals");
    expect(proposalsHref({ status: "all" })).toBe("#/proposals?status=all");
    expect(proposalsHref({ status: "all", check: "test:disk" })).toContain("check=test%3Adisk");
  });

  it("the reference is a link named after the proposal", () => {
    render(<ProposalRef id={12} />);
    expect(screen.getByRole("link", { name: /proposal #12/ })).toHaveAttribute("href", "#/proposals/12");
  });

  it("the reference is the kit's EntityLink of a proposal: its icon stands in the link's line like every other linked thing's", () => {
    render(<ProposalRef id={12} />);
    const link = screen.getByRole("link", { name: "proposal #12" });
    expect(link).toHaveClass("fd-entity-link");
    expect(link.querySelector(":scope > svg.fd-icon")).toHaveAttribute("aria-hidden", "true");
    expect(link.querySelector(".fd-entity-text")).toHaveTextContent("proposal #12");
  });
});
