// The layout of the Approvals, Proposals and Dashboard pages and of the hardware charts (src/kit/README.md, "Layout system"):
// which template parts wrap what, the roles of the table columns, the type of help text.
import { render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { AutomationProvider } from "../../../src/automation";
import { DashboardPage } from "../../../src/pages/Dashboard";
import { ApprovalsPage } from "../../../src/pages/Approvals";
import { HardwareCharts } from "../../../src/pages/HardwareCharts";
import { ProposalsPage } from "../../../src/pages/Proposals";
import { dashboardJobs, dashboardStatus, nowSeconds } from "../../mocks/fixtures/dashboard";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
afterEach(() => {
  history.replaceState(null, "", "#/");
});

describe("Approvals: the Records template", () => {
  it("the approvals (what waits for the owner) come first and the audit log (a Pane with the table) takes the room, in that order at every width; side by side only from XXL, where the log keeps its one-line width beside them", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    await screen.findByRole("heading", { name: "Audit log" });
    const cols = container.querySelector(".fd-cols")!;
    expect(cols.className).toBe("fd-cols fd-cols-xxl");
    const [assist, log] = [...cols.children];
    expect(assist).toHaveClass("fd-pane", "fd-col-assist");
    expect(assist.querySelector("#audit-log")).toBeNull();
    expect(assist.querySelector("h2")).toHaveTextContent("Approvals");
    expect(log).toHaveClass("fd-pane");
    expect(log).not.toHaveClass("fd-col-assist");
    expect(log).toHaveAttribute("id", "audit-log");
    expect(log.querySelector(".fd-assist-slot")).toBeNull();
    expect(log.querySelector("table")).not.toBeNull();
    expect(await screen.findByRole("article", { name: "Delete three items" })).toBeInTheDocument();
    expect(assist).toContainElement(screen.getByRole("article", { name: "Delete three items" }));
  });

  it("a batch's decisions share each line of their row (approve, reject, then the wider grant); its audit link is in its meta line", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    const card = await screen.findByRole("article", { name: "Delete three items" });
    const decisions = card.querySelector(".fd-actions-fill")!;
    expect(decisions).not.toBeNull();
    const names = [...decisions.querySelectorAll("button")].map((b) => b.textContent);
    expect(names[0]).toMatch(/^approve all/);
    expect(names[1]).toMatch(/^reject all/);
    expect(names).not.toContain("show in the audit log");
    const audit = [...card.querySelectorAll("button")].find((b) => b.textContent === "show in the audit log")!;
    expect(audit.closest(".fd-meta")).not.toBeNull();
    expect(container.querySelectorAll(".fd-actions-fill .fd-btn-link")).toHaveLength(0);
  });

  it("gives the columns of the audit table their roles", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    await screen.findByRole("heading", { name: "Audit log" });
    const heads = [...container.querySelectorAll("#audit-log th")];
    // a log's order: time, source, the approval and who decided it, status, the action and its target, then the detail, the text
    // that takes the rest of the row
    expect(heads.map((th) => th.textContent)).toEqual(["time", "source", "approval · decided by", "status", "action · target", "detail"]);
    expect(heads[0]).toHaveClass("fd-th-time");
    expect(heads[1]).toHaveClass("fd-th-source");
    expect(heads[3]).toHaveClass("fd-th-status");
  });
});

describe("Proposals: the Records template", () => {
  it("the list stands in a Cols from xl, as wide as main, and its filter is in the page head", async () => {
    history.replaceState(null, "", "#/proposals");
    const { container } = render(<ProposalsPage />);
    await screen.findByRole("button", { name: /better script/ });
    const cols = container.querySelector(".fd-cols")!;
    expect(cols.className).toBe("fd-cols fd-cols-xl");
    expect(cols.querySelector("select")).toBeNull();
    expect(container.querySelector(".fd-panes")).toBeNull();
  });
});

describe("Dashboard: the Overview template", () => {
  it("puts the summary cards in an Overview and sizes none of them itself", async () => {
    const now = nowSeconds();
    server.use(
      http.get("/api/status", () => HttpResponse.json(dashboardStatus(now))),
      http.get("/api/jobs", () => HttpResponse.json(dashboardJobs(now))),
    );
    const { container } = render(
      <AutomationProvider>
        <DashboardPage />
      </AutomationProvider>,
    );
    const heading = await screen.findByRole("heading", { level: 2, name: "Disk is filling up on host-a" });
    const overview = container.querySelector(".fd-overview")!;
    expect(overview).toContainElement(heading);
    expect(overview.querySelector("[style]")).toBeNull();
    expect(container.querySelector(".fd-split")).toBeNull();
  });
});

describe("HardwareCharts", () => {
  it("lays its charts in an Overview, each in a box of its own", () => {
    const { container } = render(
      <HardwareCharts
        series={{ level: null, vram_total: 100, ram_total: 100, points: [{ t: 1, gpu_util: 5, vram_used: 5, cpu: 5, ram_used: 5, power_w: 90 }] } as never}
      />,
    );
    const overview = container.querySelector(".fd-overview")!;
    // the charts share their row whatever their count, so one chart is never a strip beside empty room
    expect(overview).toHaveClass("fd-overview-fill");
    expect(overview.children).toHaveLength(2);
    for (const box of overview.children) expect(box.querySelectorAll("figure.fd-chart")).toHaveLength(1);
  });
});

describe("Approvals: dots and filters", () => {
  it("the audit log's filters stand in the page head (folded behind a button on narrow screens), not in the audit log", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    await screen.findByRole("heading", { name: "Audit log" });
    const log = container.querySelector("#audit-log")!;
    expect(log.querySelector("select")).toBeNull();
    const head = container.querySelector("header.fd-head")!;
    expect(head.querySelector("select[aria-label='Status']")).not.toBeNull();
    expect(head.querySelector("select[aria-label='Action']")).not.toBeNull();
    expect(screen.getByRole("button", { name: /filters/ })).toBeInTheDocument();
  });

  it("an approval's meta line is Parts: each part whole, the time with its unit", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    await screen.findByRole("article", { name: "Delete three items" });
    const parts = [...container.querySelectorAll("article .fd-meta .fd-parts > .fd-whole")].map((p) => (p.textContent ?? "").replace(/^ · /, ""));
    expect(parts.some((t) => /^requested /.test(t))).toBe(true);
  });
});
