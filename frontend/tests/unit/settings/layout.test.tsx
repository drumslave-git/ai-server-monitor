// The Settings page on the Section form template: the form pane sits in Cols from XL, the retention groups are
// FormGroups, secrets are a Panel of their own, and a group's notes are dim sans text.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../../src/pages/Settings";
import { makeSettingsDoc } from "../../mocks/fixtures/settings";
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
