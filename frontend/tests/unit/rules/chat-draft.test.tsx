// A rule the model drafted in the chat (`rule_draft`): the answer offers to open it in a new rule's editor, which holds it
// until the owner saves it. A draft the tool refused has nothing to open.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { pendingRule, setPendingRule } from "../../../src/rules";
import { authorSession } from "../../mocks/fixtures/chat";
import { server } from "../../mocks/server";
import { renderChat } from "../chat/render";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
afterEach(() => {
  setPendingRule(null);
  history.replaceState(null, "", "#/");
});

const DRAFT = {
  name: "Pause on battery",
  check_slug: "test:disk",
  conditions: [{ kind: "text", source: "summary", op: "contains", text: "on battery" }],
  actions: [{ kind: "pause_llm" }],
};

/** A stored conversation in which the model called rule_draft with `draft`, and the tool answered `ok`. */
function draftSession(id: string, ok: boolean, draft: object = DRAFT) {
  const [first, call, result, answer] = authorSession.messages;
  server.use(
    http.get(`/api/chat/sessions/${id}`, () =>
      HttpResponse.json({
        ...authorSession,
        id,
        title: "A rule",
        messages: [
          { ...first, content: "pause the LLM when the UPS is on battery", meta: {} },
          { ...call, tool_calls: [{ id: "call-rule", type: "function", function: { name: "rule_draft", arguments: JSON.stringify(draft) } }] },
          { ...result, name: "rule_draft", tool_call_id: "call-rule", content: ok ? "the draft is valid" : "Check not found", meta: { ok } },
          { ...answer, content: "Open it in the rule editor and save it." },
        ],
      }),
    ),
  );
}

describe("a rule the chat drafted", () => {
  it("opens in a new rule's editor, for its check, unsaved", async () => {
    const user = userEvent.setup();
    draftSession("s-rule", true);
    renderChat("#/chat/s-rule");
    await user.click(await screen.findByRole("button", { name: "open in the rule editor" }));
    expect(location.hash).toBe("#/rules/new?check=test%3Adisk");
    expect(pendingRule()).toEqual({ ...DRAFT, enabled: true });
  });

  it("shows the draft as a row of the Rules table: its name, its check, when and then, and says it is not saved", async () => {
    draftSession("s-row", true);
    renderChat("#/chat/s-row");
    const card = (await screen.findByRole("heading", { name: "Rule draft" })).closest("section")!;
    expect(within(card).getByText("not saved")).toBeInTheDocument();
    expect(within(card).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["rule", "check", "when", "then"]);
    const row = within(card).getByRole("link", { name: "Pause on battery" }).closest("tr")!;
    // the check by its name, once the checks are in
    expect(await within(row).findByRole("link", { name: "Disk usage" })).toBeInTheDocument();
    expect(within(row).getByText("status text contains “on battery”")).toBeInTheDocument();
    expect(within(row).getByText("pause the LLM")).toBeInTheDocument();
  });

  it("opens an MCP call drafted without arguments with none ({}), so its editor has them to show", async () => {
    const user = userEvent.setup();
    const call = { kind: "mcp_call", server: "qbit", tool: "delete_torrents" };
    draftSession("s-mcp", true, { ...DRAFT, actions: [call] });
    renderChat("#/chat/s-mcp");
    await user.click(await screen.findByRole("button", { name: "open in the rule editor" }));
    expect(pendingRule()?.actions).toEqual([{ ...call, arguments: {} }]);
  });

  it("has nothing to open, and still shows the answer, when an action or a condition of the draft cannot be read", async () => {
    draftSession("s-null-action", true, { ...DRAFT, actions: [null, { kind: "pause_llm" }] });
    renderChat("#/chat/s-null-action");
    expect(await screen.findByText("Open it in the rule editor and save it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the rule editor" })).not.toBeInTheDocument();
  });

  it("has nothing to open when a condition of the draft is not an object", async () => {
    draftSession("s-bad-condition", true, { ...DRAFT, conditions: ["battery < 50"] });
    renderChat("#/chat/s-bad-condition");
    expect(await screen.findByText("Open it in the rule editor and save it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the rule editor" })).not.toBeInTheDocument();
  });

  it("has nothing to open when the tool refused it", async () => {
    draftSession("s-refused", false);
    renderChat("#/chat/s-refused");
    expect(await screen.findByText("Open it in the rule editor and save it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the rule editor" })).not.toBeInTheDocument();
  });
});
