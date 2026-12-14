// The rule editor's save button while the save is on its way: busy (aria-busy, aria-disabled), "saving…", still focused, and
// a second press sends nothing.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RulesPage } from "../../../src/pages/Rules";
import { rulesList } from "../../mocks/fixtures/rules";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
});
afterEach(async () => {
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
  dialogs.remove();
  history.replaceState(null, "", "#/");
});

describe("saving a rule", () => {
  it("keeps the button focused and busy while the request is on its way, and a second press sends nothing", async () => {
    const user = userEvent.setup();
    let stored = rulesList()[0];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const seen: unknown[] = [];
    server.use(
      http.get("/api/rules/1", () => HttpResponse.json(stored)),
      http.patch("/api/rules/1", async ({ request }) => {
        seen.push(await request.json());
        await gate;
        stored = { ...stored, name: "Battery very low", updated: stored.updated + 5 };
        return HttpResponse.json(stored);
      }),
    );
    history.replaceState(null, "", "#/rules/1");
    render(<RulesPage params={["1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await user.clear(screen.getByRole("textbox", { name: "name" }));
    await user.type(screen.getByRole("textbox", { name: "name" }), "Battery very low");
    const save = screen.getByRole("button", { name: "save" });
    save.focus();
    await user.click(save);
    await waitFor(() => expect(seen).toHaveLength(1));

    const busy = screen.getByRole("button", { name: "saving…" });
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    await user.click(busy);
    await user.keyboard("{Enter}");
    expect(seen).toHaveLength(1);

    release();
    expect(await screen.findByText("saved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "saving…" })).not.toBeInTheDocument();
    expect(seen).toHaveLength(1);
  });
});

describe("deleting a rule", () => {
  it("shows the delete button busy while the request is on its way, not the save button saving", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const seen: string[] = [];
    server.use(
      http.get("/api/rules/1", () => HttpResponse.json(rulesList()[0])),
      http.delete("/api/rules/1", async ({ request }) => {
        seen.push(new URL(request.url).pathname);
        await gate;
        return HttpResponse.json({ detail: "the database is locked" }, { status: 500 });
      }),
    );
    history.replaceState(null, "", "#/rules/1");
    render(<RulesPage params={["1"]} />);
    await screen.findByRole("heading", { level: 1, name: "Battery low and discharging" });
    await user.click(screen.getByRole("button", { name: "delete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "delete" }));
    await waitFor(() => expect(seen).toEqual(["/api/rules/1"]));

    const deleting = screen.getByRole("button", { name: "deleting…" });
    expect(deleting).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("button", { name: "saving…" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "discard" })).toBeDisabled();

    release();
    expect(await screen.findByText("the database is locked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "delete" })).not.toHaveAttribute("aria-busy");
  });
});
