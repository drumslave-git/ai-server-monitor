// The gallery (`#/jobs?view=gallery`): the examples with their params, secrets and script, and adding one.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "../shell/fake-event-source";
import { capture, renderJobs } from "./support";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
});

const openGallery = async () => {
  location.hash = "#/jobs?view=gallery";
  renderJobs();
  await screen.findByRole("heading", { level: 1, name: "Gallery" });
  await screen.findByText("Disk space");
};
const rowOf = (name: string) => within(screen.getAllByRole("table")[0]).getByRole("link", { name }).closest("tr")!;
const openExample = async (slug: string, name: string) => {
  location.hash = `#/jobs?view=gallery&example=${slug}`;
  renderJobs();
  return screen.findByRole("region", { name: `Example ${name}` });
};

describe("the gallery", () => {
  it("is a table of records, one row per example, with what it does, its kind, schedule and notify", async () => {
    await openGallery();
    expect(screen.getByRole("link", { name: "← jobs" })).toHaveAttribute("href", "#/jobs");
    const head = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(head).toEqual(["example", "kind", "schedule", "notify", "added", "", "what it does"]);
    const disk = rowOf("Disk space");
    expect(disk).toHaveTextContent("Disk space of the root volume.");
    expect(disk).toHaveTextContent("every 10 minutes");
    expect(disk).toHaveTextContent("on warning, critical or error");
    expect(rowOf("Daily summary")).toHaveTextContent("summary");
    // what it does is the one text column, the row's last: the add button stands before it, beside whether it was added,
    // never past the text at the row's far end
    const cells = disk.querySelectorAll("td");
    expect(cells[cells.length - 1]).toHaveClass("fd-fill");
    expect(within(cells[cells.length - 2]).getByRole("button", { name: "add Disk space" })).toBeInTheDocument();
  });

  it("holds the table in a Cols from L with no detail while no example is chosen", async () => {
    await openGallery();
    const cols = screen.getAllByRole("table")[0].closest(".fd-cols") as HTMLElement;
    expect(cols.className).toBe("fd-cols fd-cols-l");
    expect(screen.queryByRole("region", { name: /^Example / })).not.toBeInTheDocument();
    expect(rowOf("Disk space")).not.toHaveAttribute("aria-selected");
  });

  it("names the copies already made as links, once or several times", async () => {
    await openGallery();
    expect(rowOf("Disk space")).toHaveTextContent("added once");
    expect(within(rowOf("Disk space")).getAllByRole("link").map((a) => a.getAttribute("href"))).toContain("#/jobs/script%3Adisk");
    expect(rowOf("Daily summary")).toHaveTextContent("added 2 times");
    expect(rowOf("Ping")).toHaveTextContent("not added");
    expect(rowOf("Ping")).not.toHaveTextContent(/added (once|d+ times)/);
  });

  it("opens an example from its name: the link carries the example in the address", async () => {
    await openGallery();
    expect(screen.getByRole("link", { name: "Disk space" })).toHaveAttribute("href", "#/jobs?view=gallery&example=disk");
  });

  it("shows the chosen example beside the table as the assist column, its row marked", async () => {
    const detail = await openExample("disk", "Disk space");
    expect(detail).toHaveClass("fd-col-assist");
    expect(detail.closest(".fd-cols")).toBe(screen.getAllByRole("table")[0].closest(".fd-cols"));
    expect(rowOf("Disk space")).toHaveAttribute("aria-selected", "true");
    expect(rowOf("Ping")).not.toHaveAttribute("aria-selected");
  });

  it("shows the params with their defaults, the secrets with a link to Settings and the script in the detail", async () => {
    const detail = await openExample("disk", "Disk space");
    expect(detail).toHaveTextContent("WARN80percent used that is a warning");
    expect(detail).toHaveTextContent("Needs TOKEN");
    expect(within(detail).getByRole("link", { name: /Settings/, hidden: true })).toHaveAttribute("href", "#/settings/scripts");
    expect(await within(detail).findByRole("textbox", { name: "Script of Disk space", hidden: true })).toHaveAttribute("contenteditable", "false");
    // the note and the secrets are paragraphs in the text colour, not meta
    expect(within(detail).getByText("Note for the LLM: Look at the trend.")).not.toHaveClass("fd-meta");
    expect(within(detail).getByText(/^Needs TOKEN/)).not.toHaveClass("fd-meta");
  });

  it("a summary shows the checks it reads and no script", async () => {
    const detail = await openExample("daily", "Daily summary");
    expect(detail).toHaveTextContent("checksdisk, ping");
    expect(within(detail).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("add posts to the example and opens the copy", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/examples/:slug/add", () => HttpResponse.json({ slug: "ping-2", name: "Ping" }, { status: 201 }));
    await openGallery();
    await user.click(screen.getByRole("button", { name: "add Ping" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/ping-2"));
    expect(seen[0].url.pathname).toBe("/api/examples/ping/add");
  });

  it("shows the message when the add fails and lets the owner try again", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/examples/:slug/add", () => HttpResponse.json({ detail: "No room for another" }, { status: 409 })));
    await openGallery();
    await user.click(screen.getByRole("button", { name: "add Ping" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No room for another");
    expect(screen.getByRole("button", { name: "add Ping" })).not.toHaveAttribute("aria-disabled");
  });

  it("says when the gallery is empty or cannot be read", async () => {
    server.use(http.get("/api/examples", () => HttpResponse.json([])));
    location.hash = "#/jobs?view=gallery";
    const { unmount } = renderJobs();
    expect(await screen.findByText("The gallery is empty.")).toBeInTheDocument();
    unmount();
    server.use(http.get("/api/examples", () => HttpResponse.json({ detail: "No examples folder" }, { status: 500 })));
    renderJobs();
    expect(await screen.findByRole("alert")).toHaveTextContent("Backend unreachable: No examples folder");
  });
});
