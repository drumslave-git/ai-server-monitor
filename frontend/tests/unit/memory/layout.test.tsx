// The Memory page's layout (the Records template): the notes list and the open note stand in one `Cols from="l" records`,
// the note (or its form) as the assist column; an empty page is a framed pane with one line.
import { render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryPage } from "../../../src/pages/Memory";
import { makeNote, memoryPage } from "../../mocks/fixtures/memory";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, media: "", addEventListener: () => {}, removeEventListener: () => {} }));
  server.use(http.get("/api/memory", () => HttpResponse.json(memoryPage({ items: [makeNote({ id: 1, title: "Example note" })] }))));
});
afterEach(() => {
  vi.unstubAllGlobals();
  installFakeEventSource();
});

async function open(params: string[]) {
  render(<MemoryPage params={params} />);
  await screen.findByRole("heading", { name: "Memory" });
  await waitFor(() => expect(screen.queryByText("Loading…")).not.toBeInTheDocument());
}

describe("Memory layout", () => {
  it("stands the list first and the note as the assist column, in one Cols records", async () => {
    await open(["1"]);
    const notes = screen.getByRole("region", { name: "Notes" });
    const note = screen.getByRole("region", { name: "Note" });
    expect(notes.parentElement).toHaveClass("fd-cols", "fd-cols-l", "fd-cols-records");
    expect(note.parentElement).toBe(notes.parentElement);
    expect(notes.nextElementSibling).toBe(note);
    expect(note).toHaveClass("fd-col-assist");
    expect(notes).not.toHaveClass("fd-pane-side");
  });

  it("with no note chosen the assist pane is framed (not bare) and says so in one line", async () => {
    await open([]);
    const note = screen.getByRole("region", { name: "Note" });
    expect(note).toHaveClass("fd-col-assist");
    expect(note).not.toHaveClass("fd-pane-bare");
    expect(note).toHaveTextContent("Pick a note.");
  });

  it("the edit form is the assist column and its fields are a form group", async () => {
    await open(["1", "edit"]);
    const form = screen.getByRole("form", { name: "Edit note" });
    expect(form).toHaveClass("fd-col-assist");
    expect(form.parentElement).toHaveClass("fd-cols-records");
    expect(form.querySelector(".fd-form-groups > .fd-form-cols")).not.toBeNull();
    // the pane's own title says what the fields are: no group title repeats it
    expect(within(form).queryByRole("region", { name: "Note" })).toBeNull();
  });

  it("an empty memory is a framed pane with one line", async () => {
    server.use(http.get("/api/memory", () => HttpResponse.json(memoryPage({ items: [] }))));
    await open([]);
    const pane = screen.getByRole("region", { name: "Notes" });
    expect(pane).not.toHaveClass("fd-pane-bare");
    expect(pane).toHaveTextContent(/No notes yet/);
  });
});

describe("Memory heads", () => {
  it("the empty pane has a head of its own", async () => {
    await open([]);
    const pane = screen.getByRole("region", { name: "Note" });
    expect(within(pane).getByRole("heading", { name: "Note" })).toBeInTheDocument();
  });

  it("the open note's head is its title and buttons only; when it changed is in its list", async () => {
    await open(["1"]);
    const pane = screen.getByRole("region", { name: "Note" });
    expect(pane.querySelector(".fd-panel-head .fd-meta, .fd-pane-head .fd-meta")).toBeNull();
    expect(within(pane).getByText("updated")).toBeInTheDocument();
  });
});
