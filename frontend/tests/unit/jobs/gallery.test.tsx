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
const cardOf = (name: string) => screen.getByRole("heading", { name }).closest("section")!;

describe("the gallery", () => {
  it("has a back link and one card per example with what it does, its schedule and notify", async () => {
    await openGallery();
    expect(screen.getByRole("link", { name: "← jobs" })).toHaveAttribute("href", "#/jobs");
    const disk = cardOf("Disk space");
    expect(disk).toHaveTextContent("Disk space of the root volume.");
    expect(disk).toHaveTextContent("every 10 minutes");
    expect(disk).toHaveTextContent("on warning, critical or error");
    expect(cardOf("Daily summary")).toHaveTextContent("summary");
  });

  it("shows the params with their defaults, the secrets with a link to Settings and the script", async () => {
    await openGallery();
    const disk = cardOf("Disk space");
    expect(disk).toHaveTextContent("WARN80percent used that is a warning");
    expect(disk).toHaveTextContent("Needs TOKEN");
    expect(within(disk).getByRole("link", { name: /Settings/, hidden: true })).toHaveAttribute("href", "#/settings/scripts");
    expect(await within(disk).findByRole("textbox", { name: "Script of Disk space", hidden: true })).toHaveAttribute("contenteditable", "false");
    expect(disk).toHaveTextContent("Note for the LLM: Look at the trend.");
  });

  it("names the copies already made as links, once or several times", async () => {
    await openGallery();
    expect(cardOf("Disk space")).toHaveTextContent("added once");
    expect(within(cardOf("Disk space")).getAllByRole("link", { hidden: true }).map((a) => a.getAttribute("href"))).toContain("#/jobs/script%3Adisk");
    expect(cardOf("Daily summary")).toHaveTextContent("added 2 times");
    expect(cardOf("Ping")).toHaveTextContent("not added");
    expect(cardOf("Ping")).not.toHaveTextContent(/added (once|\d+ times)/);
  });

  it("a summary shows the checks it reads and no script", async () => {
    await openGallery();
    expect(cardOf("Daily summary")).toHaveTextContent("checksdisk, ping");
    expect(within(cardOf("Daily summary")).queryByRole("textbox")).not.toBeInTheDocument();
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

  it("opens the example the address names", async () => {
    location.hash = "#/jobs?view=gallery&example=ping";
    renderJobs();
    await screen.findByText("Ping");
    expect(cardOf("Ping")).toBeInTheDocument();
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
