// Approvals and Proposals in real Chromium at the windows the owner uses (src/kit/README.md, "Layout system"): the audit log is a
// table (its facts in columns, its detail beside them or on a line of its own under them), the approvals waiting for the owner come
// first and the log after them in the same order at every width, both panes scroll inside, its
// filters are in the page head, and the proposals' small tables are tables, not a pair of columns far apart, their facts whole
// (a link that loads its name is measured again). Pictures are taken
// into the test's output folder, with the filters folded open too.
import type { Page } from "@playwright/test";
import { expect, showInHead, test } from "./fixtures";
import { box, load, noSideScroll, twoLineRows } from "./layout-support";

const SIZES = [
  { name: "3440", width: 3440, height: 1440 },
  { name: "1920", width: 1920, height: 1080 },
  { name: "1280", width: 1280, height: 800 },
  { name: "768", width: 768, height: 1024 },
  { name: "390", width: 390, height: 844 },
];

const scheme = (info: { project: { name: string } }) => (info.project.name.endsWith("light") ? "light" : "dark");
const shot = async (page: Page, label: string, name: string, info: { project: { name: string }; outputPath: (n: string) => string }) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: info.outputPath(`${label}-${name}-${scheme(info)}.png`), animations: "disabled" });
};

for (const { name, width, height } of SIZES) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport: { width, height } });

    test("Approvals: the approvals first, the audit log a table after them; filters in the head", async ({ page }, info) => {
      await load(page, "#/approvals");
      const audit = page.locator("#audit-log");
      const approvals = page.locator(".fd-pane").filter({ has: page.getByRole("heading", { name: "Approvals", exact: true }) });
      await expect(audit.getByRole("table")).toBeVisible();
      await expect(approvals).toBeVisible();

      // what waits for the owner comes first, in the same order at every width: the approvals beside the audit log (left) or over
      // it, and in view when the page opens (at 1920 they stood under a log as tall as the window)
      const a = await box(audit);
      const b = await box(approvals);
      expect(b.x < a.x || b.y < a.y, "the approvals are before the audit log").toBe(true);
      // side by side only where main is 2240px wide (XXL), where the log keeps its one-line width beside them
      if (width >= 2560) expect(b.x, "side by side from XXL").toBeLessThan(a.x);
      else expect(b.y + b.height, "under each other under XXL").toBeLessThanOrEqual(a.y + 1);
      const counter = approvals.getByText("Waiting for you");
      await expect(counter).toBeInViewport();

      // the table: 6 columns, the facts that go together sharing one, one line a cell where the log has its one-line width
      // (from 1920 up); narrower each row is two lines, the facts in their columns under their names and the detail under them
      // across the row, and under 640px the rows stack
      expect(await audit.locator("th").allTextContents()).toEqual(["time", "source", "approval · decided by", "status", "action · target", "detail"]);
      const crowded = await audit.locator(".fd-table-wrap").getAttribute("data-crowded");
      if (width >= 1920) expect(crowded, "one line a row").toBeNull();
      else if (width >= 768) await twoLineRows(audit.locator(".fd-table-wrap"));
      if (width >= 1920) {
        // the day and the time of day share a line (the time column holds both), so a row is one line tall: a cell that
        // wrapped would make it taller
        const stamps = await audit.locator("tbody .fd-stamp").evaluateAll((ss) =>
          ss.map((s) => [...s.children].map((c) => Math.round(c.getBoundingClientRect().top))),
        );
        for (const [day, time] of stamps) expect(time, "the time of day beside its day").toBe(day);
        const rows = await audit.locator("tbody tr").evaluateAll((trs) => trs.map((r) => r.getBoundingClientRect().height));
        for (const h of rows) expect(h, `rows stand on one line each (${rows})`).toBeLessThanOrEqual(56);
      }
      // at every width the table stays inside its place: it never scrolls sideways
      const over = await audit.locator(".fd-table-wrap").evaluate((w) => w.scrollWidth - w.clientWidth);
      expect(over, "the table is inside its place").toBeLessThanOrEqual(1);

      // the filters are in the page head (behind the filter button where it folds), not in the panel
      expect(await audit.getByRole("combobox").count()).toBe(0);
      const status = await showInHead(page.getByRole("combobox", { name: "Status" }));
      expect(await status.evaluate((el) => Boolean(el.closest("header.fd-head")))).toBe(true);
      await shot(page, "approvals-filters-open", name, info);
      await noSideScroll(page);
    });

    test("Approvals: pictures of the page", async ({ page }, info) => {
      await load(page, "#/approvals");
      await shot(page, "approvals", name, info);
      await load(page, "#/approvals?batch=41");
      await shot(page, "approvals-batch", name, info);
    });

    test("Proposals: the filter in the head, the small tables read as tables", async ({ page }, info) => {
      await load(page, "#/proposals");
      const cards = page.getByRole("button", { name: /better script|other schedule|new check/ });
      await expect(cards.first()).toBeVisible();
      // a fact whose link loads its name after the table was measured is measured again: "run #41 of daily" read "run…"
      // where the column kept the width of "run #41"
      await expect(page.getByText("run #41 of daily").first()).toBeVisible();
      const cut = () =>
        page.locator("main section.fd-card table").evaluateAll((tables) =>
          tables
            .filter((t) => [...t.querySelectorAll("thead th")].some((th) => th.textContent === "from"))
            .flatMap((t) => [...t.querySelectorAll("tbody td, tbody td *")])
            .filter((e) => e.getBoundingClientRect().width > 0 && e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.textContent),
        );
      await expect.poll(cut, { message: "no fact of a proposal cut short" }).toEqual([]);
      await shot(page, "proposals", name, info);
      const status = await showInHead(page.getByRole("combobox", { name: "Status" }));
      expect(await status.evaluate((el) => Boolean(el.closest("header.fd-head")))).toBe(true);
      await shot(page, "proposals-filters-open", name, info);
      await noSideScroll(page);
    });
  });
}
