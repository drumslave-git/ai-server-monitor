// Every page in its default state and in each of its open states, on each width and scheme of the matrix: the layout
// rules and axe find nothing (ui-check.ts), and each state looks as its picture from the release gate's container does
// (`bash scripts/gate.sh e2e-update` takes the pictures again on purpose). The open states are found on the page: every
// opener ui-check.ts names (a disclosure, a menu, a popover, a summary) that is shown, opened in turn and shut again; a
// dialog has no mark of its own, so the buttons that open one are named here per page.
import type { Locator, Page } from "@playwright/test";
import { headAction, liveStream, test } from "./fixtures";
import { load } from "./layout-support";
import { axeFaults, expect, fillFaults, layoutFaults, OPENERS, openCount, openerName, openLayer, scrolledClear, selectOptionFaults, sideScroll } from "./ui-check";

/** A dialog of a page: the name of the button that opens it, or what opens it when that is not a button. */
type DialogOpener = RegExp | { name: string; open: (page: Page) => Promise<void> };

/** Every route of the app, each with the paths it stands for (`route`, the address's path without its query; when left
 *  out, its own path only) and the dialogs it opens. The routes are the pages' own (App.tsx, and each page reads the rest
 *  of the path: Jobs.tsx, Benchmarks.tsx, Memory.tsx, Logs.tsx and so on); "every link has a route here" below fails when
 *  the app links to a path none of these stands for. */
const PAGES: { slug: string; hash: string; route?: RegExp; dialogs?: DialogOpener[] }[] = [
  { slug: "dashboard", hash: "#/", route: /^\/(dashboard)?$/ },
  { slug: "jobs", hash: "#/jobs" },
  { slug: "gallery", hash: "#/jobs?view=gallery" },
  { slug: "gallery-example", hash: "#/jobs?view=gallery&example=disk" },
  { slug: "check-new", hash: "#/jobs/new" },
  { slug: "summary-new", hash: "#/jobs/new/summary" },
  // a check and a summary share their route: the job's kind picks the page
  { slug: "check", hash: "#/jobs/script:disk", route: /^\/jobs\/(?!new$)[^/]+$/, dialogs: [/^delete$/, /^update from gallery$/] },
  { slug: "summary", hash: "#/jobs/daily", route: /^\/jobs\/(?!new$)[^/]+$/ },
  { slug: "summary-edit", hash: "#/jobs/daily/edit", route: /^\/jobs\/(?!new$)[^/]+\/edit$/, dialogs: [/^delete$/] },
  { slug: "check-run", hash: "#/jobs/test:disk/runs/21", route: /^\/jobs\/[^/]+\/runs\/\d+$/ },
  { slug: "summary-run", hash: "#/jobs/daily/runs/31", route: /^\/jobs\/[^/]+\/runs\/\d+$/ },
  { slug: "rules", hash: "#/rules" },
  { slug: "rule-new", hash: "#/rules/new" },
  { slug: "rule", hash: "#/rules/1", route: /^\/rules\/\d+$/, dialogs: [/^delete$/] },
  { slug: "approvals", hash: "#/approvals" },
  { slug: "approval", hash: "#/approvals/41", route: /^\/approvals\/\d+$/ },
  { slug: "proposals", hash: "#/proposals" },
  { slug: "proposal", hash: "#/proposals/2", route: /^\/proposals\/\d+$/ },
  { slug: "chat", hash: "#/chat" },
  { slug: "chat-new", hash: "#/chat/new" },
  { slug: "chat-thread", hash: "#/chat/s-disk", route: /^\/chat\/(?!new$)[^/]+$/ },
  {
    slug: "mcp",
    hash: "#/mcp",
    dialogs: [
      /^Rename or describe/,
      /^sort into domains/,
      {
        name: "new-domain",
        open: (page) => page.getByRole("combobox", { name: /^Move .* to another domain$/ }).first().selectOption({ label: "new domain…" }).then(() => undefined),
      },
    ],
  },
  { slug: "memory", hash: "#/memory" },
  { slug: "memory-note", hash: "#/memory/1", route: /^\/memory\/\d+$/, dialogs: [/^delete$/] },
  { slug: "memory-edit", hash: "#/memory/1/edit", route: /^\/memory\/\d+\/edit$/ },
  { slug: "models", hash: "#/models" },
  { slug: "benchmarks", hash: "#/benchmarks" },
  { slug: "benchmark-new", hash: "#/benchmarks/new" },
  { slug: "benchmark-run", hash: "#/benchmarks/1", route: /^\/benchmarks\/\d+$/, dialogs: [/^delete run$/] },
  // a run that goes: three models, one done, one being judged, one waiting (its tables scrolled sideways with room to spare)
  { slug: "benchmark-run-running", hash: "#/benchmarks/2", route: /^\/benchmarks\/\d+$/ },
  { slug: "benchmark-model", hash: "#/benchmarks/2/21", route: /^\/benchmarks\/\d+\/\d+$/ },
  { slug: "compare", hash: "#/benchmarks/compare" },
  { slug: "compare-results", hash: "#/benchmarks/compare/11,21", route: /^\/benchmarks\/compare\/\d+(,\d+)+$/ },
  { slug: "llm-calls", hash: "#/logs/llm", route: /^\/logs(\/llm)?$/ },
  { slug: "llm-call", hash: "#/logs/llm/1", route: /^\/logs\/llm\/\d+$/ },
  { slug: "llm-calls-for", hash: "#/logs/llm/for/chat/s-disk/t-1", route: /^\/logs\/llm\/for\/[^/]+\/[^/]+(\/[^/]+)?$/ },
  { slug: "app-log", hash: "#/logs/app" },
  // the settings: each section is a page of its own, and an entry of the servers or the MCP servers opens on its card
  { slug: "settings", hash: "#/settings" },
  ...["general", "llm", "servers", "worker", "decision", "chat", "jobs", "scripts", "approvals", "outputs", "mcp", "benchmark", "logs", "storage"].map((s) => ({
    slug: `settings-${s}`,
    hash: `#/settings/${s}`,
  })),
  { slug: "settings-server", hash: "#/settings/servers/gpu", route: /^\/settings\/servers\/[^/]+$/ },
  { slug: "settings-mcp-server", hash: "#/settings/mcp/test-main", route: /^\/settings\/mcp\/[^/]+$/ },
];

/** The path of an address (`#/jobs/test%3Adisk?x=1` → `/jobs/test:disk`), as the app reads it. */
const pathOf = (hash: string) =>
  hash.replace(/^#/, "").split("?")[0].split("/").map((s) => decodeURIComponent(s)).join("/");
const routeOf = (p: (typeof PAGES)[number]) => p.route ?? new RegExp(`^${pathOf(p.hash).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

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

/** Scrolls to its end (or its start) every box of the page that scrolls, found by what it does: the document and each
 *  element whose overflow-y is auto or scroll and whose content is taller than it. */
const scrollEverything = (page: Page, to: "start" | "end") =>
  page.evaluate((to) => {
    const boxes = [
      document.scrollingElement,
      ...[...document.querySelectorAll("*")].filter((el) => {
        const y = getComputedStyle(el).overflowY;
        return (y === "auto" || y === "scroll") && el.scrollHeight > el.clientHeight;
      }),
    ];
    for (const el of boxes) if (el) el.scrollTop = to === "end" ? el.scrollHeight : 0;
  }, to);

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

/** Opens the page and calls `look` in its default state, then in each open state: each shown opener opened in turn (its
 *  layer, a dialog or a popover, passed when it has one) and shut again (Escape, else the opener again, else the page
 *  loaded anew), then each dialog the page names. */
async function eachState(page: Page, hash: string, dialogs: DialogOpener[], look: (state: string, layer: string | null) => Promise<void>,
  /** Told what is wrong with an opener's place once the page scrolled it into view (ui-check.ts `scrolledClear`). */
  reach?: (found: string[]) => void,
) {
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
    // brought to the top of its pane first: the click scrolls an opener out of view only as far as it must, and how far
    // depends on what covered it at that moment, so each state is seen from one place
    if (reach) reach(await scrolledClear(opener));
    await opener.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await opener.click();
    await expect.poll(() => openCount(page), { message: `the opener ${JSON.stringify(name)} opens something` }).toBeGreaterThan(base);
    await page.waitForLoadState("networkidle");
    await still(page);
    await look(`open-${i + 1}-${slugOf(name)}`, await openLayer(page));
    await shut(opener);
  }
  for (const [i, dialog] of dialogs.entries()) {
    if (dialog instanceof RegExp) await (await headAction(page.getByRole("button", { name: dialog }).first())).click();
    else await dialog.open(page);
    await expect(page.locator("dialog[open]")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await still(page);
    await look(`dialog-${i + 1}-${slugOf(dialog instanceof RegExp ? dialog.source : dialog.name)}`, "dialog[open]");
    await shut(null);
  }
}

test("every link has a route here, and every route here is its own page's", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1280-dark", "the routes are the same at every width");
  test.slow();
  for (const p of PAGES) expect(pathOf(p.hash), `${p.slug}: its route stands for its own path`).toMatch(routeOf(p));
  const missing = new Set<string>();
  await liveStream(page);
  for (const p of PAGES) {
    await load(page, p.hash);
    const hrefs = await page.locator('a[href^="#/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    for (const path of hrefs.map(pathOf))
      if (!PAGES.some((q) => routeOf(q).test(path))) missing.add(`${path} (linked from ${p.slug})`);
  }
  expect([...missing], "paths the app links to that no entry of PAGES stands for").toEqual([]);
});

for (const { slug, hash, dialogs = [] } of PAGES) {
  test(`${slug}: nothing overlaps, no text is cut, nothing scrolls sideways, axe finds nothing, open states too`, async ({ page }) => {
    test.slow();
    const found: string[] = [];
    let seen = new Set<string>();
    await eachState(page, hash, dialogs, async (state, layer) => {
      const axe = await axeFaults(page, layer);
      const faults = [
        ...(await layoutFaults(page, layer)),
        ...(await fillFaults(page, layer)),
        ...(layer ? [] : await sideScroll(page)),
        ...axe.filter((f) => !seen.has(f)),
        ...(await selectOptionFaults(page, layer)),
      ];
      if (state === "default") {
        seen = new Set(axe);
        // and scrolled to its end: nothing lies under the bottom bar
        await scrollEverything(page, "end");
        await still(page);
        const atEnd = (await layoutFaults(page, null, true)).filter((f) => !faults.includes(f));
        faults.push(...atEnd.map((f) => `scrolled to the end, ${f}`));
        await scrollEverything(page, "start");
        await still(page);
      }
      found.push(...faults.map((f) => `${state}: ${f}`));
    }, (faults) => found.push(...faults.map((f) => `scrolled into view: ${f}`)));
    expect(found).toEqual([]);
  });

  test(`${slug}: each state looks as its picture`, { tag: "@looks" }, async ({ page }) => {
    test.slow();
    await eachState(page, hash, dialogs, async (state) => {
      await expect(page).toHaveScreenshot(`${slug}-${state}.png`, { maxDiffPixelRatio: 0.001 });
    });
  });
}

/** Longer than a browser waits before it shows a hint (interest-delay-start, which the kit leaves at the browser's own). */
const HINT_DELAY_MS = 1000;

/** The hints shown whose control the pointer is not on: a hint shows on hover only, never for the focus (ASM-68). */
const hintsWithoutPointer = async (page: Page) => {
  await page.waitForTimeout(HINT_DELAY_MS);
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".fd-hint:popover-open")]
      .filter((hint) => !document.querySelector(`[interestfor="${hint.id}"]`)?.matches(":hover"))
      .map((hint) => hint.textContent ?? ""),
  );
};

test("a hint shows on hover only: not after a click once the pointer has gone, not for a dialog's focus, not for Tab", async ({ page }) => {
  await liveStream(page);
  await load(page, "#/chat/new");
  const message = page.getByRole("textbox", { name: "Message" });
  // the chat's send, clicked (the focus stays on it), the pointer then away from it
  await message.fill("how full is the disk?");
  await page.getByRole("button", { name: "send" }).click();
  await page.mouse.move(1, 1);
  expect(await hintsWithoutPointer(page), "after the send button was clicked").toEqual([]);
  // the keyboard: Tab from the message onto the composer's buttons
  await message.focus();
  await page.keyboard.press("Tab");
  expect(await hintsWithoutPointer(page), "after Tab").toEqual([]);
  // a dialog that gives the focus to its close button: the conversation's numbers in a sheet (where they are not drawn beside it)
  await load(page, "#/chat/s-disk");
  await page.getByRole("button", { name: /^context used/ }).click();
  await expect(page.locator("dialog[open]").getByRole("button", { name: "close" })).toBeFocused();
  await page.mouse.move(1, 1);
  expect(await hintsWithoutPointer(page), "after the sheet opened").toEqual([]);
});
