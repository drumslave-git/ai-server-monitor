// The banner on a check's page: its waiting proposals as compact cards, nothing without any, and the decisions.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { CheckProposals } from "../../../src/components/Proposals";
import { makeProposal } from "../../mocks/fixtures/proposals";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
afterEach(() => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60))));

describe("the banner of a check", () => {
  it("shows the waiting proposals of this check only, with a link to the page, and no source lines", async () => {
    render(<CheckProposals slug="test:disk" />);
    expect(await screen.findByRole("heading", { name: "1 proposal waits for you" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /better script: Disk space/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /other schedule/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "open on the proposals page" })).toHaveAttribute("href", "#/proposals?check=test%3Adisk");
    expect(screen.queryByText("from")).not.toBeInTheDocument();
    // the model's test in its short form: the status line, no raw output
    expect(screen.getByText("test run by the model")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "copy output" })).not.toBeInTheDocument();
  });

  it("counts several in the plural", async () => {
    server.use(http.get("/api/proposals", () => HttpResponse.json({ proposals: [makeProposal(), makeProposal({ id: 9, kind: "disable", payload: {}, test: null })] })));
    render(<CheckProposals slug="test:disk" />);
    expect(await screen.findByRole("heading", { name: "2 proposals wait for you" })).toBeInTheDocument();
  });

  it("draws nothing when the check has none", async () => {
    let asked = false;
    server.use(http.get("/api/proposals", () => { asked = true; return HttpResponse.json({ proposals: [] }); }));
    const { container } = render(<CheckProposals slug="test:disk" />);
    await waitFor(() => expect(asked).toBe(true));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
    expect(container).toBeEmptyDOMElement();
  });

  it("approves from the banner, and refreshes on a stream event", async () => {
    const user = userEvent.setup();
    const posted: number[] = [];
    let waiting = [makeProposal()];
    server.use(
      http.get("/api/proposals", () => HttpResponse.json({ proposals: waiting })),
      http.post("/api/proposals/:id/approve", ({ params }) => {
        posted.push(Number(params.id));
        waiting = [];
        return HttpResponse.json(makeProposal({ status: "approved" }));
      }),
    );
    render(<CheckProposals slug="test:disk" />);
    await user.click(within((await screen.findByRole("button", { name: /better script/ })).closest("section")!).getByRole("button", { name: "approve" }));
    await waitFor(() => expect(posted).toEqual([1]));
    await waitFor(() => expect(screen.queryByRole("heading", { name: /wait/ })).not.toBeInTheDocument());
    waiting = [makeProposal({ id: 12 })];
    act(() => FakeEventSource.current().emit("proposal.created", { id: 12 }));
    expect(await screen.findByRole("heading", { name: "1 proposal waits for you" })).toBeInTheDocument();
  });
});
