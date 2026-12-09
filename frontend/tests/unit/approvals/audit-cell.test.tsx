// The "action" cell of the audit log names a call as "server · tool": the server is a link (cut with an ellipsis
// and a tooltip when it is wider than its room), the tool text stays whole. The cut itself needs layout and is
// checked in Chromium (tests/e2e/layout.spec.ts); here: what the cell is made of for a very long server name.
import { render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { AutomationProvider } from "../../../src/automation";
import { ItemTarget } from "../../../src/components/EntityRefs";
import { ApprovalsPage } from "../../../src/pages/Approvals";
import { action } from "../../mocks/fixtures/approvals";
import { server } from "../../mocks/server";

const LONG_SERVER = "example-infrastructure-monitoring-and-inventory-gateway-server-number-one";

describe("the action cell of the audit log with a very long server name", () => {
  it("ItemTarget: the server is one link with its whole name, the tool follows as plain text", () => {
    const item = action({ id: 1, args: { server: LONG_SERVER, tool: "list_everything", arguments: {} } });
    const { container } = render(<ItemTarget item={item} />);
    const link = screen.getByRole("link", { name: LONG_SERVER });
    expect(link).toHaveAttribute("href", `#/settings/mcp/${LONG_SERVER}`);
    // the tool text is outside the link, so the cut of the link never takes a letter of it
    expect(link).not.toHaveTextContent("list_everything");
    expect(container).toHaveTextContent(`${LONG_SERVER} · list_everything`);
    const tail = container.querySelector(".fd-entity-tail-text");
    expect(tail).toHaveTextContent("· list_everything");
    expect(tail?.contains(link)).toBe(false);
  });

  it("the audit log table shows that cell in the action column", async () => {
    server.use(
      http.get("/api/actions", () =>
        HttpResponse.json({
          items: [action({ id: 7, status: "executed", args: { server: LONG_SERVER, tool: "list_everything", arguments: {} } })],
          total: 1,
        }),
      ),
    );
    render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    const row = within(table).getAllByRole("row")[1];
    expect(within(row).getByRole("link", { name: LONG_SERVER })).toBeInTheDocument();
    expect(row).toHaveTextContent("· list_everything");
  });

  it("the detail of an action is a line of the action cell, whole: it wraps, never cut", async () => {
    const reason = "This is a very long reason that the audit log shows whole, wrapping over several lines of the table where it must";
    server.use(
      http.get("/api/actions", () =>
        HttpResponse.json({
          items: [action({ id: 8, status: "rejected", result: { detail: reason }, args: { server: "example", tool: "list_things", arguments: {} } })],
          total: 1,
        }),
      ),
    );
    render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    const row = table.querySelectorAll("tbody tr")[0] as HTMLElement;
    const line = within(row).getByText(reason);
    expect(line).not.toHaveClass("fd-text-cut");
    expect(line).toHaveTextContent(reason);
    // it stands in the detail cell (the last one, which takes the rest of the row); the action and its target share the cell before it
    const cell = line.closest("td")!;
    expect(cell).toHaveClass("fd-fill");
    expect(cell).toBe(row.querySelectorAll("td")[5]);
    expect(row.querySelectorAll("td")[4]).toHaveTextContent("list_things");
  });

  it("the time is the date above the time of day; the source has a cell of its own, the approval and who decided it share one", async () => {
    server.use(
      http.get("/api/actions", () =>
        HttpResponse.json({
          items: [action({ id: 9, status: "executed", decided_by: "user", batch_id: 46 })],
          total: 1,
        }),
      ),
    );
    render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    const row = table.querySelectorAll("tbody tr")[0] as HTMLElement;
    // the time: two Meta lines, as on the LLM calls
    const time = row.querySelector("td")!;
    const lines = time.querySelectorAll(".fd-meta");
    expect(lines).toHaveLength(2);
    expect(lines[1].textContent).toMatch(/\d{1,2}:\d{2}:\d{2}/);
    // the source: its link alone in its cell
    const cells = row.querySelectorAll("td");
    expect(cells[1].textContent).toMatch(/^chat \S+$/);
    expect(within(cells[1]).getByRole("link", { name: /^chat / })).toBeInTheDocument();
    // the approval, then who decided it, as parts of one cell
    expect(within(cells[2]).getByRole("link", { name: /approval #46/ })).toBeInTheDocument();
    expect(cells[2].textContent).toMatch(/approval #46 · user$/);
    expect(cells[2].querySelectorAll(".fd-parts > .fd-whole")).toHaveLength(2);
  });

  it("with no approval and no one who decided, that cell is empty, so a stacked row leaves it out instead of its name over nothing", async () => {
    server.use(http.get("/api/actions", () => HttpResponse.json({ items: [action({ id: 10, status: "dry_run", decided_by: null, batch_id: null })], total: 1 })));
    render(
      <AutomationProvider>
        <ApprovalsPage />
      </AutomationProvider>,
    );
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    const cells = table.querySelectorAll("tbody tr")[0].querySelectorAll("td");
    expect(cells[2]).toBeEmptyDOMElement();
  });
});
