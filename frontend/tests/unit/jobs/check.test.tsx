// A check's page (`#/jobs/<slug>`) and the form of a new one (`#/jobs/new`): the editor, Test run, Write with AI, the settings,
// params and secrets, the numbers, the runs, save and delete, and the update from the gallery.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPlace, placeConversation } from "../../../src/chat/conversation";
import { makeJob } from "../../mocks/fixtures/dashboard";
import { openInEditor, setPendingDraft } from "../../../src/components/Author";
import { authorSession, sseResponse } from "../../mocks/fixtures/chat";
import { jobsList, testResult } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { FakeEventSource, installFakeEventSource } from "../shell/fake-event-source";
import { capture, renderJobs } from "./support";

installFakeEventSource();
let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
  server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList())));
});
afterEach(() => {
  dialogs.remove();
  location.hash = "";
  for (const place of [checkPlace("script:disk"), checkPlace("disk:root")]) placeConversation(place, null);
});

const open = async (slug = "script:disk") => {
  const view = renderJobs(slug);
  await screen.findByRole("heading", { level: 1, name: slug === "script:disk" ? "Disk of the root volume" : /./ });
  return view;
};

describe("an existing check", () => {
  it("has the header, the script, the settings with params and secrets, the numbers and the runs", async () => {
    await open();
    expect(screen.getByText(/copy of/)).toBeInTheDocument();
    // the meta line is dot-joined parts, so no line can start or end with the dot
    expect(document.querySelector(".fd-head .fd-meta")).toHaveTextContent(/next in .* · copy of disk|off · copy of disk/);
    expect(screen.getAllByRole("link", { name: "disk" })[0]).toHaveAttribute("href", "#/jobs?view=gallery&example=disk");
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("df --output");
    expect(screen.getByLabelText(/^name/)).toHaveValue("Disk of the root volume");
    expect(screen.getByLabelText(/^slug/)).toHaveValue("script:disk");
    expect(screen.getByText(/Changing it keeps its runs and history; links to the old slug stop working/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^WARN/)).toHaveValue("75");
    expect(screen.getByLabelText(/^CRIT/)).toHaveValue("");
    expect(screen.getByLabelText(/^CRIT/)).toHaveAttribute("placeholder", "95");
    expect(screen.getByText("TOKEN")).toBeInTheDocument();
    expect(screen.getByText("not set")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings → Scripts" })).toHaveAttribute("href", "#/settings/scripts");
    expect(screen.getByLabelText(/^timeout/)).toHaveValue(20);
    expect(await screen.findByText("used (%)", { selector: "figcaption" })).toBeInTheDocument();
    const runs = (await screen.findByRole("heading", { name: "Runs" })).closest("section")!;
    await within(runs).findByText("df: command not found");
    expect(within(runs).getAllByRole("row")).toHaveLength(4);
    expect(within(runs).getByText("127")).toBeInTheDocument();
    expect(within(runs).getAllByRole("link").some((a) => /runs\/53$/.test(a.getAttribute("href") ?? ""))).toBe(true);
  });

  it("filters its runs by the address", async () => {
    location.hash = "#/jobs/script:disk?status=ok";
    await open();
    const runs = (await screen.findByRole("heading", { name: "Runs" })).closest("section")!;
    await within(runs).findByText("DISK OK - 40% used");
    expect(within(runs).queryByText("df: command not found")).not.toBeInTheDocument();
  });

  it("test run sends the editor's script and the filled params, shows the result and takes the declared params from it", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/checks/test", () => HttpResponse.json(testResult({ params: [{ name: "NEW", default: "7", description: "", value: "" }] })));
    await open();
    await screen.findByRole("textbox", { name: "Script" });
    await user.click(screen.getByRole("button", { name: "test run" }));
    expect(await screen.findByText("DISK OK - 40% used", { selector: ".fd-data" })).toBeInTheDocument();
    expect(seen[0].body).toMatchObject({ params: { WARN: "75" }, timeout_s: 20 });
    expect(String(seen[0].body?.script)).toContain("df --output");
    expect(screen.getByLabelText(/^NEW/)).toHaveAttribute("placeholder", "7");
    expect(screen.queryByLabelText(/^WARN/)).not.toBeInTheDocument();
  });

  it("shows the message when the test run cannot be made", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/checks/test", () => HttpResponse.json({ detail: "Sandbox is down" }, { status: 503 })));
    await open();
    await user.click(screen.getByRole("button", { name: "test run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sandbox is down");
  });

  it("save sends the fields and says it was saved; the notice of the API stays until dismissed", async () => {
    const user = userEvent.setup();
    const seen = capture("patch", "/api/jobs/script%3Adisk", () => HttpResponse.json({ ...jobsList().jobs.find((j) => j.slug === "script:disk"), notice: "The schedule moved to 10:00." }));
    await open();
    await user.clear(screen.getByLabelText(/^name/));
    await user.type(screen.getByLabelText(/^name/), "Root disk");
    await user.type(screen.getByLabelText(/^CRIT/), "97");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("saved")).toBeInTheDocument();
    expect(seen[0].body).toMatchObject({ name: "Root disk", enabled: true, params: { WARN: "75", CRIT: "97" }, timeout_s: 20, notify: "changed", interval_s: 600 });
    expect(seen[0].body).not.toHaveProperty("slug");
    expect(screen.getByText("The schedule moved to 10:00.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "dismiss" }));
    expect(screen.queryByText("The schedule moved to 10:00.")).not.toBeInTheDocument();
  });

  it("save is pressed only when the check differs from what was saved, as on Settings and Memory", async () => {
    const user = userEvent.setup();
    const seen = capture("patch", "/api/jobs/script%3Adisk", () => HttpResponse.json(jobsList().jobs.find((j) => j.slug === "script:disk")));
    await open();
    const save = screen.getByRole("button", { name: "save" });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText(/^name/), "!");
    expect(save).toBeEnabled();
    // taken back, it is as saved again
    await user.type(screen.getByLabelText(/^name/), "{Backspace}");
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText(/^CRIT/), "97");
    await user.click(save);
    expect(await screen.findByText("saved")).toBeInTheDocument();
    expect(seen).toHaveLength(1);
    // what was saved is the new mark
    expect(save).toBeDisabled();
  });

  it("discard, right before save, puts the form back as it was saved and is pressed only when something changed", async () => {
    const user = userEvent.setup();
    await open();
    const names = [...document.querySelectorAll(".fd-head-acts button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names.slice(-2)).toEqual(["discard", "save"]);
    // a head button with its word (its icon alone on a narrow window): disabled until something changed
    const discard = screen.getByRole("button", { name: "discard" });
    expect(discard).toHaveClass("fd-btn-head");
    expect(discard).toBeDisabled();
    await user.type(screen.getByLabelText(/^name/), " changed");
    expect(discard).toBeEnabled();
    await user.click(discard);
    // the form opened anew, as saved: nothing to save and nothing to discard
    await waitFor(() => expect(screen.getByLabelText(/^name/)).toHaveValue("Disk of the root volume"));
    expect(screen.getByRole("button", { name: "discard" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
  });

  it("shows the message of a failed save", async () => {
    const user = userEvent.setup();
    server.use(http.patch("/api/jobs/:slug", () => HttpResponse.json({ detail: "Name taken" }, { status: 409 })));
    await open();
    await user.type(screen.getByLabelText(/^name/), " 2");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
    expect(screen.queryByText("saved")).not.toBeInTheDocument();
  });

  it("while it saves the save button says so and is read out as busy; a second press sends nothing", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let sent = 0;
    server.use(
      http.patch("/api/jobs/:slug", async () => {
        sent += 1;
        await held;
        return HttpResponse.json({ detail: "Name taken" }, { status: 409 });
      }),
    );
    await open();
    await user.type(screen.getByLabelText(/^name/), " 2");
    await user.click(screen.getByRole("button", { name: "save" }));
    const saving = await screen.findByRole("button", { name: "saving…" });
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(saving).toHaveAttribute("aria-disabled", "true");
    // busy, not disabled: it keeps the focus and a phone shows it at work (kit Button busy), as Settings' save
    expect(saving).not.toHaveAttribute("disabled");
    await user.click(saving);
    expect(sent).toBe(1);
    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
    expect(screen.getByRole("button", { name: "save" })).not.toHaveAttribute("aria-busy");
  });

  it("a new slug renames the check: the page goes to it, and its Write with AI conversation goes along", async () => {
    const user = userEvent.setup();
    const job = jobsList().jobs.find((j) => j.slug === "script:disk")!;
    const seen = capture("patch", "/api/jobs/script%3Adisk", () => HttpResponse.json({ ...job, slug: "disk:root" }));
    server.use(http.get("/api/chat/sessions/s-author", () => HttpResponse.json(authorSession)));
    placeConversation(checkPlace("script:disk"), "s-author");
    const view = await open();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/^slug/));
    await user.type(screen.getByLabelText(/^slug/), "disk:root");
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/disk:root"));
    expect(seen[0].body).toMatchObject({ slug: "disk:root", name: "Disk of the root volume" });
    view.unmount();
    // the check under its new slug shows the conversation; the old slug has none
    server.use(http.get("/api/jobs/disk%3Aroot", () => HttpResponse.json({ ...job, slug: "disk:root" })));
    const renamed = renderJobs("disk:root");
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    renamed.unmount();
    await open();
    expect(await screen.findByLabelText(/^what should change/)).toBeInTheDocument();
    expect(screen.queryByText("The script passes.")).not.toBeInTheDocument();
  });

  it("a slug another job has is refused with the server's reason, and the page stays", async () => {
    const user = userEvent.setup();
    location.hash = "#/jobs/script:disk";
    await open();
    await user.clear(screen.getByLabelText(/^slug/));
    await user.type(screen.getByLabelText(/^slug/), "test:disk");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("a job 'test:disk' exists already");
    expect(location.hash).toBe("#/jobs/script:disk");
    expect(screen.queryByText("saved")).not.toBeInTheDocument();
  });

  it("run now starts the check and opens its run", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/jobs/:slug/run", () => HttpResponse.json({ run_id: 77 })));
    await open();
    await user.click(screen.getByRole("button", { name: "Run Disk of the root volume now" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/script:disk/runs/77"));
  });

  it("delete asks first, then deletes and goes back to the list", async () => {
    const user = userEvent.setup();
    const seen = capture("delete", "/api/jobs/script%3Adisk", () => new HttpResponse(null, { status: 204 }));
    await open();
    await user.click(screen.getByRole("button", { name: "delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete the check Disk of the root volume?");
    expect(dialog).toHaveTextContent("Its runs and its rules are deleted too. This cannot be undone.");
    await user.click(within(dialog).getByRole("button", { name: "delete" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs"));
    expect(seen).toHaveLength(1);
  });

  it("names the summaries it is taken out of when it is deleted", async () => {
    const user = userEvent.setup();
    await open("test:disk");
    await user.click(screen.getByRole("button", { name: "delete" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("taken out of Example daily");
  });

  it("says a check that is running is running: its run button is off", async () => {
    server.use(http.get("/api/jobs/:slug", () => HttpResponse.json(makeJob({ slug: "script:disk", name: "Disk of the root volume", running_run_id: 5 }))));
    await open();
    expect(screen.getByRole("button", { name: "Run Disk of the root volume now" })).toHaveAttribute("aria-disabled", "true");
  });

  it("reads the check again when a run of it finishes", async () => {
    await open();
    server.use(http.get("/api/jobs/:slug", () => HttpResponse.json(makeJob({ slug: "script:disk", name: "Renamed by a run", updated: 1_800_000_000 }))));
    act(() => FakeEventSource.current().emit("job.finished", { slug: "script:disk", run_id: 9 }));
    expect(await screen.findByRole("heading", { level: 1, name: "Renamed by a run" })).toBeInTheDocument();
  });
});

describe("the update from the gallery", () => {
  it("shows the difference to the gallery's script and replaces the script after a confirmation", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/jobs/script%3Adisk/update-from-example");
    await open();
    expect(await screen.findByText("A newer version of this example is in the gallery")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "update from gallery" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("replaced by the gallery's");
    await user.click(within(dialog).getByRole("button", { name: "update" }));
    await waitFor(() => expect(seen).toHaveLength(1));
  });

  it("puts the button in the notice's own text, under the difference, not in a column of its own", async () => {
    await open();
    const button = await screen.findByRole("button", { name: "update from gallery" });
    expect(button.parentElement).toHaveClass("fd-actions");
    expect(button.closest(".fd-notice-text")).not.toBeNull();
  });

  it("is not there for a check that is up to date", async () => {
    server.use(http.get("/api/jobs/:slug", () => HttpResponse.json({ ...makeJob({ slug: "script:disk", name: "Disk of the root volume", example: "disk" }) })));
    await open();
    expect(screen.queryByText("A newer version of this example is in the gallery")).not.toBeInTheDocument();
  });

  it("shows the message when the update fails", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/jobs/:slug/update-from-example", () => HttpResponse.json({ detail: "Example is gone" }, { status: 404 })));
    await open();
    await user.click(await screen.findByRole("button", { name: "update from gallery" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Example is gone");
  });
});

describe("Write with AI", () => {
  it("needs words before it asks", async () => {
    const user = userEvent.setup();
    await open();
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "write with AI" })).toBeDisabled();
    await user.type(screen.getByLabelText(/^what should change/), "   ");
    expect(screen.getByRole("button", { name: "write with AI" })).toBeDisabled();
  });

  it("says why it is off, and says nothing once there is a request", async () => {
    const user = userEvent.setup();
    await open();
    expect(screen.getByText("write with AI is off until you describe what you want")).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should change/), "Also report unhealthy containers");
    expect(screen.queryByText("write with AI is off until you describe what you want")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "write with AI" })).toBeEnabled();
  });

  it("puts the numbers and the runs under the script, in that order, in the wide column", async () => {
    await open();
    await screen.findByRole("heading", { name: "Runs" });
    const lead = screen.getByRole("region", { name: "Write with AI" }).closest(".fd-cols")!.firstElementChild! as HTMLElement;
    const order = ["Script", "Numbers", "Runs"].map((name) => within(lead).getByRole("heading", { name }));
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(lead).queryByRole("heading", { name: "Settings" })).toBeNull();
  });

  it("lists its runs with the short columns together and the result, the one text column, last", async () => {
    await open();
    const runs = (await screen.findByRole("heading", { name: "Runs" })).closest("section")!;
    await within(runs).findByText("df: command not found");
    expect(within(runs).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["started", "trigger", "status", "duration", "exit", "output", "result"]);
    const row = within(runs).getByText("df: command not found").closest("tr")!;
    const cells = row.querySelectorAll("td");
    expect(cells[cells.length - 1]).toHaveClass("fd-fill");
    expect(cells[cells.length - 1]).toHaveTextContent("df: command not found");
    expect(row.querySelectorAll(".fd-fill")).toHaveLength(1);
  });

  it("makes the run button as big as the delete and save buttons, none of them the small icon", async () => {
    await open();
    const run = await screen.findByRole("button", { name: /^Run .* (now|alone)/ });
    const del = screen.getByRole("button", { name: "delete" });
    expect(run).not.toHaveClass("fd-btn-small");
    expect(del).not.toHaveClass("fd-btn-small");
    expect(run).toHaveClass("fd-btn-icon");
    // delete says its word where the head has room (a head's button, its icon alone below 1024px)
    expect(del).toHaveClass("fd-btn-head");
    expect(del).toHaveTextContent("delete");
  });

  it("names the placeholder of a param as italics in the field, not as grey", async () => {
    await open();
    expect(screen.getByText(/shown in italics in the field/)).toBeInTheDocument();
    expect(screen.queryByText(/shown grey/)).not.toBeInTheDocument();
  });

  it("says what an interval does as text: runs in the next 24 h and the next times, not a strip of cells", async () => {
    await open();
    const preview = await screen.findByText(/runs? in the next 24 h/);
    expect(preview).toHaveTextContent("144 runs in the next 24 h");
    // "next:" stands in the first time's part, so the line never breaks after it alone
    const first = screen.getByText(/^next:/);
    expect(first).toHaveClass("fd-whole");
    expect(first.closest(".fd-parts")!).toHaveTextContent(/^next: .+ · .+ · .+ · .+$/);
    expect(preview.closest(".fd-field, [role=group], div")!.querySelector(".fd-cells")).toBeNull();
  });

  it("is the assist column beside the check with the check's settings under it, its slot right after the script", async () => {
    await open();
    const pane = screen.getByRole("region", { name: "Write with AI" });
    // the assist column is a Column assist: Write with AI, then the settings in their groups
    const assist = pane.parentElement!;
    expect(assist).toHaveClass("fd-col", "fd-col-assist");
    expect(pane).not.toHaveClass("fd-col-assist");
    const settings = within(assist).getByRole("heading", { name: "Settings" }).closest("section")!;
    expect(assist.lastElementChild).toBe(settings);
    expect(pane.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(settings.querySelector(".fd-form-groups.fd-flow")).not.toBeNull();
    const outer = assist.parentElement!;
    expect(outer).toHaveClass("fd-cols", "fd-cols-m");
    const lead = outer.firstElementChild!;
    expect(lead.querySelector(".fd-cols")).toBeNull();
    const parts = [...lead.children];
    const at = (name: string) => parts.findIndex((p) => within(p as HTMLElement).queryByRole("heading", { name }) !== null);
    const slot = parts.findIndex((p) => p.classList.contains("fd-assist-slot"));
    // the script, then the slot of the assist column (where the columns stack); the editor fills its column beside the
    // assist one (kit.css, CodeEditor fill)
    expect(at("Script")).toBeGreaterThanOrEqual(0);
    expect(slot).toBe(at("Script") + 1);
    expect(lead.querySelector(".fd-editor")).toHaveClass("fd-editor-fill");
    // the editor's least height is a CodeMirror theme rule (a style in the head), not an inline style
    expect([...document.querySelectorAll("style")].map((s) => s.textContent).join("")).toMatch(/min-height:\s*6rem/);
  });

  it("ties the settings' controls to the check's form though they stand outside it, so required and Enter work on them", async () => {
    await open();
    const settings = screen.getByRole("heading", { name: "Settings" }).closest("section")!;
    const form = document.querySelector(".fd-editor")!.closest("form")!;
    expect(form).not.toContainElement(settings);
    const owned = [...settings.querySelectorAll<HTMLInputElement>("input, select, textarea")];
    // the interval or cron expression, the timeout, notify and the note at least
    expect(owned.length).toBeGreaterThanOrEqual(4);
    for (const control of owned) expect(control.form, `${control.getAttribute("aria-label") ?? control.outerHTML.slice(0, 60)} is part of the form`).toBe(form);
  });

  it("a script opened from the chat is in the editor, not saved", async () => {
    setPendingDraft({ slug: "script:disk", script: "#!/bin/bash\necho 'DISK OK - from the chat'\n", name: "Disk of the root volume" });
    await open();
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("from the chat");
    expect(screen.getByLabelText(/^name/)).toHaveValue("Disk of the root volume");
  });

  it("a script for another check is not taken", async () => {
    setPendingDraft({ slug: "other:check", script: "#!/bin/bash\necho 'OTHER'\n" });
    await open();
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("df --output");
    setPendingDraft(null);
  });
});

describe("a new check", () => {
  it("starts with a script that passes, the slug follows the name, and create posts a check", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/jobs", () => HttpResponse.json(makeJob({ slug: "my-disk", name: "My disk" }), { status: 201 }));
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("CHECK OK - nothing is wrong");
    await user.type(screen.getByLabelText(/^name/), "My disk!");
    expect(screen.getByLabelText(/^slug/)).toHaveValue("my-disk");
    await user.click(screen.getByRole("button", { name: "create check" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/my-disk"));
    expect(seen[0].body).toMatchObject({ name: "My disk!", slug: "my-disk", kind: "check", enabled: true, notify: "warn_crit", timeout_s: null });
  });

  it("can be given up like a new summary: discard, right before create, goes back to the jobs", async () => {
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    const names = [...document.querySelectorAll(".fd-head-acts button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names.slice(-2)).toEqual(["discard", "create check"]);
    expect(screen.queryByRole("link", { name: "cancel" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "discard" }));
    expect(location.hash).toBe("#/jobs");
  });

  it("keeps a slug typed by hand, and asks the AI with the name and without a script", async () => {
    const user = userEvent.setup();
    const asked = capture("post", "/api/chat/write-check", () => sseResponse([]));
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    await user.type(screen.getByLabelText(/^slug/), "mine");
    await user.type(screen.getByLabelText(/^name/), "Other");
    expect(screen.getByLabelText(/^slug/)).toHaveValue("mine");
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should the check look at/), "containers");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].body).toEqual({ request: "containers", name: "Other" });
    expect(location.hash).toBe("");
  });

  it("asks without a name when none is typed", async () => {
    const user = userEvent.setup();
    const asked = capture("post", "/api/chat/write-check", () => sseResponse([]));
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should the check look at/), "containers");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].body).toEqual({ request: "containers" });
  });

  it("a script opened from the chat starts the new check, under the name given there", async () => {
    openInEditor({ slug: null, script: "#!/bin/bash\necho 'WIDGETS OK'\n", name: "Widgets count" });
    expect(location.hash).toBe("#/jobs/new");
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("WIDGETS OK");
    expect(screen.getByLabelText(/^name/)).toHaveValue("Widgets count");
    expect(screen.getByLabelText(/^slug/)).toHaveValue("widgets-count");
  });

  it("shows the message of a failed create", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/jobs", () => HttpResponse.json({ detail: "Slug in use" }, { status: 409 })));
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    await user.type(screen.getByLabelText(/^name/), "Dup");
    await user.click(screen.getByRole("button", { name: "create check" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Slug in use");
  });
});

describe("loading and errors", () => {
  it("says Loading… and then shows the message when the job is not found", async () => {
    renderJobs("nope");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Job not found");
  });
});
