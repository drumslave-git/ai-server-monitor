// The rules panel on a check's page: the check's rules with what they test and do and their last firing, the way to
// add one for this check, and the panel read again when one of its rules fires.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { CheckRules } from "../../../src/components/CheckRules";
import { jobsList } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { renderJobs } from "../jobs/support";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
afterEach(() => {
  history.replaceState(null, "", "#/");
});

const panel = () => screen.getByRole("heading", { level: 2, name: "Rules" }).closest("section")!;

describe("the rules of a check", () => {
  it("lists the check's rules, links to all of them, and adds one for this check", async () => {
    render(<CheckRules slug="test:disk" />);
    expect(await screen.findByRole("link", { name: "2 rules" })).toHaveAttribute("href", "#/rules?check=test%3Adisk");
    expect(screen.getByRole("link", { name: "add rule" })).toHaveAttribute("href", "#/rules/new?check=test%3Adisk");
    const battery = screen.getByRole("link", { name: "Battery low and discharging" }).closest("tr")!;
    expect(screen.getByRole("link", { name: "Battery low and discharging" })).toHaveAttribute("href", "#/rules/1");
    // one condition a line, as the actions
    expect(within(battery).getByText("battery < 50")).toBeInTheDocument();
    expect(within(battery).getByText("and status text contains “discharging”")).toBeInTheDocument();
    expect(within(battery).getByRole("link", { name: /done/ })).toHaveAttribute("href", "#/rules?check=test%3Adisk&rule=1");
    const pause = screen.getByRole("link", { name: "Pause the LLM on battery" }).closest("tr")!;
    expect(within(pause).getByText("pause the LLM")).toBeInTheDocument();
    expect(within(pause).getByText("Telegram message: LLM paused: {summary}")).toBeInTheDocument();
    expect(within(pause).getByRole("link", { name: /running/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Stop a restarting container" })).not.toBeInTheDocument();
    // as on the Rules page: the rule and its last firing, then the two texts, which take the room that is left
    expect(within(panel()).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["rule", "last firing", "when", "then"]);
  });

  it("says a rule that is off is off, and one that is on but never fired, never", async () => {
    server.use(
      http.get("/api/rules", () =>
        HttpResponse.json({
          rules: [
            { id: 5, name: "Quiet", enabled: false, check_slug: "test:solo", conditions: [], actions: [{ kind: "resume_llm" }], created: 1, updated: 1, last_firing: null },
            { id: 6, name: "Every run", enabled: true, check_slug: "test:solo", conditions: [], actions: [{ kind: "resume_llm" }], created: 1, updated: 1, last_firing: null },
          ],
        }),
      ),
    );
    render(<CheckRules slug="test:solo" />);
    const quiet = (await screen.findByRole("link", { name: "Quiet" })).closest("tr")!;
    expect(within(quiet).getByText("off")).toBeInTheDocument();
    expect(within(quiet).getByText("every run")).toBeInTheDocument();
    expect(within(screen.getByRole("link", { name: "Every run" }).closest("tr")!).getByText("never")).toBeInTheDocument();
  });

  it("says when the check has no rule, and when the rules cannot be read", async () => {
    const view = render(<CheckRules slug="test:fresh" />);
    expect(await screen.findByText(/No rules\. A rule acts on this check's runs at once/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "0 rules" })).toBeInTheDocument();
    view.unmount();
    server.use(http.get("/api/rules", () => HttpResponse.json({ detail: "the rules are gone" }, { status: 500 })));
    render(<CheckRules slug="test:disk" />);
    expect(await screen.findByText("the rules are gone")).toBeInTheDocument();
  });

  it("reads its rules again when one of them fires, not when another check's rule does", async () => {
    let reads = 0;
    server.use(
      http.get("/api/rules", () => {
        reads += 1;
        return HttpResponse.json({ rules: [] });
      }),
    );
    render(<CheckRules slug="test:disk" />);
    await screen.findByText(/No rules\./);
    expect(reads).toBe(1);
    act(() => FakeEventSource.current().emit("rule.fired", { firing_id: 20, rule_id: 2, check_slug: "test:services", status: "running" }));
    act(() => FakeEventSource.current().emit("rule.fired", { firing_id: 21, rule_id: 1, check_slug: "test:disk", status: "running" }));
    await waitFor(() => expect(reads).toBe(2));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
    expect(reads).toBe(2);
  });

  it("stands on the check's page, between its numbers and its runs", async () => {
    server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList())));
    renderJobs("test:disk");
    await screen.findByRole("heading", { level: 1, name: "Disk usage" });
    expect(await within(panel()).findByRole("link", { name: "add rule" })).toHaveAttribute("href", "#/rules/new?check=test%3Adisk");
    expect(within(panel()).getByRole("link", { name: "Battery low and discharging" })).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("Rules")).toBeGreaterThan(-1);
    expect(headings.indexOf("Rules")).toBeLessThan(headings.indexOf("Runs"));
  });
});
