// The Proposals page: the list with its status filter, one card per kind, the two decisions, a proposal whose check is gone,
// one proposal by address, and the refresh on a stream event.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { ProposalsPage } from "../../../src/pages/Proposals";
import { makeProposal, proposalsList } from "../../mocks/fixtures/proposals";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
afterEach(async () => {
  await settle();
  history.replaceState(null, "", "#/");
});

function open(hash = "#/proposals", params: string[] = []) {
  history.replaceState(null, "", hash);
  return render(<ProposalsPage params={params} />);
}

/** The heads of the cards on the page. */
const heads = () => Array.from(document.querySelectorAll<HTMLElement>("h3.fd-card-title"));
const titles = () => heads().map((h) => h.textContent!.trim());

/** The card (section) whose head says `title`. */
const card = (title: RegExp | string) => screen.getByRole("button", { name: title }).closest("section")!;

describe("the list", () => {
  it("shows the proposals that wait, newest first, each as a card with its two decisions", async () => {
    open();
    expect(await screen.findByRole("button", { name: /better script: Disk space/ })).toBeInTheDocument();
    const heads = titles();
    expect(heads).toEqual(["better script: Disk space", "new check: Backup age", "other schedule: Docker status", "switch off: Clock drift"]);
    for (const title of [/better script/, /switch off/]) {
      const section = card(title);
      expect(within(section).getByRole("button", { name: "approve" })).toBeInTheDocument();
      expect(within(section).getByRole("button", { name: "reject" })).toBeInTheDocument();
    }
  });

  it("filters by status through the address and shows the decided ones without decisions", async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole("button", { name: /better script/ });
    await user.selectOptions(screen.getByLabelText("Status"), "failed");
    expect(location.hash).toBe("#/proposals?status=failed");
    const failed = await screen.findByText(/shebang line is missing/);
    expect(within(failed.closest("section")!).queryByRole("button", { name: "approve" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /switch off/ })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Status"), "pending");
    expect(location.hash).toBe("#/proposals");
  });

  it("lists every status with the waiting ones first", async () => {
    open("#/proposals?status=all");
    await screen.findByRole("button", { name: /switch off/ });
    const statuses = heads().map((h) => h.closest("section")!.textContent!);
    expect(statuses).toHaveLength(7);
    expect(statuses.slice(0, 4).every((t) => t.includes("pending"))).toBe(true);
    expect(statuses.slice(4).every((t) => !t.includes("pending"))).toBe(true);
  });

  it("keeps one check's proposals and shows the filter as a chip that clears it", async () => {
    const user = userEvent.setup();
    open("#/proposals?status=all&check=test%3Adocker");
    await screen.findByRole("button", { name: /other schedule/ });
    expect(heads()).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Clear the check filter" }));
    await waitFor(() => expect(heads()).toHaveLength(7));
  });

  it("says nothing waits, and offers every status when a filtered list is empty", async () => {
    server.use(http.get("/api/proposals", () => HttpResponse.json({ proposals: [] })));
    open();
    expect(await screen.findByText(/Nothing waits for you/)).toBeInTheDocument();
    await act(async () => {
      history.replaceState(null, "", "#/proposals?status=rejected");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    const more = await screen.findByRole("link", { name: "Show every status" });
    expect(more).toHaveAttribute("href", "#/proposals?status=all");
    expect(screen.getByText(/No rejected proposals/)).toBeInTheDocument();
  });

  it("shows an error of the list", async () => {
    server.use(http.get("/api/proposals", () => HttpResponse.json({ detail: "Database is locked" }, { status: 500 })));
    open();
    expect(await screen.findByText("Database is locked")).toBeInTheDocument();
  });
});

describe("a card by kind", () => {
  it("a better script shows the script change, the note change and the model's test", async () => {
    open();
    const section = (await screen.findByRole("button", { name: /better script/ })).closest("section")!;
    expect(within(section).getByText(/The script printed the whole df table/)).toBeInTheDocument();
    expect(within(section).getByText("script, now → proposed")).toBeInTheDocument();
    expect(within(section).getByText("note for the model")).toBeInTheDocument();
    expect(within(section).getByText("The first number is the used percentage.")).toBeInTheDocument();
    expect(within(section).getByText("test run by the model")).toBeInTheDocument();
    // the whole test result, raw output included, so the owner can judge it before approving
    expect(within(section).getByRole("button", { name: "copy output" })).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Disk space" })).toHaveAttribute("href", "#/jobs/test%3Adisk");
  });

  it("a new check shows its name, schedule in words, notify and script, and no link to a check that does not exist yet", async () => {
    open();
    const section = (await screen.findByRole("button", { name: /new check: Backup age/ })).closest("section")!;
    expect(within(section).getByText("every 6 hours")).toBeInTheDocument();
    expect(within(section).getByText("on warning, critical or error")).toBeInTheDocument();
    expect(within(section).getByText("Warn after a day.")).toBeInTheDocument();
    expect(within(section).getByText(/Backup age \(test:backup-age\), not made yet/)).toBeInTheDocument();
    expect(within(section).queryByRole("link", { name: /Backup age/ })).not.toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "chat s-disk" })).toHaveAttribute("href", "#/chat/s-disk");
    // the new script names itself once: no "script" label over its own "New script" caption
    expect(within(section).getByText("New script", { selector: "span" })).not.toHaveClass("fd-meta");
    expect(within(section).queryByText("script", { exact: true })).not.toBeInTheDocument();
  });

  it("links each card of the list to the proposal's own page", async () => {
    open();
    const section = (await screen.findByRole("button", { name: /new check: Backup age/ })).closest("section")!;
    expect(within(section).getByRole("link", { name: /proposal #\d+/ })).toHaveAttribute("href", expect.stringMatching(/^#\/proposals\/\d+$/));
  });

  it("a schedule shows now and proposed, in words", async () => {
    open();
    const section = (await screen.findByRole("button", { name: /other schedule/ })).closest("section")!;
    expect(within(section).getByText("every hour")).toBeInTheDocument();
    expect(within(section).getByText("every 5 minutes")).toBeInTheDocument();
  });

  it("a switch off says the check would be switched off", async () => {
    open();
    const section = (await screen.findByRole("button", { name: /switch off/ })).closest("section")!;
    expect(within(section).getByText(/The check would be switched off/)).toBeInTheDocument();
  });

  it("links the run a summary's proposal came from, with the check of that run", async () => {
    open();
    const section = (await screen.findByRole("button", { name: /better script/ })).closest("section")!;
    const run = await within(section).findByRole("link", { name: "run #41 of daily" });
    expect(run).toHaveAttribute("href", "#/jobs/daily/runs/41");
  });

  it("names the run plainly when its check cannot be read, and a Fix with AI proposal by its source", async () => {
    server.use(
      http.get("/api/proposals", () => HttpResponse.json({ proposals: [makeProposal({ source_id: "999" }), makeProposal({ id: 8, source_kind: "fix", source_id: null })] })),
    );
    open();
    expect(await screen.findAllByText("run #999")).toHaveLength(1);
    expect(screen.getByText("Fix with AI")).toBeInTheDocument();
  });

  it("says who decided and when, and the error of a failed one", async () => {
    open("#/proposals?status=all");
    await screen.findByText(/shebang line is missing/);
    expect(screen.getByText(/approved in Telegram/)).toBeInTheDocument();
    expect(screen.getByText(/rejected in the web UI/)).toBeInTheDocument();
  });
});

describe("deciding", () => {
  it("approve posts the decision and asks the list again", async () => {
    const user = userEvent.setup();
    const posted: string[] = [];
    let lists = 0;
    server.use(
      http.get("/api/proposals", () => {
        lists += 1;
        return HttpResponse.json({ proposals: proposalsList().filter((p) => p.status === "pending" && (lists < 2 || p.id !== 4)) });
      }),
      http.post("/api/proposals/:id/approve", ({ params }) => {
        posted.push(`approve ${String(params.id)}`);
        return HttpResponse.json({ ...proposalsList()[3], status: "approved" });
      }),
    );
    open();
    await screen.findByRole("button", { name: /switch off/ });
    await user.click(within(card(/switch off/)).getByRole("button", { name: "approve" }));
    await waitFor(() => expect(posted).toEqual(["approve 4"]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /switch off/ })).not.toBeInTheDocument());
  });

  it("reject posts the decision", async () => {
    const user = userEvent.setup();
    const posted: string[] = [];
    server.use(
      http.post("/api/proposals/:id/reject", ({ params }) => {
        posted.push(`reject ${String(params.id)}`);
        return HttpResponse.json(makeProposal({ id: 3, status: "rejected" }));
      }),
    );
    open();
    await user.click(within(await screen.findByRole("button", { name: /other schedule/ }).then((b) => b.closest("section")!)).getByRole("button", { name: "reject" }));
    await waitFor(() => expect(posted).toEqual(["reject 3"]));
  });

  it("shows the reason a decision was refused (409) on the card", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/proposals/:id/approve", () => HttpResponse.json({ detail: "Proposal 4 was decided already" }, { status: 409 })));
    open();
    await user.click(within(await screen.findByRole("button", { name: /switch off/ }).then((b) => b.closest("section")!)).getByRole("button", { name: "approve" }));
    expect(await screen.findByText("Proposal 4 was decided already")).toBeInTheDocument();
  });

  it("a pending proposal whose check was deleted says so and offers only reject", async () => {
    server.use(http.get("/api/proposals", () => HttpResponse.json({ proposals: [makeProposal({ check_deleted: true, current: null })] })));
    open();
    const section = (await screen.findByRole("button", { name: /better script/ })).closest("section")!;
    expect(within(section).getByText(/The check was deleted since this was proposed/)).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "approve" })).not.toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "reject" })).toBeInTheDocument();
    expect(within(section).getByText(/Disk space \(test:disk\), deleted/)).toBeInTheDocument();
  });
});

describe("one proposal", () => {
  it("opens it by number, open, under a way back", async () => {
    open("#/proposals/3", ["3"]);
    expect(await screen.findByRole("button", { name: /other schedule/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: /all proposals/ })).toHaveAttribute("href", "#/proposals");
    expect(screen.getByRole("heading", { level: 1, name: "Proposal #3" })).toBeInTheDocument();
    // on its own page the card has no link to that same page
    await screen.findAllByText("proposed");
    expect(screen.queryByRole("link", { name: /proposal #3/ })).not.toBeInTheDocument();
  });

  it("says when there is no such proposal", async () => {
    open("#/proposals/99", ["99"]);
    expect(await screen.findByText("Proposal not found")).toBeInTheDocument();
  });
});

describe("live", () => {
  it("asks the list again when a proposal is made or decided", async () => {
    let lists = 0;
    server.use(
      http.get("/api/proposals", () => {
        lists += 1;
        return HttpResponse.json({ proposals: [] });
      }),
    );
    open();
    await screen.findByText(/Nothing waits for you/);
    const before = lists;
    act(() => FakeEventSource.current().emit("proposal.created", { id: 1 }));
    await waitFor(() => expect(lists).toBeGreaterThan(before));
  });
});

describe("the layout of a card", () => {
  it("ends in two labelled buttons in its body (none in its head), approve first", async () => {
    open();
    await screen.findByRole("button", { name: /better script/ });
    const section = card(/better script/);
    const head = section.querySelector(".fd-card-head")!;
    expect(head.querySelector(".fd-card-aside")).toBeNull();
    const buttons = within(section).getAllByRole("button", { name: /^(approve|reject)$/ });
    expect(buttons.map((b) => b.textContent)).toEqual(["approve", "reject"]);
    for (const b of buttons) {
      expect(head.contains(b)).toBe(false);
      expect(section.querySelector(".fd-card-body")!.contains(b)).toBe(true);
    }
  });

  it("puts the change and the rest side by side where they fit: the change first, then the test run, the facts and the decisions", async () => {
    open();
    await screen.findByRole("button", { name: /better script/ });
    const section = card(/better script/);
    const split = section.querySelector(".fd-card-body .fd-split")!;
    const [change, rest] = Array.from(split.children) as HTMLElement[];
    expect(split.children).toHaveLength(2);
    // the change takes twice the share of the rest and wants 80rem, a script's two versions side by side; the rest 48rem,
    // its facts on one line with a new check's name
    expect(change.style.flex).toBe("2 1 80rem");
    expect(rest.style.flex).toBe("1 1 48rem");
    expect(within(change).getByText("script, now → proposed")).toBeTruthy();
    expect(within(rest).getByText("test run by the model")).toBeTruthy();
    expect(within(rest).getByRole("columnheader", { name: "check" })).toBeTruthy();
    expect(within(rest).getAllByRole("button", { name: /^(approve|reject)$/ })).toHaveLength(2);
    // the reason stands over both
    expect(split.previousElementSibling!.textContent).toBe("The script printed the whole df table, so the summary could not tell how full the disk is.");
  });

  it("states its facts as one table row, the check (the long fact) last, taking the rest of the row", async () => {
    open("#/proposals?status=all");
    await screen.findByRole("button", { name: /switch off/ });
    const section = screen.getAllByRole("button", { name: /better script/ })[0].closest("section")!;
    const facts = within(section).getAllByRole("table").find((t) => within(t).queryByRole("columnheader", { name: "check" }))!;
    expect(within(facts).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["proposal", "from", "proposed", "check"]);
    expect(within(facts).getAllByRole("row")).toHaveLength(2); // the head row and one row of values
    expect(facts.querySelector("tbody td:last-child")!.className).toMatch(/fill/);
    expect(facts.className).toMatch(/stack/);
    // a decided proposal's "decided" fact comes after the short ones, before the check
    // (a decided card is shut, so it is found by its markup)
    const decided = Array.from(document.querySelectorAll("th")).find((th) => th.textContent === "decided")!.closest("table")!;
    expect(Array.from(decided.querySelectorAll("th")).slice(-2).map((th) => th.textContent)).toEqual(["decided", "check"]);
  });
});
