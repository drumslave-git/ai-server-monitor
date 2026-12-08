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
  it("the audit log (its own Panel, the table) leads a Cols records and the approvals are its assist pane", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    await screen.findByRole("heading", { name: "Audit log" });
    const cols = container.querySelector(".fd-cols")!;
    expect(cols).toHaveClass("fd-cols-l", "fd-cols-records");
    const [lead, assist] = [...cols.children];
    expect(lead.querySelector(":scope > .fd-assist-slot")).not.toBeNull();
    expect(lead.querySelector("section.fd-panel#audit-log table")).not.toBeNull();
    expect(assist).toHaveClass("fd-pane", "fd-col-assist");
    expect(assist.querySelector("#audit-log")).toBeNull();
    expect(await screen.findByRole("article", { name: "Delete three items" })).toBeInTheDocument();
    expect(assist).toContainElement(screen.getByRole("article", { name: "Delete three items" }));
  });

  it("gives the columns of the audit table their roles", async () => {
    const { container } = render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    await screen.findByRole("heading", { name: "Audit log" });
    const heads = [...container.querySelectorAll("#audit-log th")];
    expect(heads.map((th) => th.textContent)).toEqual(["time", "action", "status", "source"]);
    expect(heads[0]).toHaveClass("fd-th-time");
    expect(heads[2]).toHaveClass("fd-th-status");
    expect(heads[3]).toHaveClass("fd-th-source");
  });
});

describe("Proposals: the Records template", () => {
  it("the list stands in a Cols from xl, as wide as a wide records table, and its filter is in the page head", async () => {
    history.replaceState(null, "", "#/proposals");
    const { container } = render(<ProposalsPage />);
    await screen.findByRole("button", { name: /better script/ });
    const cols = container.querySelector(".fd-cols")!;
    expect(cols).toHaveClass("fd-cols-xl", "fd-cols-records", "fd-cols-records-wide");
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
    expect(overview.children).toHaveLength(2);
    for (const box of overview.children) expect(box.querySelectorAll("figure.fd-chart")).toHaveLength(1);
  });
});
