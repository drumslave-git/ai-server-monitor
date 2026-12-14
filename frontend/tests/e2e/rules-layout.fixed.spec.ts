// Rules in real Chromium at the windows the owner uses (src/kit/README.md, "Layout system"): the list and the firings are
// tables that stay inside their place, the check filter is in the page head; a rule's editor has its form beside the test
// (under it where the columns stack), every kind of condition and action fits, the delete dialog opens; a check's page
// has its rules between its numbers and its runs; on a phone Rules is a tab of the bottom bar, in view when it is open.
// Pictures go to the test's output folder, with the dialog and the test result open.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { authorSession } from "../mocks/fixtures/chat";
import { makeFiring, makeRule, rulesList } from "../mocks/fixtures/rules";
import { centre, expect, headAction, liveStream, showInHead, test } from "./fixtures";
import { atLeast, box, load, noSideScroll, panel, typeFloor, widthClass } from "./layout-support";

const SIZES = [
  { name: "3440", width: 3440, height: 1440 },
  { name: "1280", width: 1280, height: 800 },
  { name: "390", width: 390, height: 844 },
];

const scheme = (info: { project: { name: string } }) => (info.project.name.endsWith("light") ? "light" : "dark");
// the shots show the app connected (the rail's lamp green, "live"), as it is in use: the mock's stream ends once it has
// opened, so without the open stream (fixtures liveStream) the rail stood amber or green by the run's timing
test.beforeEach(({ page }) => liveStream(page));
const shot = async (page: Page, label: string, name: string, info: { project: { name: string }; outputPath: (n: string) => string }) => {
  await expect(page.locator('aside.fd-rail [title="Live updates on"]')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: info.outputPath(`${label}-${name}-${scheme(info)}.png`), animations: "disabled" });
};

/** How many lines the text of `target` takes: its pieces' boxes grouped by their tops (a badge's box may stand a few pixels
 *  off its line's text). */
const lines = (target: Locator) =>
  target.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => r.top).sort((a, b) => a - b);
    return tops.filter((t, i) => i === 0 || t - tops[i - 1] > 8).length;
  });

/** The words of a title broken inside themselves (a word on two lines), and whether the title is cut (wider than its box,
 *  or ended by an ellipsis). */
const titleWhole = (target: Locator) =>
  target.evaluate((h1) => {
    const text = h1.firstChild!;
    const broken = [...(text.textContent ?? "").matchAll(/\S+/g)].filter((m) => {
      const range = document.createRange();
      range.setStart(text, m.index!);
      range.setEnd(text, m.index! + m[0].length);
      return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size > 1;
    });
    return { cut: h1.scrollWidth > h1.clientWidth + 1 || getComputedStyle(h1).textOverflow === "ellipsis", broken: broken.map((m) => m[0]) };
  });

/** The page head at a phone: the title whole, wrapping only between its words (cut at its end on one line, a rule's name
 *  read "BATTERY LOW AND DI…" at 390 px: lane 6 review, round 2), the way back and the buttons on its first line, the head
 *  compact (with the meta under it); logged with the title's width and lines. */
async function compactHead(page: Page, what: string, height: number) {
  const head = await box(page.locator("header.fd-head").first());
  const h1 = page.locator(".fd-head h1");
  const title = await box(h1);
  const actions = await box(page.locator(".fd-head-actions"));
  const back = await box(page.locator(".fd-head-back"));
  expect(await titleWhole(h1), `${what}: the title whole, broken only between its words`).toEqual({ cut: false, broken: [] });
  expect(actions.y, `${what}: the buttons beside the title`).toBeLessThan(title.y + title.height);
  expect(back.y, `${what}: the way back on the title's line`).toBeLessThan(title.y + title.height);
  expect(actions.x, `${what}: the buttons after the title`).toBeGreaterThanOrEqual(title.x + title.width - 1);
  console.log(`MEASURE ${what}: head ${head.height}px of ${height}, title ${Math.round(title.width)}px wide on ${await lines(h1)} lines`);
  return head;
}

/** How far each table of the page runs past its place (0: it stays inside). */
const tablesOver = (page: Page) =>
  page.locator("main .fd-table-wrap").evaluateAll((ws) => ws.filter((w) => w.getClientRects().length).map((w) => w.scrollWidth - w.clientWidth));

for (const { name, width, height } of SIZES) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport: { width, height } });

    test("the list: the rules and their firings are tables inside their place", async ({ page }, info) => {
      await load(page, "#/rules");
      const rules = panel(page, "Rules");
      await expect(rules.getByRole("link", { name: "Battery low and discharging" })).toBeVisible();
      await expect(panel(page, "Firings").getByText("4 firings")).toBeVisible();
      if (width > 640) {
        expect(await rules.locator("th").allTextContents()).toEqual(["on", "rule", "check", "last firing", "when", "then"]);
        expect(await panel(page, "Firings").locator("th").allTextContents()).toEqual(["fired", "rule", "check", "run", "status", "actions"]);
      }
      // the rules come first, the firings under them, both as wide as main
      const r = await box(rules);
      const f = await box(panel(page, "Firings"));
      expect(f.y, "the firings under the rules").toBeGreaterThanOrEqual(r.y + r.height);
      expect(Math.abs(f.width - r.width), "as wide as each other").toBeLessThanOrEqual(2);
      for (const over of await tablesOver(page)) expect(over, "the table is inside its place").toBeLessThanOrEqual(1);
      // both tables span their place, their texts taking the rest of the row (no blank right part at 3440), and each action
      // of a firing reads on one line (at 1280 one wrapped over four)
      for (const p of [rules, panel(page, "Firings")]) {
        const wrap = await box(p.locator(".fd-table-wrap"));
        const table = await box(p.locator("table"));
        expect(table.width, "the table spans its place").toBeGreaterThanOrEqual(wrap.width - 1);
        // a row's cells reach the table's end: its last column, or (a row of two lines where the facts do not keep their
        // line beside the texts, kit.css data-crowded="line") the texts across the row under the facts
        if (width > 640) {
          const end = await p.locator("tbody tr").first().evaluate((tr) => Math.max(...[...tr.children].map((td) => td.getBoundingClientRect().right)));
          expect(end, "the row's cells end at the table's end").toBeGreaterThanOrEqual(table.x + table.width - 1);
        }
      }
      // (on a phone a firing is a record of a few lines, and its results wrap inside it)
      if (width > 640)
        for (const result of await panel(page, "Firings").locator("tbody .fd-parts").all())
          expect(await lines(result), `“${await result.textContent()}” on one line`).toBe(1);
      await noSideScroll(page);
      await typeFloor(page);
      await shot(page, "rules", name, info);
    });

    test("a long rule in the list: its conditions and its actions share the rest of the row, each condition on one line", async ({ page, network }, info) => {
      // a long name, seven conditions and five long actions (a script of several lines among them) make the list tight at
      // every size (its cells on one line are wider than its place); left to the table's own sharing, the actions took
      // 1335px at 3440 and the conditions 278px, "and output does not contain" over "“on mains”" (kit.css: two texts in a
      // row share the rest evenly). Where the cells stand on one line, each condition is one line anyway
      const ruleName = "Battery below half while discharging on the upstairs UPS during the night, with the router and the NAS on it";
      const long = makeRule({
        id: 99,
        name: ruleName,
        conditions: [
          { kind: "status", statuses: ["warn", "crit", "error"] },
          { kind: "perf", label: "battery", op: "<", value: 50 },
          { kind: "perf", label: "input_watts", op: "<=", value: 0 },
          { kind: "perf", label: "remaining_minutes", op: "<", value: 30 },
          { kind: "text", source: "summary", op: "contains", text: "discharging" },
          { kind: "text", source: "output", op: "not_contains", text: "on mains" },
          { kind: "text", source: "findings", op: "contains", text: "ups" },
        ],
        actions: [
          { kind: "telegram", text: "{check}: battery at {perf.battery} %, {perf.remaining_minutes} min left, discharging since the last run ({summary})" },
          { kind: "pause_llm" },
          {
            kind: "host_command",
            command:
              "#!/bin/bash\nset -euo pipefail\n# stop what draws power, newest first\nfor c in $(docker ps --format '{{.Names}}' | grep -E '^(plex|jellyfin|tdarr)$'); do\n  docker stop \"$c\"\ndone\njq -r '.findings[]' | logger -t asm-rule",
          },
          { kind: "mcp_call", server: "test-main", tool: "restart_service", arguments: { host: "{check}", service: "nut-monitor" } },
          { kind: "telegram", text: "Stopped the media containers and paused the LLM." },
        ],
        last_firing: makeFiring({ id: 98, rule_id: 99, rule_name: ruleName, status: "failed" }),
      });
      network.use(http.get("/api/rules", () => HttpResponse.json({ rules: [long, ...rulesList()] })));
      await load(page, "#/rules");
      const rules = panel(page, "Rules");
      await expect(rules.getByRole("link", { name: ruleName, exact: true })).toBeVisible();
      for (const over of await tablesOver(page)) expect(over, "the table is inside its place").toBeLessThanOrEqual(1);
      if (width > 640) {
        const row = rules.locator("tbody tr").first();
        const when = row.locator("td").nth(4);
        const then = row.locator("td").nth(5);
        const w = await box(when);
        const t = await box(then);
        const wrap = rules.locator(".fd-table-wrap");
        const tight = (await wrap.getAttribute("data-tight")) !== null;
        const crowded = await wrap.getAttribute("data-crowded");
        console.log(`MEASURE long rule at ${name}: tight ${tight}, crowded ${crowded}, rule ${Math.round((await box(row.locator("td").nth(1))).width)}px, when ${Math.round(w.width)}px, then ${Math.round(t.width)}px`);
        // where the cells wrap and the texts stand side by side, the two are about as wide as each other: the table's own
        // sharing of the two halves leaves a few pixels between them (at 3440 893px and 906px), never the 278px beside
        // 1335px it gave the longer text before
        if (tight && crowded === null) {
          expect(Math.min(w.width, t.width) / Math.max(w.width, t.width), "the conditions about as wide as the actions").toBeGreaterThanOrEqual(0.95);
          // the facts keep their line beside the texts, the name too: measured before IBM Plex had loaded it was held 40px
          // short in one scheme and wrapped (the table measures again once the fonts have loaded)
          await expect.poll(() => lines(rules.getByRole("link", { name: ruleName, exact: true })), { message: "the rule's name on one line" }).toBe(1);
        }
        for (const line of await when.locator("span").all()) expect(await lines(line), `“${await line.textContent()}” on one line`).toBe(1);
      }
      // the host command keeps its lines (kit Code wrap): seven lines of script, each on a line of its own at least, never
      // run together into one paragraph
      const script = rules.locator(".fd-code-wrap").first();
      await expect(script).toContainText("set -euo pipefail");
      expect(await lines(script), "the command's seven lines kept").toBeGreaterThanOrEqual(7);
      await noSideScroll(page);
      await shot(page, "rules-list-long-rule", name, info);
    });

    test("the rules' columns stand at one x in every list of them, and their facts' line spans the row", async ({ page, network }) => {
      // where the rows are two lines (kit.css data-crowded="line"), the rule's name grows (TableColumn grow) and the other
      // facts keep their rooms: the check and the last firing stand where they stood in the other lists (at 1280 the list
      // of one check had them 120px left of the whole list's) and the facts' line reaches the row's end
      const where = async (hash: string) => {
        await load(page, hash);
        const rules = panel(page, "Rules");
        await expect(rules.locator("tbody tr").first()).toBeVisible();
        const wrap = rules.locator(".fd-table-wrap");
        const crowded = await wrap.getAttribute("data-crowded");
        const table = await box(rules.locator("table"));
        const xs = await rules.locator("th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().left)));
        // the cells on the first row's first line: the facts
        const factsEnd = await rules.locator("tbody tr").first().evaluate((tr) => {
          const cells = [...tr.children].map((td) => td.getBoundingClientRect()).filter((r) => r.width > 0);
          const top = Math.min(...cells.map((r) => r.top));
          return Math.max(...cells.filter((r) => r.top - top < 4).map((r) => r.right));
        });
        return { crowded, xs, end: table.x + table.width, factsEnd };
      };
      const all = await where("#/rules");
      const one = await where("#/rules?check=test%3Adisk");
      network.use(
        http.get("/api/rules", () =>
          HttpResponse.json({ rules: [makeRule({ id: 98, name: "Battery below half while discharging on the upstairs UPS during the night" }), ...rulesList()] }),
        ),
      );
      const long = await where("#/rules");
      console.log(`MEASURE columns at ${name}: crowded ${all.crowded}/${one.crowded}/${long.crowded}, x ${all.xs.join(",")} | ${one.xs.join(",")} | ${long.xs.join(",")}`);
      if (width === 1280) {
        for (const l of [all, one, long]) {
          expect(l.crowded, "two lines a row at 1280").toBe("line");
          expect(l.factsEnd, "the facts' line reaches the row's end").toBeGreaterThanOrEqual(l.end - 1);
        }
        // on, rule: at the start; check, last firing: at one x in every list (when and then are the line under them)
        for (const l of [one, long])
          for (const i of [0, 1, 2, 3]) expect(Math.abs(l.xs[i] - all.xs[i]), `column ${i} at the whole list's x`).toBeLessThanOrEqual(1);
      }
    });

    test("the list of one check: its filter is in the page head", async ({ page }, info) => {
      await load(page, "#/rules?check=test%3Adisk");
      const chip = await showInHead(page.getByRole("button", { name: "Clear the check filter" }));
      expect(await chip.evaluate((el) => Boolean(el.closest("header.fd-head")))).toBe(true);
      await expect(panel(page, "Rules").getByText("2 rules")).toBeVisible();
      await noSideScroll(page);
      await shot(page, "rules-check-filter", name, info);
    });

    test("a rule's editor: the form beside the test, the test's result, the delete dialog", async ({ page }, info) => {
      await load(page, "#/rules/1");
      await expect(page.getByRole("heading", { level: 1, name: "Battery low and discharging" })).toBeVisible();
      const form = await box(panel(page, "Rule"));
      const tester = page.getByRole("region", { name: "Test", exact: true });
      const t = await box(tester);
      // the test is a table: beside the form only where main is XL (Cols from="xl"), else under it at its whole width
      if (atLeast(widthClass(width), "XL")) {
        expect(t.x, "the test beside the form").toBeGreaterThanOrEqual(form.x + form.width);
        expect(Math.abs(t.y - form.y), "its top by the form's").toBeLessThanOrEqual(24);
      } else {
        // stacked: the test right after the form, before the firings (try it, then see what it did)
        expect(t.y, "the test under the form").toBeGreaterThanOrEqual(form.y + form.height);
        expect(Math.abs(t.width - form.width), "the test as wide as the form").toBeLessThanOrEqual(1);
        const firings = await box(panel(page, "Firings"));
        expect(firings.y, "the firings under the test").toBeGreaterThanOrEqual(t.y + t.height);
      }
      if (width <= 640) {
        const head = await compactHead(page, `${name} rule editor`, height);
        // the title's lines and the meta's under them, with the head's padding
        expect(head.height, "the head two lines high at most").toBeLessThanOrEqual(110);
      }
      const run = tester.getByRole("button", { name: "test" });
      await centre(run);
      await run.click();
      await expect(tester.getByText("the rule would fire on this run")).toBeVisible();
      for (const over of await tablesOver(page)) expect(over, "the table is inside its place").toBeLessThanOrEqual(1);
      // the test's results are tables with their column names wherever the page is wider than a phone: under the form at
      // 1280 they have its whole width (beside it at the assist's 384px they stood as sentences)
      if (width > 640)
        for (const head of await tester.locator("thead").all()) expect(await head.evaluate((el) => getComputedStyle(el).display), "a table, not stacked").not.toBe("none");
      // the name takes the most of the rule's line (a rule's name is a sentence): at 3440 it stood in 310px beside a bare row
      const nameBox = await box(page.getByRole("textbox", { name: "name" }));
      const checkBox = await box(page.getByRole("combobox", { name: /^check/ }));
      if (Math.abs(nameBox.y - checkBox.y) <= 1) {
        expect(nameBox.width, "the name wider than the check").toBeGreaterThan(checkBox.width);
        expect(nameBox.width, "the name takes the most of the card").toBeGreaterThanOrEqual(0.4 * form.width);
      }
      await noSideScroll(page);
      await typeFloor(page);
      await shot(page, "rule-editor", name, info);
      await centre(tester.getByText("the rule would fire on this run"));
      await shot(page, "rule-tested", name, info);

      await (await headAction(page.getByRole("button", { name: "delete" }))).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Delete the rule Battery low and discharging?");
      const d = await box(dialog);
      expect(d.x, "the dialog inside the window").toBeGreaterThanOrEqual(0);
      expect(d.x + d.width, "the dialog inside the window").toBeLessThanOrEqual(width);
      // the title fills each line before it wraps: the first word of a line would not have fitted on the line before it
      // (at 390 a balanced wrap broke it at 215 of 330px)
      const wraps = await dialog.locator("h2").evaluate((h2) => {
        const text = h2.firstChild!;
        const words: { top: number; left: number; right: number }[] = [];
        const re = /\S+/g;
        for (let m = re.exec(text.textContent!); m; m = re.exec(text.textContent!)) {
          const range = document.createRange();
          range.setStart(text, m.index);
          range.setEnd(text, m.index + m[0].length);
          const r = range.getBoundingClientRect();
          words.push({ top: r.top, left: r.left, right: r.right });
        }
        // a space as wide as the one between the first two words (on one line)
        const space = words.length > 1 && Math.abs(words[1].top - words[0].top) <= 4 ? words[1].left - words[0].right : 0;
        // the end of the title's line: its box less its padding
        const end = h2.getBoundingClientRect().right - parseFloat(getComputedStyle(h2).paddingRight);
        return words.flatMap((w, i) => (i > 0 && w.top - words[i - 1].top > 4 ? [words[i - 1].right + space + (w.right - w.left) - end] : []));
      });
      for (const over of wraps) expect(over, "the word after a wrap would have run past the title's end").toBeGreaterThan(0);
      await shot(page, "rule-delete", name, info);
    });

    test("a new rule takes every kind of condition and action, each inside the form", async ({ page }, info) => {
      await load(page, "#/rules/new?check=test%3Adisk");
      await expect(page.getByRole("heading", { level: 1, name: "New rule" })).toBeVisible();
      const when = panel(page, "When");
      // each button is brought wholly into view first: a click Playwright aims while the page head compacts lands under it
      const add = async (button: Locator) => {
        await centre(button);
        await button.click();
      };
      for (const kind of ["status", "number", "text"]) await add(when.getByRole("button", { name: kind, exact: true }));
      const then = panel(page, "Then");
      for (const kind of ["pause the LLM", "host command", "MCP tool call"]) await add(then.getByRole("button", { name: kind, exact: true }));
      await expect(then.getByRole("combobox", { name: /^MCP server/ }).locator("option", { hasText: "test-main" })).toBeAttached();
      await then.getByRole("combobox", { name: /^MCP server/ }).selectOption("test-main");
      await then.getByRole("combobox", { name: /^tool/ }).selectOption("restart_service");
      // every field inside its panel: nothing runs past the form's right edge
      for (const p of [when, then]) {
        const outer = await box(p);
        const right = await p.locator("input, select, textarea, button, .fd-editor").evaluateAll((els) => Math.max(...els.filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().right)));
        expect(right, "every field inside its panel").toBeLessThanOrEqual(outer.x + outer.width + 1);
      }
      // a line's fields stand next to each other from its start, one gap apart, and fill it up to remove, which is level
      // with their controls; the value's error stands under the value, the field it is about (README: the entries of a
      // short list). An action that is filled in is one field, remove at the end of its name's line (Field aside) and what
      // is filled in under it at the field's whole width. On a phone the fields wrap and remove ends the value's line
      // a line just added is empty, not wrong: its errors show from the first save or test on (here a test, which keeps the
      // page), each under its own fields
      await expect(when.getByText("a number", { exact: true })).toHaveCount(0);
      await expect(then.getByText("a command", { exact: true })).toHaveCount(0);
      await centre(when.getByRole("textbox", { name: /^number/ }));
      await shot(page, "rule-new-untouched", name, info);
      // the fields the browser checks itself are filled, as a save or a test wants them first (it marks an empty one at
      // its field); the value is no number and the command is empty, which the form's own errors say
      await when.getByRole("textbox", { name: /^number/ }).fill("battery");
      await when.getByRole("textbox", { name: /^value/ }).fill("half");
      await when.getByRole("textbox", { name: /^text/ }).fill("discharging");
      await then.getByRole("textbox", { name: /^Telegram message/ }).fill("{check}: battery at {perf.battery} %");
      const run = page.getByRole("region", { name: "Test", exact: true }).getByRole("button", { name: "test" });
      await centre(run);
      await run.click();
      await expect(when.getByText("a number", { exact: true })).toBeVisible();
      await expect(then.getByText("a command", { exact: true })).toBeVisible();
      const number = await box(when.getByRole("textbox", { name: /^number/ }));
      const op = await box(when.getByRole("combobox", { name: /^is/ }));
      const value = await box(when.getByRole("textbox", { name: /^value/ }));
      const error = await box(when.getByText("a number", { exact: true }));
      const remove = await box(when.getByRole("button", { name: "remove the number condition" }));
      // with its field: under the value, where the value starts, never under the number's label or remove alone (at 1280 it
      // stood under the label, at 390 under remove)
      expect(Math.abs(error.x - value.x), "the error starts where the value starts").toBeLessThanOrEqual(1);
      expect(error.y, "the error under the value").toBeGreaterThanOrEqual(value.y + value.height);
      expect(remove.x, "remove after the value").toBeGreaterThanOrEqual(value.x + value.width);
      expect(Math.abs(remove.y + remove.height - (value.y + value.height)), "remove level with the value").toBeLessThanOrEqual(1);
      // the controls of the line level with each other, the error under the value only lengthening its field
      expect(Math.abs(op.y - number.y), "is level with the number").toBeLessThanOrEqual(1);
      // remove ends the line at every width, as on the other lines (on a phone the value fills the row it wrapped to)
      const line = await box(when.getByRole("button", { name: "remove the status condition" }));
      expect(Math.abs(remove.x + remove.width - (line.x + line.width)), "remove at the line's end, as the status line's").toBeLessThanOrEqual(1);
      if (width > 640) {
        expect(op.x - (number.x + number.width), "is one gap after the number").toBeCloseTo(8, 0);
        expect(value.x - (op.x + op.width), "the value one gap after is").toBeCloseTo(8, 0);
        expect(Math.abs(value.y - number.y), "the value level with the number").toBeLessThanOrEqual(1);
        expect(remove.x - (value.x + value.width), "the fields fill the line up to remove").toBeCloseTo(8, 0);
      } else {
        // a phone: the fields wrap inside their box, the value fills the row it wrapped to, remove ends that row, and the
        // error stands under the value and its remove
        expect(value.y, "the value on a row under the number").toBeGreaterThanOrEqual(number.y + number.height);
        expect(error.y, "the error under the value's row").toBeGreaterThanOrEqual(remove.y + remove.height);
      }
      // the editor's box, not its text area (that one stands right of the line numbers)
      const editor = (name: string) => then.locator(".fd-editor").filter({ has: page.getByRole("textbox", { name, exact: true }) });
      const server = await box(then.getByRole("combobox", { name: /^MCP server/ }));
      const tool = await box(then.getByRole("combobox", { name: /^tool/ }));
      const pause = await box(then.getByRole("button", { name: "remove the pause the LLM action" }));
      // remove on the action's name's line, above what is filled in, its right edge that of the boxes under it and of the
      // pause line's remove (at 390 remove beside a message or a command took a column and left their boxes 255 of 336px;
      // at 3440 it ended 23px past the selects)
      for (const [control, kind] of [
        [then.getByRole("textbox", { name: "Telegram message", exact: true }), "Telegram message"],
        [editor("host command"), "host command"],
        [then.getByRole("combobox", { name: /^tool/ }), "MCP tool call"],
      ] as const) {
        const c = await box(control);
        const end = await box(then.getByRole("button", { name: `remove the ${kind} action` }));
        expect(Math.abs(end.x + end.width - (c.x + c.width)), `the ${kind} box ends where its remove ends`).toBeLessThanOrEqual(1);
        expect(end.y + end.height, `the ${kind} remove on its name's line, above its box`).toBeLessThanOrEqual(c.y + 1);
        expect(Math.abs(end.x + end.width - (pause.x + pause.width)), `the ${kind} remove under the pause line's`).toBeLessThanOrEqual(1);
      }
      // the server and the tool fill their line: side by side where both get a number's measure, else one under the other,
      // each the action's width (at 390 they stopped at 263 of 336px)
      const action = await box(then.locator(".fd-pair").filter({ has: page.getByRole("textbox", { name: "arguments (JSON)", exact: true }) }));
      if (Math.abs(server.y - tool.y) <= 1) {
        expect(Math.abs(tool.x - (server.x + server.width) - 8), "one gap between them").toBeLessThanOrEqual(1);
        expect(Math.abs(tool.width - server.width), "as wide as each other").toBeLessThanOrEqual(1);
        expect(Math.abs(tool.x + tool.width - (action.x + action.width)), "the tool ends where the action does").toBeLessThanOrEqual(1);
      } else {
        expect(tool.y, "the tool under the server").toBeGreaterThanOrEqual(server.y + server.height);
        for (const [b, what] of [[server, "server"], [tool, "tool"]] as const) {
          expect(Math.abs(b.x - action.x), `the ${what} starts where the action does`).toBeLessThanOrEqual(1);
          expect(Math.abs(b.width - action.width), `the ${what} as wide as the action`).toBeLessThanOrEqual(1);
        }
      }
      const args = await box(editor("arguments (JSON)"));
      const schema = await box(editor("input schema of restart_service"));
      expect(Math.abs(args.x - server.x), "the arguments start where the server does").toBeLessThanOrEqual(1);
      if (schema.x > args.x) {
        // beside the arguments where both get a control's measure (FieldPair): under the server and the tool, as high as
        // the arguments' text (the kit editor's least, 6rem, for these two lines), the schema scrolling inside its box: no
        // blank block under a short editor (3440: 70 by 275px)
        expect(Math.abs(schema.y - args.y), "the tool's schema level with its arguments").toBeLessThanOrEqual(1);
        expect(Math.abs(schema.height - args.height), "the arguments as high as the schema").toBeLessThanOrEqual(1);
        expect(args.height, "the pair as high as the arguments' two lines: the editor's least").toBeLessThanOrEqual(16 * 6 + 2 + 1);
        expect(Math.abs(schema.x - tool.x), "the schema under the tool").toBeLessThanOrEqual(1);
        expect(Math.abs(schema.x + schema.width - (tool.x + tool.width)), "the schema ends where the tool does").toBeLessThanOrEqual(1);
        const scrolls = await editor("input schema of restart_service").locator(".cm-scroller").evaluate((el) => el.scrollHeight > el.clientHeight + 1);
        expect(scrolls, "the schema scrolls inside its box").toBe(true);
      } else {
        expect(schema.y, "the tool's schema under its arguments").toBeGreaterThanOrEqual(args.y + args.height);
        for (const [b, what] of [
          [args, "the arguments"],
          [schema, "the schema"],
        ] as const)
          expect(Math.abs(b.x + b.width - (tool.x + tool.width)), `${what} fill the line, to the tool's end`).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
      await typeFloor(page);
      // the conditions in view: at 1280 and 390 adding the actions has scrolled the form to Then
      await centre(when.getByRole("textbox", { name: /^number/ }));
      await shot(page, "rule-new", name, info);
      await centre(then.getByRole("combobox", { name: /^MCP server/ }));
      await shot(page, "rule-new-actions", name, info);
      // the host command's error in view as well (at 390 the MCP call's fields above leave it out of the shot before)
      await centre(then.getByText("a command", { exact: true }));
      await shot(page, "rule-new-command", name, info);
    });

    test("an MCP call's JSON error stands under its arguments, never under the schema", async ({ page }) => {
      await load(page, "#/rules/new?check=test%3Adisk");
      await expect(page.getByRole("heading", { level: 1, name: "New rule" })).toBeVisible();
      const then = panel(page, "Then");
      const add = then.getByRole("button", { name: "MCP tool call", exact: true });
      await centre(add);
      await add.click();
      await expect(then.getByRole("combobox", { name: /^MCP server/ }).locator("option", { hasText: "test-main" })).toBeAttached();
      await then.getByRole("combobox", { name: /^MCP server/ }).selectOption("test-main");
      await then.getByRole("combobox", { name: /^tool/ }).selectOption("restart_service");
      await then.getByRole("textbox", { name: /^Telegram message/ }).fill("{check} restarted");
      const json = then.getByRole("textbox", { name: "arguments (JSON)", exact: true });
      await json.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("[1]");
      const run = page.getByRole("region", { name: "Test", exact: true }).getByRole("button", { name: "test" });
      await centre(run);
      await run.click();
      const bad = then.getByText("a JSON object, such as {}", { exact: true });
      await expect(bad).toBeVisible();
      const editor = (name: string) => then.locator(".fd-editor").filter({ has: page.getByRole("textbox", { name, exact: true }) });
      const args = await box(editor("arguments (JSON)"));
      const schema = await box(editor("input schema of restart_service"));
      const error = await box(bad);
      // with its field: under the arguments, where they start (at 1280 and 390 it stood under the schema stacked under them)
      expect(Math.abs(error.x - args.x), "the error starts where the arguments start").toBeLessThanOrEqual(1);
      expect(error.y, "the error under the arguments").toBeGreaterThanOrEqual(args.y + args.height);
      if (schema.x > args.x) {
        // beside them: the error in the arguments' column under both boxes, which stay as high as each other (it made the
        // arguments' box 20px shorter than the schema's)
        expect(error.x + error.width, "the error in the arguments' column").toBeLessThanOrEqual(schema.x);
        expect(Math.abs(schema.y - args.y), "the boxes level").toBeLessThanOrEqual(1);
        expect(Math.abs(schema.height - args.height), "the arguments' box as high as the schema's").toBeLessThanOrEqual(1);
      } else expect(error.y + error.height, "the error above the schema under the arguments").toBeLessThanOrEqual(schema.y);
      // marked as wrong: the border of an invalid input (the error's colour), and aria-invalid on its text
      await expect(json).toHaveAttribute("aria-invalid", "true");
      const border = await editor("arguments (JSON)").locator(".cm-editor").evaluate((el) => getComputedStyle(el).borderTopColor);
      expect(border, "the arguments' border in the error's colour").toBe(await bad.evaluate((el) => getComputedStyle(el).color));
      await noSideScroll(page);
    });

    test("a check's page has its rules between its numbers and its runs", async ({ page }, info) => {
      await load(page, "#/jobs/test%3Adisk");
      const rules = panel(page, "Rules");
      await expect(rules.getByRole("link", { name: "Battery low and discharging" })).toBeAttached();
      if (width > 640) expect(await rules.locator("th").allTextContents()).toEqual(["rule", "last firing", "when", "then"]);
      const r = await box(rules);
      const runs = await box(panel(page, "Runs"));
      expect(runs.y, "the runs under the rules").toBeGreaterThanOrEqual(r.y + r.height);
      for (const over of await tablesOver(page)) expect(over, "the table is inside its place").toBeLessThanOrEqual(1);
      if (width <= 640) {
        const head = await compactHead(page, `${name} check page`, height);
        expect(head.height, "the head two lines high at most").toBeLessThanOrEqual(110);
      }
      await noSideScroll(page);
      await centre(rules.getByRole("link", { name: "add rule" }));
      await shot(page, "check-rules", name, info);
    });

    test("a rule the chat drafted stands as a row of the Rules table", async ({ page, network }, info) => {
      const [first, call, result, answer] = authorSession.messages;
      const draft = {
        name: "Pause on battery",
        check_slug: "test:disk",
        conditions: [{ kind: "text", source: "summary", op: "contains", text: "on battery" }],
        actions: [{ kind: "pause_llm" }, { kind: "host_command", command: "docker stop plex\ndocker stop jellyfin" }],
      };
      network.use(
        http.get("/api/chat/sessions/s-rule", () =>
          HttpResponse.json({
            ...authorSession,
            id: "s-rule",
            title: "A rule",
            messages: [
              { ...first, content: "pause the LLM when the UPS is on battery", meta: {} },
              { ...call, tool_calls: [{ id: "call-rule", type: "function", function: { name: "rule_draft", arguments: JSON.stringify(draft) } }] },
              { ...result, name: "rule_draft", tool_call_id: "call-rule", content: "the draft is valid", meta: { ok: true } },
              { ...answer, content: "Open it in the rule editor and save it." },
            ],
          }),
        ),
      );
      await page.goto("/#/chat/s-rule");
      const card = panel(page, "Rule draft");
      await expect(card.getByRole("link", { name: "Pause on battery" })).toBeVisible();
      const thead = card.locator("thead");
      const display = () => thead.evaluate((el) => getComputedStyle(el).display);
      const crowded = await card.locator(".fd-table-wrap").getAttribute("data-crowded");
      const then = await box(card.locator("td").filter({ has: page.locator(".fd-code-wrap") }));
      const place = await box(card.locator(".fd-table-wrap"));
      // a table with its column names at every width, never stacked records: its facts fit its place
      expect(await card.locator("th").allTextContents()).toEqual(["rule", "check", "when", "then"]);
      expect(await display(), "a table, not stacked records").not.toBe("none");
      if (place.width >= 640) expect(crowded, "one line, as the Rules list at 3440").toBeNull();
      else {
        // under 640px (the chat's column at 1280, a phone), as the Rules list shows it at 1280: the rule and its check in
        // their columns under their names, what it reads and what it does each across the row under them (its four
        // columns shared 535px at 1280, and the command broke word by word in 117px)
        expect(crowded, "two lines a row").toBe("line");
        expect(then.width, "what it does spans the row").toBeGreaterThanOrEqual(place.width - 2);
        // each text names its column at its start, as a record's one row does
        const named = (cell: Locator) => cell.evaluate((el) => getComputedStyle(el, "::before").content);
        expect(await named(card.locator("td").filter({ has: page.locator(".fd-code-wrap") }))).toBe('"then"');
      }
      await expect(card.getByRole("link", { name: "Disk usage" })).toBeVisible();
      // the command keeps its two lines, as in the Rules list
      expect(await lines(card.locator(".fd-code-wrap"))).toBeGreaterThanOrEqual(2);
      const wrap = await box(card.locator(".fd-table-wrap"));
      const table = await box(card.locator("table"));
      expect(table.width, "the table spans the card").toBeGreaterThanOrEqual(wrap.width - 1);
      expect(table.width, "inside the card").toBeLessThanOrEqual(wrap.width + 1);
      await centre(card);
      await noSideScroll(page);
      await shot(page, "chat-rule-draft", name, info);
    });

    if (width <= 760)
      test("Rules is a tab of the bottom bar, in view and current while it is open", async ({ page }, info) => {
        await load(page, "#/rules");
        const tab = page.locator("nav.fd-bottom").getByRole("link", { name: "rules" });
        await expect(tab).toHaveAttribute("aria-current", "page");
        await expect(tab).toBeInViewport({ ratio: 1 });
        await shot(page, "rules-bottom-bar", name, info);
      });
  });
}
