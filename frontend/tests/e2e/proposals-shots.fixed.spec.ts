// Pictures of the Proposals screens and of Settings → Scripts at 1400 and 390 px, taken only when SHOT_DIR is set (a normal
// test run leaves them out): the list with a card of every kind open, the status select open, a deleted check's card, one
// proposal by address, and the scripts section with a secret and a new row. One project per colour scheme.
import { http, HttpResponse } from "msw";
import type { Page } from "@playwright/test";
import { makeProposal } from "../mocks/fixtures/proposals";
import { makeSettingsDoc } from "../mocks/fixtures/settings";
import { centre, expect, test } from "./fixtures";

const DIR = process.env.SHOT_DIR;
test.skip(!DIR, "set SHOT_DIR to take the pictures");

const SIZES = [
  { name: "1400", width: 1400, height: 900 },
  { name: "390", width: 390, height: 844 },
];

for (const { name, width, height } of SIZES) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport: { width, height } });
    test.beforeEach(({ network }) => {
      network.use(
        http.get("/api/status", () =>
          HttpResponse.json({
            automation: { paused: false },
            jobs: [],
            llm_configured: true,
            main_model: "test-main",
            worker_model: "test-worker",
            now: 1_800_000_000,
            pending_approvals: 0,
            pending_proposals: 4,
            uptime_s: 7200,
            version: "0.17.0",
          }),
        ),
      );
    });

    const shot = async (page: Page, label: string, testInfo: { project: { name: string } }) => {
      await page.evaluate(() => document.fonts.ready);
      const scheme = testInfo.project.name.endsWith("light") ? "light" : "dark";
      await page.screenshot({ path: `${DIR}/${label}-${name}-${scheme}.png`, animations: "disabled" });
    };

    test("the list, the select open, a deleted check, one proposal", async ({ page, network }, info) => {
      await page.goto("/#/proposals");
      await expect(page.getByRole("button", { name: /better script: Disk space/ })).toBeVisible();
      await shot(page, "proposals-list", info);
      const select = page.getByRole("combobox", { name: "Status" });
      if (!(await select.isVisible())) await page.getByRole("button", { name: /filters/ }).click();
      await shot(page, "proposals-filters-open", info);
      await select.focus();
      await select.press("Alt+ArrowDown").catch(() => undefined);
      await shot(page, "proposals-select", info);
      await page.keyboard.press("Escape");
      await page.goto("/#/proposals?status=all");
      await expect(page.getByRole("button", { name: /better script: Disk space/ }).last()).toBeVisible();
      await page.getByRole("button", { name: /better script: Disk space/ }).last().click();
      await centre(page.getByText(/shebang line is missing/).last());
      await shot(page, "proposals-all-failed-open", info);
      network.use(http.get("/api/proposals", () => HttpResponse.json({ proposals: [makeProposal({ id: 9, check_deleted: true })] })));
      await page.goto("/#/proposals?status=pending");
      await expect(page.getByText(/can only be rejected/)).toBeVisible();
      await shot(page, "proposals-deleted-check", info);
      await page.goto("/#/proposals/2");
      await expect(page.getByText("Nothing watches the nightly backup")).toBeVisible();
      await shot(page, "proposal-one", info);
    });

    test("settings scripts, with secrets and a new row", async ({ page, network }, info) => {
      network.use(
        http.get("/api/settings", () =>
          HttpResponse.json(
            makeSettingsDoc((doc) => {
              (doc.values.scripts as Record<string, unknown>).secrets = [
                { name: "EXAMPLE_API_TOKEN", value: "********" },
                { name: "EXAMPLE_PASSWORD", value: "********" },
              ];
            }),
          ),
        ),
      );
      await page.goto("/#/settings/scripts");
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await shot(page, "settings-scripts", info);
      await page.getByRole("button", { name: "add" }).click();
      // the new row, a card named by its place in the list, wholly in view
      await centre(page.locator(".fd-card").filter({ has: page.getByRole("button", { name: "#3" }) }));
      await shot(page, "settings-scripts-new-row", info);
    });
  });
}
