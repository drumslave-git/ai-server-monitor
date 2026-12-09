// The Memory page's layout: the notes list is a wide side pane and the open note (or its form) the main column beside it; an empty page is a framed pane with one line.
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
  it("filters in the kit's filter bar, as every page does: the search field first in one row with the area", async () => {
    await open([]);
    const bar = document.querySelector(".fd-head-tools > .fd-toolbar")!;
    expect(bar.className).toBe("fd-toolbar");
    const fields = [...bar.children];
    expect(fields.every((f) => f.classList.contains("fd-field"))).toBe(true);
    expect(within(fields[0] as HTMLElement).getByRole("searchbox", { name: "Search titles and notes" })).toBeInTheDocument();
    expect(within(fields[1] as HTMLElement).getByRole("combobox", { name: "Area" })).toBeInTheDocument();
  });

  it("stands the list as a wide side and the note as the main column beside it, as in Chat", async () => {
    await open(["1"]);
    const notes = screen.getByRole("region", { name: "Notes" });
    const note = screen.getByRole("region", { name: "Note" });
    expect(notes.parentElement).toHaveClass("fd-panes");
    expect(note.parentElement).toBe(notes.parentElement);
    expect(notes.nextElementSibling).toBe(note);
    expect(notes).toHaveClass("fd-pane-side", "fd-pane-side-wide");
    expect(note).not.toHaveClass("fd-col-assist", "fd-pane-side");
  });

  it("on a tablet the list and the note stand side by side, the list the narrow side", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 1023px)", media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    await open(["1"]);
    const notes = screen.getByRole("region", { name: "Notes" });
    expect(notes.parentElement).not.toHaveClass("fd-panes-stack");
    expect(notes).toHaveClass("fd-pane-side");
    expect(notes).not.toHaveClass("fd-pane-side-wide");
    expect(screen.getByRole("region", { name: "Note" })).toBeInTheDocument();
  });

  it("with no note chosen the main pane is framed (not bare) and says so in one line", async () => {
    await open([]);
    const note = screen.getByRole("region", { name: "Note" });
    expect(note).not.toHaveClass("fd-col-assist");
    expect(note).not.toHaveClass("fd-pane-bare");
    expect(note).toHaveTextContent("Pick a note.");
  });

  it("the edit form is the main column and its fields are a form group", async () => {
    await open(["1", "edit"]);
    const form = screen.getByRole("form", { name: "Edit note" });
    expect(form).not.toHaveClass("fd-col-assist");
    expect(form.parentElement).toHaveClass("fd-panes");
    expect(form.previousElementSibling).toBe(screen.getByRole("region", { name: "Notes" }));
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
