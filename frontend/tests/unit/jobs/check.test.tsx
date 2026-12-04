// A check's page (`#/jobs/<slug>`) and the form of a new one (`#/jobs/new`): the editor, Test run, Write with AI, the settings,
// params and secrets, the numbers, the runs, save and delete, and the update from the gallery.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeJob } from "../../mocks/fixtures/dashboard";
import { draftAnswer, jobsList, testResult } from "../../mocks/fixtures/jobs";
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
    expect(screen.getAllByRole("link", { name: "disk" })[0]).toHaveAttribute("href", "#/jobs?view=gallery&example=disk");
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("df --output");
    expect(screen.getByLabelText(/^name/)).toHaveValue("Disk of the root volume");
    expect(screen.getByText("script:disk")).toBeInTheDocument();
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
    expect(screen.getByText("The schedule moved to 10:00.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "dismiss" }));
    expect(screen.queryByText("The schedule moved to 10:00.")).not.toBeInTheDocument();
  });

  it("shows the message of a failed save", async () => {
    const user = userEvent.setup();
    server.use(http.patch("/api/jobs/:slug", () => HttpResponse.json({ detail: "Name taken" }, { status: 409 })));
    await open();
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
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
  const ask = async (user: ReturnType<typeof userEvent.setup>, text = "also check inodes") => {
    await user.click(await screen.findByRole("button", { name: /Write with AI/ }).catch(() => screen.getByText("Write with AI")));
    await user.type(await screen.findByLabelText(/^what should change/), text);
    await user.click(screen.getByRole("button", { name: "write with AI" }));
  };

  it("sends the request with the script, shows the explanation, the test and the difference, and puts the script in the editor", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/checks/draft", () => HttpResponse.json(draftAnswer()));
    await open();
    await ask(user);
    expect(await screen.findByText("rewrote", { selector: "strong" })).toBeInTheDocument();
    expect(seen[0].body).toMatchObject({ request: "also check inodes", name: "Disk of the root volume" });
    expect(String(seen[0].body?.script)).toContain("df --output");
    expect(screen.getByText("Test run of the new script")).toBeInTheDocument();
    expect(screen.getByText("Difference to the script now")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "put in the editor" }));
    await waitFor(() => expect(screen.getAllByRole("textbox", { name: "Script" })[0]).toHaveTextContent("checked twice"));
    expect(screen.getByLabelText(/^note/)).toHaveValue("Compare with the last run.");
  });

  it("shows that the model works, for how long, and cancel stops waiting", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/checks/draft", async () => { await delay("infinite"); return HttpResponse.json({}); }));
    await open();
    await ask(user);
    expect(await screen.findByText(/the model is working/)).toBeInTheDocument();
    expect(screen.getByText(/It can take a few minutes/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "cancel" }));
    expect(screen.queryByText(/the model is working/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "write with AI" })).toBeInTheDocument();
  });

  it("shows the message when the model fails", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/checks/draft", () => HttpResponse.json({ detail: "The model did not answer" }, { status: 502 })));
    await open();
    await ask(user);
    expect(await screen.findByText("The model did not answer")).toBeInTheDocument();
  });

  it("needs words before it asks", async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByText("Write with AI"));
    expect(screen.getByRole("button", { name: "write with AI" })).toBeDisabled();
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

  it("keeps a slug typed by hand, and asks the AI without a script", async () => {
    const user = userEvent.setup();
    const seen = capture("post", "/api/checks/draft", () => HttpResponse.json(draftAnswer()));
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    await user.type(screen.getByLabelText(/^slug/), "mine");
    await user.type(screen.getByLabelText(/^name/), "Other");
    expect(screen.getByLabelText(/^slug/)).toHaveValue("mine");
    await user.click(screen.getByText("Write with AI"));
    await user.type(screen.getByLabelText(/^what should the check look at/), "containers");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    await screen.findByText("Test run of the new script");
    expect(seen[0].body?.script).toBeUndefined();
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
