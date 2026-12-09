// The check page's Workbench (src/kit/README.md, "Layout system"): the script's editor takes the height its column leaves
// beside the assist column (CodeEditor fill), and is as tall as its script where the columns stack; the assist column
// beside it holds Write with AI, as tall as its content, and the check's settings right under it, in view when the page
// opens; where the columns are stacked both stand right after the script, before the numbers and the runs.
import { expect, test } from "./fixtures";
import { box, load, onePageTimeline } from "./layout-support";

const top = async (locator: import("@playwright/test").Locator) => (await box(locator)).y;

for (const [width, height] of [
  [3440, 1440],
  [1920, 1080],
  [1280, 800],
] as const) {
  test.describe(`Check at ${width}`, () => {
    test.use({ viewport: { width, height } });

    test("the editor takes the height of its column, the settings beside it under Write with AI", async ({ page }) => {
      await load(page, "#/jobs/new");
      // the script of a new check is short: its editor runs down to the foot of its column, the test run under it, so the
      // column is no strip of a script over bare ground (at 3440x1440 the form took 439px of a column of 1307)
      const column = await box(page.locator(".fd-cols > .fd-col").first());
      const panel = await box(page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Script", exact: true }) }));
      expect(column.y + column.height - (panel.y + panel.height), "the script's panel down to the column's foot").toBeLessThanOrEqual(2);
      const editor = await box(page.locator(".fd-editor .cm-editor").first());
      const lines = await page.locator(".fd-editor .cm-line").count();
      const line = await box(page.locator(".fd-editor .cm-line").first());
      // (at 1280x800 the column leaves it 120px under its lines, at 3440x1440 some 800)
      expect(editor.height, `taller than its ${lines} lines`).toBeGreaterThan(lines * line.height + 100);
      // its line numbers and its text run to its foot: a click under the last line is in the text
      const parts = await page.locator(".fd-editor .cm-scroller").first().evaluate((el) => {
        const h = (sel: string) => el.querySelector(sel)!.getBoundingClientRect().height;
        return { scroller: el.getBoundingClientRect().height, gutters: h(".cm-gutters"), content: h(".cm-content") };
      });
      expect(parts.scroller, "the scroller fills the editor").toBeGreaterThanOrEqual(editor.height - 4);
      expect(parts.gutters, "the line numbers to the foot").toBeGreaterThanOrEqual(parts.scroller - 1);
      expect(parts.content, "the text to the foot").toBeGreaterThanOrEqual(parts.scroller - 1);
      await page.mouse.click(editor.x + editor.width / 2, editor.y + editor.height - 20);
      await expect(page.locator(".fd-editor .cm-editor").first(), "a click under the last line").toHaveClass(/cm-focused/);
      // the settings stand in the assist column beside the script, right under Write with AI and as wide as it, their top
      // in view when the page opens: no empty column under an idle Write with AI while the settings ran below the window
      const settings = page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Settings", exact: true }) });
      const script = await box(page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Script", exact: true }) }));
      const ai = await box(page.locator(".fd-col-assist > .fd-pane").filter({ has: page.getByRole("heading", { name: "Write with AI" }) }));
      const set = await box(settings);
      expect(set.x, "the settings beside the script").toBeGreaterThanOrEqual(script.x + script.width);
      expect(Math.abs(set.x - ai.x) + Math.abs(set.width - ai.width), "as wide as Write with AI").toBeLessThanOrEqual(2);
      expect(set.y - (ai.y + ai.height), "right under Write with AI").toBeGreaterThanOrEqual(0);
      expect(set.y - (ai.y + ai.height), "right under Write with AI").toBeLessThanOrEqual(24);
      expect(set.y, "in view when the page opens").toBeLessThan(height - 100);
      // its groups under each other, each as wide as the panel's inset (Schedule over Result: a new check has no Inputs)
      const xs = await settings.locator(".fd-form-group-title").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
      expect(new Set(xs).size, "the groups under each other").toBe(1);
      // the page head follows the script's column, not Write with AI's pane in the assist column
      await onePageTimeline(page);
      // a long script is all in sight: the editor has no height cap, its pane scrolls
      await page.locator(".cm-content").first().click();
      await page.keyboard.insertText(Array.from({ length: 80 }, (_, i) => `echo line ${i}`).join("\n"));
      const long = await page.locator(".fd-editor .cm-scroller").first().evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
      expect(long.scroll - long.client, "the script does not scroll inside the editor").toBeLessThanOrEqual(1);
      // as tall as the script now, and the column scrolls
      const col = await page.locator(".fd-cols > .fd-col").first().evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
      expect(col.scroll, "the column scrolls").toBeGreaterThan(col.client);
    });

    // Write with AI is a framed column as any (kit.css, Cols): as tall as its content, its line and the request right under it;
    // stretched to the window's foot the idle pane was a tall empty box between its line and its request
    test("Write with AI is as tall as its content, the request right under its line", async ({ page }) => {
      await load(page, "#/jobs/new");
      const pane = page.locator(".fd-col-assist > .fd-pane").filter({ has: page.getByRole("heading", { name: "Write with AI" }) });
      const p = await box(pane);
      const line = await box(pane.getByText(/^A chat with the main model/));
      const request = await box(page.getByLabel(/^what should the check look at/));
      expect(request.y - (line.y + line.height), "the request right under the line").toBeLessThanOrEqual(80);
      const button = await box(pane.getByRole("button", { name: "write with AI" }));
      expect(p.y + p.height - (button.y + button.height), "no empty room under the button").toBeLessThanOrEqual(40);
    });
  });
}

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`Check at ${width}: Write with AI and the settings come right after the script, before the numbers and the runs`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await load(page, "#/jobs/script:disk");
    await page.getByText("Numbers", { exact: true }).waitFor();
    const script = await box(page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Script", exact: true }) }));
    const ai = await box(page.locator(".fd-pane").filter({ has: page.getByRole("heading", { name: "Write with AI" }) }));
    const numbers = await top(page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Numbers" }) }));
    const runs = await top(page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Runs" }) }));
    expect(ai.y, "after the script").toBeGreaterThanOrEqual(script.y + script.height - 1);
    expect(ai.y, "before the numbers").toBeLessThan(numbers);
    expect(ai.y, "before the runs").toBeLessThan(runs);
    const settings = await box(page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Settings", exact: true }) }));
    expect(settings.y, "the settings after Write with AI").toBeGreaterThanOrEqual(ai.y + ai.height - 1);
    expect(settings.y, "the settings before the numbers").toBeLessThan(numbers);
    // stacked, a column is as tall as its content: the editor is as tall as its script, no box of empty lines
    const editor = await box(page.locator(".fd-editor .cm-editor").first());
    // (its lines as they stand: on a phone a long line wraps and takes two)
    const lines = await page.locator(".fd-editor .cm-line").evaluateAll((all) => all.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0));
    expect(editor.height, `an editor of ${Math.round(lines)}px of lines`).toBeLessThanOrEqual(Math.max(96, lines + 24));
    // the pane is as tall as its content, its button in it and nothing drawn over it: a pane's flex-basis of 0 shrank it to
    // nothing in the stack, and the settings covered its request and its button
    const button = page.getByRole("button", { name: "write with AI" });
    await button.scrollIntoViewIfNeeded();
    const hit = await button.evaluate((b) => {
      const r = b.getBoundingClientRect();
      const pane = b.closest(".fd-pane")!.getBoundingClientRect();
      return { inPane: r.bottom <= pane.bottom + 1, top: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
    });
    expect(hit.inPane, "the button within its pane").toBe(true);
    expect(hit.top, "nothing drawn over the button").toBe(true);
    // stacked, the columns scroll together and the page head follows them, not Write with AI's pane
    if (width > 760) await onePageTimeline(page);
  });
}
