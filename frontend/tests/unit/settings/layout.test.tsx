// The Settings page on the Section form template: the form pane sits in Cols from XL, the retention groups are
// FormGroups, secrets are a Panel of their own, and discard and save stand in the page head on every section.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../../src/pages/Settings";
import { makeSettingsDoc, sectionTitles } from "../../mocks/fixtures/settings";
import { server } from "../../mocks/server";

async function openPage(hash: string, heading: string) {
  history.replaceState(null, "", hash);
  server.use(http.get("/api/settings", () => HttpResponse.json(makeSettingsDoc())));
  render(<SettingsPage />);
  await screen.findByRole("heading", { name: heading });
  return userEvent.setup();
}

describe("Settings layout", () => {
  beforeEach(() => vi.stubGlobal("scrollTo", vi.fn()));
  afterEach(() => {
    history.replaceState(null, "", "#");
    vi.unstubAllGlobals();
  });

  it("keeps the form pane in Cols from XL beside the side list", async () => {
    await openPage("#/settings/llm", "Main model");
    const form = screen.getByRole("form", { name: "Main model" });
    const cols = form.closest(".fd-cols");
    expect(cols).toHaveClass("fd-cols-xl");
    // the section's note is the line over the columns (Cols lead), which stands beside the side list
    expect(cols!.parentElement).toHaveClass("fd-cols-led");
    expect(cols!.parentElement!.parentElement).toHaveClass("fd-panes");
  });

  it("puts discard and save in the page head on every section, in one order, so they stand at one place whatever the section", async () => {
    // v0.20.0 kept each section's content to a width of its own, and the head's buttons stood at that width's edge: a
    // different place on every section
    await openPage("#/settings/llm", "Main model");
    for (const [key, title] of Object.entries(sectionTitles)) {
      history.replaceState(null, "", `#/settings/${key}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await screen.findByRole("form", { name: title });
      const save = screen.getByRole("button", { name: "save" });
      const actions = save.closest(".fd-head-actions")!;
      expect({ key, inHead: actions?.parentElement?.matches("header.fd-head > .fd-head-line") }).toEqual({ key, inHead: true });
      const discard = within(actions as HTMLElement).getByRole("button", { name: "discard" });
      expect(discard.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getAllByRole("button", { name: "save" })).toHaveLength(1);
    }
  });

  it("has Retention as a group of fields on the scripts and storage pages", async () => {
    await openPage("#/settings/scripts", "Scripts");
    expect(within(screen.getByRole("region", { name: "Retention" })).getByLabelText(/^run retention/)).toBeInTheDocument();
    history.replaceState(null, "", "#/settings/storage");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    const region = await screen.findByRole("region", { name: "Old data" });
    expect(within(region).getByLabelText(/^retention/)).toBeInTheDocument();
  });

  it("titles the one group of the approvals form, with a title that is not the section's", async () => {
    await openPage("#/settings/approvals", "Approvals");
    const group = screen.getByRole("region", { name: "Expiry and shell changes" });
    expect(within(group).getByLabelText(/^approval ttl/)).toBeInTheDocument();
  });

  it("shows the secrets as a panel of their own with an add button", async () => {
    await openPage("#/settings/scripts", "Scripts");
    const heading = screen.getByRole("heading", { name: "Secrets" });
    const panel = heading.closest(".fd-panel")!;
    expect(panel).toBeInTheDocument();
    expect(within(panel as HTMLElement).getByRole("button", { name: "add" })).toBeInTheDocument();
  });
});
