// The check pages with something open (the AI card, its conversation, a test result, a dialog), at every width in both colour
// schemes: the page keeps its width, nothing sticks out of the window, and what is shown stays inside the window.
import { http, HttpResponse } from "msw";
import { authorSession, newSession } from "../mocks/fixtures/chat";
import { expect, test } from "./fixtures";
import { STATES } from "./checks-support";

for (const { name, run } of STATES) {
  test.describe(name, () => {
    test("the page and what is open keep inside the window", async ({ page }) => {
      await run(page);
      const view = page.viewportSize()!;
      const wide = await page.evaluate(() => {
        const main = document.querySelector<HTMLElement>(".fd-main")!;
        return { root: document.documentElement.scrollWidth - window.innerWidth, main: main.scrollWidth - main.clientWidth };
      });
      expect(wide.root, "the page scrolls sideways").toBeLessThanOrEqual(0);
      expect(wide.main, "the main part scrolls sideways").toBeLessThanOrEqual(1);
      const dialog = page.getByRole("dialog");
      if (await dialog.isVisible()) {
        const box = (await dialog.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(view.width);
        expect(box.y + box.height).toBeLessThanOrEqual(view.height);
      }
      // a code editor or a diff never grows wider than its card
      const sticks = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".cm-editor, .cm-mergeView")].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length,
      );
      expect(sticks, "editors wider than the window").toBe(0);
    });
  });
}

for (const name of ["check-test-run", "check-ai-editor"]) {
  test(`${name}: the numbers of the test's result are a table at every width, every value in view`, async ({ page }) => {
    await STATES.find((s) => s.name === name)!.run(page);
    // a table wherever the six fit side by side (their columns share the row); where they do not (a phone) each number's name
    // takes a line over its values, which still share the width in columns under their names in the head (it scrolled
    // sideways there, max out of view beside the panel)
    const table = page.locator("table.fd-table-fit").filter({ has: page.locator("td", { hasText: /\d/ }) }).first();
    await expect(table).toBeVisible();
    await table.scrollIntoViewIfNeeded();
    const got = await table.evaluate((el) => {
      const wrap = el.parentElement!;
      const place = wrap.getBoundingClientRect();
      const narrow = wrap.getAttribute("data-crowded") === "names";
      const heads = [...el.querySelectorAll("thead th")].map((th) => th.getBoundingClientRect());
      const rows = [...el.querySelectorAll("tbody tr")].map((tr) => {
        const cells = [...tr.children].map((td) => td.getBoundingClientRect());
        return {
          display: getComputedStyle(tr).display,
          tops: cells.map((c) => Math.round(c.top)),
          out: cells.filter((c) => c.left < place.left - 1 || c.right > place.right + 1).length,
          sticky: getComputedStyle(tr.children[0]).position,
          // (the row inside its inset: in a panel a phone's row keeps the panel's inset, kit.css)
          name: { bottom: cells[0].bottom, width: cells[0].width, row: tr.getBoundingClientRect().width - parseFloat(getComputedStyle(tr).paddingLeft) - parseFloat(getComputedStyle(tr).paddingRight) },
          under: cells.slice(1).map((c, i) => Math.abs(c.left - heads[i + 1].left) <= 1 && Math.abs(c.width - heads[i + 1].width) <= 1),
          values: cells.slice(1).map((c) => Math.round(c.top)),
        };
      });
      return { narrow, over: wrap.scrollWidth - wrap.clientWidth, rows, corner: heads[0].width };
    });
    expect(got.rows.length).toBeGreaterThan(0);
    expect(got.over, "the numbers never scroll sideways: every value is in view").toBeLessThanOrEqual(1);
    for (const row of got.rows) {
      expect(row.out, "a value stands outside the table's frame").toBe(0);
      if (got.narrow) {
        expect(row.display, "where the six do not fit, a number is its name's line over its values' line").toBe("grid");
        expect(row.name.width, "the number's name has the row's first line").toBeGreaterThanOrEqual(row.name.row - 2);
        for (const top of row.values) expect(top, "the values under the name").toBeGreaterThanOrEqual(Math.round(row.name.bottom) - 1);
        expect(Math.max(...row.values) - Math.min(...row.values), "the values on one line").toBeLessThanOrEqual(1);
        expect(row.under, "each value under its column's name in the head").toEqual([true, true, true, true, true]);
        expect(got.corner, "the head has no row name").toBe(0);
      } else {
        expect(row.display, "a row is a table row, not a stacked block").toBe("table-row");
        expect(Math.max(...row.tops) - Math.min(...row.tops), "the values stand beside the name, on its line").toBeLessThanOrEqual(1);
        expect(row.sticky, "the number's name stands still at the start").toBe("sticky");
      }
    }
  });
}

test.describe("summary", () => {
  test("where the run and the list of runs stand side by side, the list is as tall as its rows, not a frame to the window's foot", async ({ page }) => {
    await STATES.find((s) => s.name === "summary")!.run(page);
    const run = page.getByRole("region", { name: "Run", exact: true });
    const runs = page.getByRole("region", { name: "Runs", exact: true });
    await expect(runs).toBeVisible();
    const a = (await run.boundingBox())!;
    const b = (await runs.boundingBox())!;
    test.skip(Math.abs(a.y - b.y) > 1, "the panes stand under each other at this width");
    // two runs: the pane is its head and its rows, and it starts where the run does
    const empty = await runs.evaluate((el) => el.getBoundingClientRect().height - [...el.children].reduce((h, c) => h + c.getBoundingClientRect().height, 0));
    expect(empty, "the list of runs has no room under its rows").toBeLessThanOrEqual(4);
    expect(b.height, "the list ends well above the run's foot").toBeLessThan(a.height);
  });

  test("every run in the list has a bar of its duration, and the selected run's empty cells show on its row", async ({ page }) => {
    await STATES.find((s) => s.name === "summary")!.run(page);
    // the runs are a table of records, a row a run
    const rows = page.getByRole("region", { name: "Runs", exact: true }).locator("tbody tr");
    await expect(rows.first()).toBeVisible();
    for (const row of await rows.all()) await expect(row.locator(".fd-cell[class*='fd-cell-']").first(), "a run without a filled cell").toBeVisible();
    // the older run, shorter than the longest: its bar has empty cells
    await rows.last().getByRole("link").first().click();
    await expect(rows.last()).toHaveAttribute("aria-selected", "true");
    const colours = await rows.last().evaluate((row) => {
      const empty = row.querySelector(".fd-cell:not([class*='fd-cell-'])");
      return { row: getComputedStyle(row).backgroundColor, empty: empty ? getComputedStyle(empty).backgroundColor : null };
    });
    expect(colours.empty, "the selected run has an empty cell").not.toBeNull();
    expect(colours.empty, "an empty cell in the selected row's own colour").not.toBe(colours.row);
  });
});

test.describe("check-ai-chat", () => {
  test("a long conversation scrolls in its own box, shown at its end, with the composer under it", async ({ page, network }) => {
    // twelve questions and answers before the tested script
    const [first, call, result, answer] = authorSession.messages;
    const [question, reply] = newSession.messages;
    const long = { ...authorSession, messages: [first, ...Array.from({ length: 12 }, () => [question, reply]).flat(), call, result, answer] };
    network.use(http.get("/api/chat/sessions/s-author", () => HttpResponse.json(long)));
    await STATES.find((s) => s.name === "check-ai-chat")!.run(page);
    const box = page.getByRole("region", { name: "Conversation" });
    await expect(box.getByText("The script passes.")).toBeVisible();
    const sizes = await box.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, top: el.scrollTop, window: window.innerHeight }));
    expect(sizes.scroll, "the conversation is longer than its box").toBeGreaterThan(sizes.client);
    expect(sizes.client, "the box is no taller than about two thirds of the window").toBeLessThanOrEqual(Math.ceil(sizes.window * 0.65) + 1);
    expect(sizes.scroll - sizes.top - sizes.client, "the box shows the end of the conversation").toBeLessThanOrEqual(1);
    // the composer stays under the box, in the card
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    // and it reaches the pane's inset at its end, as the conversation does: no prose measure inside the pane
    const ends = await page.getByRole("region", { name: "Write with AI" }).evaluate((pane) => {
      const pad = pane.querySelector(".fd-panel-pad")!;
      const inner = pad.getBoundingClientRect().right - parseFloat(getComputedStyle(pad).paddingRight);
      return { inner, composer: pane.querySelector(".fd-composer-box")!.getBoundingClientRect().right, conversation: pane.querySelector(".fd-scroll")!.getBoundingClientRect().right };
    });
    expect(Math.abs(ends.composer - ends.inner), `the composer ends at ${Math.round(ends.composer)}, the pane's inset at ${Math.round(ends.inner)}`).toBeLessThanOrEqual(1);
    expect(Math.abs(ends.conversation - ends.inner), "the conversation ends at the pane's inset").toBeLessThanOrEqual(1);
    // the check's settings follow under the conversation in the assist column. Beside the script the pane is at most the
    // column's height, so the composer is in view, and the column scrolls to the settings; stacked (a phone, a tablet) the
    // column is as tall as its parts, the pane holds its composer and the page scrolls to the settings
    const column = await page.getByRole("region", { name: "Write with AI" }).evaluate((pane) => {
      const col = pane.parentElement!;
      const settings = [...col.children].find((el) => el.querySelector(":scope > .fd-panel-head h2")?.textContent === "Settings")!;
      return {
        assist: col.classList.contains("fd-col-assist"),
        beside: getComputedStyle(col.parentElement!).flexDirection === "row",
        pane: pane.getBoundingClientRect().bottom,
        composer: pane.querySelector(".fd-composer-box")!.getBoundingClientRect().bottom,
        column: col.getBoundingClientRect().bottom,
        settings: settings.getBoundingClientRect().top,
        scrolls: col.scrollHeight > col.clientHeight + 1,
      };
    });
    expect(column.assist, "Write with AI in the assist column").toBe(true);
    expect(column.pane, "the pane within its column").toBeLessThanOrEqual(column.column + 1);
    expect(column.composer, "the composer within the pane").toBeLessThanOrEqual(column.pane);
    expect(column.settings, "the settings under the conversation").toBeGreaterThanOrEqual(column.pane);
    expect(column.scrolls, column.beside ? "the column scrolls to the settings" : "stacked, the column is as tall as its parts").toBe(column.beside);
  });
});
