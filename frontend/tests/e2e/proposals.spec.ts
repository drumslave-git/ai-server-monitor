// The Proposals page in real Chromium at 390, 768 and 1280 px in both colour schemes: the list with a card of every kind
// open, a proposal whose check is gone, a failed one, the status select, one proposal by address, and the rail with its
// count. In each the page and its panes do not scroll sideways, no control stands outside the window, and the cut text stays inside its box.
import { http, HttpResponse } from "msw";
import type { Page } from "@playwright/test";
import { makeProposal } from "../mocks/fixtures/proposals";
import { expect, showInHead, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const LONG_NAME = `Example check with a very long name that cannot fit one line at any width of this suite ${"and on and on ".repeat(6)}end`;

/** What stands outside the window inside the main part (a box that scrolls inside itself, like a code view, holds what it clips), (cut text gets its tooltip from the kit's TrimTips). */
async function stray(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("main *")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !el.checkVisibility()) continue;
      // text that scrolls inside its own box (a code view) is not outside the window: its box is
      let clipped = false;
      for (let up = el.parentElement; up && !up.matches(".fd-pane-scroll, main"); up = up.parentElement) {
        const x = getComputedStyle(up).overflowX;
        if (x === "auto" || x === "scroll" || x === "hidden" || x === "clip") clipped = true;
      }
      if (clipped) continue;
      const name = `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60);
      if (r.right > window.innerWidth + 1 || r.left < -1) out.push(`${name} stands outside the window (${Math.round(r.left)}..${Math.round(r.right)})`);
    }
    return out;
  });
}

/** The status select: on a phone and a tablet the head's filters fold behind one button, which is opened first. */
const statusSelect = (page: Page) => showInHead(page.getByRole("combobox", { name: "Status" }));

const settle = async (page: Page) => {
  await page.evaluate(() => document.fonts.ready);
  expect(await stray(page)).toEqual([]);
  await expectNoSidewaysScroll(page);
};

test.describe("Proposals", () => {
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

  test("the waiting proposals, one card of each kind open", async ({ page }) => {
    await page.goto("/#/proposals");
    await expect(page.getByRole("button", { name: /better script: Disk space/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /switch off: Clock drift/ })).toBeVisible();
    await settle(page);
  });

  test("every status: the failed card shows its error and nothing sticks out", async ({ page }) => {
    await page.goto("/#/proposals?status=all");
    await expect(page.getByText("script: the shebang line is missing")).not.toBeVisible();
    await page.getByRole("button", { name: /better script: Disk space/ }).last().click();
    await expect(page.getByText("script: the shebang line is missing")).toBeVisible();
    await settle(page);
  });

  test("the status select lists the five filters", async ({ page }) => {
    await page.goto("/#/proposals");
    const select = await statusSelect(page);
    await expect(select.locator("option")).toHaveText(["pending", "approved", "rejected", "failed", "all"]);
    await select.selectOption("failed");
    await expect(page).toHaveURL(/status=failed/);
    await settle(page);
  });

  test("from 1024px the status filter is the filter bar under the title, at the start of the page's block, inside the cards' width", async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 1024, "below 1024px the filters fold behind one button");
    await page.goto("/#/proposals");
    const title = await page.getByRole("heading", { level: 1 }).boundingBox();
    const select = await page.getByRole("combobox", { name: "Status" }).boundingBox();
    const card = await page.locator("main .fd-card").first().boundingBox();
    expect(title && select && card).toBeTruthy();
    // the head's tools are a row of their own under the title, on every page (src/kit/README.md, "Toolbar")
    expect(select!.y, "the select on the row under the title").toBeGreaterThanOrEqual(title!.y + title!.height - 1);
    expect(Math.abs(select!.x - card!.x), "the filter bar starts where the cards start").toBeLessThanOrEqual(1);
    expect(select!.x + select!.width, "the select inside the cards' width").toBeLessThanOrEqual(card!.x + card!.width + 1);
    await settle(page);
  });

  test("a pending proposal whose check was deleted offers only reject", async ({ page, network }) => {
    network.use(http.get("/api/proposals", () => HttpResponse.json({ proposals: [makeProposal({ id: 9, check_deleted: true, job_name: LONG_NAME })] })));
    await page.goto("/#/proposals");
    await expect(page.getByText(/can only be rejected/)).toBeVisible();
    await expect(page.getByRole("button", { name: "reject" })).toBeVisible();
    await expect(page.getByRole("button", { name: "approve" })).toHaveCount(0);
    await settle(page);
  });

  test("a very long check name in a card head is cut inside its box", async ({ page, network }) => {
    network.use(http.get("/api/proposals", () => HttpResponse.json({ proposals: [makeProposal({ id: 9, job_name: LONG_NAME })] })));
    await page.goto("/#/proposals");
    await expect(page.getByRole("button", { name: /better script/ })).toBeVisible();
    await settle(page);
  });

  test("one proposal by address opens its card and links back to the list", async ({ page }) => {
    await page.goto("/#/proposals/2");
    await expect(page.getByRole("heading", { level: 1 }).first()).toContainText("Proposal #2");
    await expect(page.getByText("Nothing watches the nightly backup")).toBeVisible();
    await expect(page.getByRole("link", { name: /all proposals/ })).toHaveAttribute("href", "#/proposals");
    await settle(page);
  });

  test("an unknown proposal says so", async ({ page }) => {
    await page.goto("/#/proposals/999");
    await expect(page.getByText(/not found/i)).toBeVisible();
    await settle(page);
  });
});

test.describe("Proposal card head", () => {
  test("in a card under 40rem the buttons share the title's line and the status and the time the line under it", async ({ page }) => {
    await page.goto("/#/proposals");
    await expect(page.getByRole("button", { name: /better script: Disk space/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const heads = await page.locator(".fd-card").evaluateAll((cards) =>
      cards
        .filter((card) => card.getBoundingClientRect().width < 640 && card.querySelector(":scope > .fd-card-head > .fd-card-aside"))
        .map((card) => {
          const box = (sel: string) => {
            const el = card.querySelector(`:scope > .fd-card-head ${sel}`)!;
            const r = el.getBoundingClientRect();
            // where its content starts
            return { top: r.top, bottom: r.bottom, left: r.left + parseFloat(getComputedStyle(el).paddingLeft) };
          };
          const [title, text, aside, sub, status, meta] = [".fd-card-toggle", ".fd-card-toggle > span", ".fd-card-aside", ".fd-card-sub", ".fd-card-sub .fd-status", ".fd-card-meta"].map(box);
          return { title, text, aside, sub, status, meta };
        }),
    );
    test.skip(heads.length === 0, "no card with buttons is narrower than 40rem at this width");
    for (const { title, text, aside, sub, status, meta } of heads) {
      expect(Math.abs(sub.left - text.left), "the line under the title starts where the title's text starts").toBeLessThanOrEqual(1);
      expect(aside.top, "the buttons start on the title's line").toBeLessThan(title.bottom);
      expect(aside.bottom, "the buttons end on the title's line").toBeGreaterThan(title.top);
      expect(sub.top, "the status and the time are under the title").toBeGreaterThanOrEqual(Math.max(title.bottom, aside.bottom) - 1);
      expect(Math.abs((status.top + status.bottom) / 2 - (meta.top + meta.bottom) / 2), "the status and the time on one line").toBeLessThan(4);
    }
    await settle(page);
  });
});
