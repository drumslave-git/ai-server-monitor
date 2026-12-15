// Every page in its default state and in each of its open states, on each width and scheme of the matrix: the layout
// rules and axe find nothing (ui-check.ts), and each state looks as its picture from the release gate's container does
// (`bash scripts/gate.sh e2e-update` takes the pictures again on purpose). The open states are found on the page: every
// opener ui-check.ts names (a disclosure, a menu, a popover, a summary) that is shown, opened in turn and shut again; a
// dialog has no mark of its own, so the buttons that open one are named here per page.
import type { Locator, Page } from "@playwright/test";
import { headAction, liveStream, test } from "./fixtures";
import { load } from "./layout-support";
import { axeFaults, expect, layoutFaults, OPENERS, openCount, openerName, openLayer, selectOptionFaults, sideScroll } from "./ui-check";

const PAGES: { slug: string; hash: string; dialogs?: RegExp[] }[] = [
  { slug: "dashboard", hash: "#/" },
  { slug: "jobs", hash: "#/jobs" },
  { slug: "check", hash: "#/jobs/script:disk", dialogs: [/^delete$/i] },
  { slug: "rules", hash: "#/rules" },
  { slug: "approvals", hash: "#/approvals" },
  { slug: "proposals", hash: "#/proposals" },
  { slug: "proposal", hash: "#/proposals/2" },
  { slug: "chat", hash: "#/chat" },
  { slug: "mcp", hash: "#/mcp", dialogs: [/^Rename or describe/] },
  { slug: "memory", hash: "#/memory" },
  { slug: "models", hash: "#/models" },
  { slug: "benchmarks", hash: "#/benchmarks" },
  { slug: "llm-calls", hash: "#/logs/llm" },
  { slug: "app-log", hash: "#/logs/app" },
  { slug: "settings", hash: "#/settings" },
];

/** Faults the checks found that are still to be fixed, each with the release or task that fixes it: v0.22.1 at the
 *  desktop and tablet widths, ASM-60 on the phone. The page's check leaves out the findings a case matches (and only those:
 *  anything else on the page still fails it), and each case stands in the report as a test marked fixme. */
const PHONE = /^phone-/;
const WIDE = /^(tablet|desktop|fixed-width)-/;
const KNOWN: { slug: string; fault: RegExp; projects: RegExp; reason: string }[] = [];
for (const [projects, fix] of [[WIDE, "v0.22.1"], [PHONE, "ASM-60"]] as const)
  KNOWN.push(
    { slug: "dashboard", fault: /label-content-name-mismatch: \.fd-btn-primary/, projects, reason: `${fix}: a job's run button (pages/jobs/shared.tsx) is named by an aria-label that leaves out its own text (axe label-content-name-mismatch)` },
    { slug: "models", fault: /cut: .* in tspan reaches \d+px past the (top|foot) of svg/, projects, reason: `${fix}: a label of the model's chart is cut by the chart's edge` },
    { slug: "check", fault: /cut: .* in tspan reaches \d+px past the (top|foot) of svg/, projects, reason: `${fix}: a label of the check's chart is cut by the chart's edge` },
    { slug: "proposals", fault: /cut: .* in div\.cm-gutterElement reaches \d+px past the (top|foot) of div\.cm-gutter/, projects, reason: `${fix}: the last line number of a proposal's script is cut by the editor's gutter` },
  );
const knownFor = (slug: string, project: string) => KNOWN.filter((k) => k.slug === slug && k.projects.test(project));

/** What changes from run to run, left out of the pictures: the rail's gauges, the grids whose cells are stretches of time
 *  counted from now (the dashboard's clock, the app log's levels), clock times, dates, "… ago" and "in …". */
const changing = (page: Page): Locator[] => [
  page.locator(".fd-gauges"),
  page.locator(".fd-clock-lanes"),
  page.locator('[aria-label^="Worst level logged in each stretch"]'),
  page.getByText(/\b\d{1,2}:\d{2}\b/),
  page.getByText(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}\b/),
  page.getByText(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/),
  page.getByText(/\bago\b|^in \d|\bjust now\b/),
];

/** Waits until what moves has stopped: the running animations on the clock that end have ended (one that follows a scroll,
 *  as the page head's, has no end to wait for). */
const still = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.timeline === document.timeline && a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

/** Opens the page and calls `look` in its default state, then in each open state: each shown opener opened in turn (its
 *  layer, a dialog or a popover, passed when it has one) and shut again (Escape, else the opener again, else the page
 *  loaded anew), then each dialog the page names. */
async function eachState(page: Page, hash: string, dialogs: RegExp[], look: (state: string, layer: string | null) => Promise<void>) {
  await liveStream(page);
  await load(page, hash);
  await still(page);
  await look("default", null);
  const base = await openCount(page);
  const openers = page.locator(`:is(${OPENERS}):not(:disabled):not([aria-disabled="true"])`).filter({ visible: true });
  const shut = async (opener: Locator | null) => {
    await page.keyboard.press("Escape");
    if ((await openCount(page)) > base && opener && (await opener.isVisible())) await opener.click();
    if ((await openCount(page)) > base) await load(page, hash);
    await still(page);
  };
  // counted again each time: what an opener shows may hold openers of its own, and what is shut again may leave some out
  for (let i = 0; i < (await openers.count()); i++) {
    const opener = openers.nth(i);
    const name = await openerName(opener);
    await opener.click();
    await expect.poll(() => openCount(page), { message: `the opener ${JSON.stringify(name)} opens something` }).toBeGreaterThan(base);
    await page.waitForLoadState("networkidle");
    await still(page);
    await look(`open-${i + 1}-${slugOf(name)}`, await openLayer(page));
    await shut(opener);
  }
  for (const [i, dialog] of dialogs.entries()) {
    const button = await headAction(page.getByRole("button", { name: dialog }).first());
    await button.click();
    await expect(page.locator("dialog[open]")).toBeVisible();
    await still(page);
    await look(`dialog-${i + 1}-${slugOf(String(dialog.source))}`, "dialog[open]");
    await shut(null);
  }
}

for (const { slug, hash, dialogs = [] } of PAGES) {
  test(`${slug}: nothing overlaps, no text is cut, nothing scrolls sideways, axe finds nothing, open states too`, async ({ page }, info) => {
    test.slow();
    const found: string[] = [];
    let seen = new Set<string>();
    await eachState(page, hash, dialogs, async (state, layer) => {
      const axe = await axeFaults(page, layer);
      const faults = [
        ...(await layoutFaults(page, layer)),
        ...(layer ? [] : await sideScroll(page)),
        ...axe.filter((f) => !seen.has(f)),
        ...(await selectOptionFaults(page, layer)),
      ];
      if (state === "default") {
        seen = new Set(axe);
        // and scrolled to its end: nothing lies under the bottom bar
        await page.evaluate(() => {
          for (const el of [document.scrollingElement, ...document.querySelectorAll("main, .fd-pane-scroll")])
            if (el) el.scrollTop = el.scrollHeight;
        });
        await still(page);
        const atEnd = (await layoutFaults(page, null, true)).filter((f) => !faults.includes(f));
        faults.push(...atEnd.map((f) => `scrolled to the end, ${f}`));
        await page.evaluate(() => {
          for (const el of [document.scrollingElement, ...document.querySelectorAll("main, .fd-pane-scroll")]) if (el) el.scrollTop = 0;
        });
        await still(page);
      }
      found.push(...faults.map((f) => `${state}: ${f}`));
    });
    const known = knownFor(slug, info.project.name);
    expect(found.filter((f) => !known.some((k) => k.fault.test(f)))).toEqual([]);
  });

  for (const k of KNOWN.filter((k) => k.slug === slug))
    test(`${slug}: ${k.reason}`, async ({}, info) => {
      test.skip(!k.projects.test(info.project.name), "a case of the other widths");
      test.fixme(true, k.reason);
    });

  test(`${slug}: each state looks as its picture`, { tag: "@looks" }, async ({ page }) => {
    test.slow();
    await eachState(page, hash, dialogs, async (state) => {
      await expect(page).toHaveScreenshot(`${slug}-${state}.png`, { mask: changing(page), maxDiffPixelRatio: 0.001 });
    });
  });
}
