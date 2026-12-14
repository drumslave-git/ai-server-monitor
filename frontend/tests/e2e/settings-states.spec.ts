// Settings states the layout and read-back specs do not open, in real Chromium at 390, 768 and 1280 px in both colour
// schemes (one Playwright project per width and scheme): the worker model, Jobs, and the main model after a refused save
// (a 422 with a message for the model and one for the timeout). In each the page and its panes do not scroll sideways, no
// control stands outside the window and no text is cut by its box. The disabled Save button also keeps a readable label.
import { http, HttpResponse } from "msw";
import type { Page } from "@playwright/test";
import { llmTestOk, makeSettingsDoc } from "../mocks/fixtures/settings";
import { expect, headAction, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

/** What stands outside the window or is cut by its own box, inside the main part. Empty when the layout holds. */
async function stray(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("main *")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !el.checkVisibility()) continue;
      // a name kept for a screen reader only (clipped to nothing, as .fd-sr) is not on the screen
      let unseen = false;
      for (let a: Element | null = el; a && !unseen; a = a.parentElement) unseen = getComputedStyle(a).clipPath === "inset(50%)";
      if (unseen) continue;
      const name = `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60);
      if (r.right > window.innerWidth + 1 || r.left < -1) out.push(`${name} stands outside the window (${Math.round(r.left)}..${Math.round(r.right)})`);
      const css = getComputedStyle(el);
      const hides = css.overflowX === "hidden" || css.overflowX === "clip";
      if (hides && css.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 1) out.push(`${name} cuts its content (${el.scrollWidth} in ${el.clientWidth})`);
    }
    return out;
  });
}

/** WCAG contrast of the disabled Save button's label on its fill, as the button is drawn (its opacity blends both with the page). */
const saveContrast = (page: Page) =>
  page.getByRole("button", { name: "save" }).evaluate((button) => {
    const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number).slice(0, 4);
    let backdrop: number[] = [0, 0, 0];
    for (let e: Element | null = button.parentElement; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c.length === 3 || (c.length === 4 && c[3] > 0.99)) {
        backdrop = c.slice(0, 3);
        break;
      }
    }
    const css = getComputedStyle(button);
    const alpha = parseFloat(css.opacity);
    const blend = (c: number[]) => c.slice(0, 3).map((v, i) => alpha * v + (1 - alpha) * backdrop[i]);
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [a, b] = [lum(blend(parse(css.color))), lum(blend(parse(css.backgroundColor)))];
    return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), disabled: (button as HTMLButtonElement).disabled, light: matchMedia("(prefers-color-scheme: light)").matches };
  });

test.describe("Settings states", () => {
  test.beforeEach(({ network }) => {
    network.use(
      http.post("/api/settings/test-llm", () => HttpResponse.json(llmTestOk)),
    );
  });

  for (const [name, hash] of [
    ["LLM servers", "#/settings/servers"],
    ["worker model", "#/settings/worker"],
    ["jobs", "#/settings/jobs"],
    ["scripts", "#/settings/scripts"],
  ]) {
    test(`${name}: nothing scrolls sideways, stands outside the window or is cut`, async ({ page }) => {
      await page.goto(`/${hash}`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await stray(page)).toEqual([]);
      await expectNoSidewaysScroll(page);
    });
  }

  test("scripts with secrets: the list of secrets and the masked values stay inside the window, a new row too", async ({ page, network }) => {
    network.use(
      http.get("/api/settings", () =>
        HttpResponse.json(
          makeSettingsDoc((doc) => {
            (doc.values.scripts as Record<string, unknown>).secrets = [
              { name: "EXAMPLE_API_TOKEN_WITH_A_VERY_LONG_NAME_FOR_THE_LAYOUT", value: "********" },
              { name: "EXAMPLE_PASSWORD", value: "********" },
            ];
          }),
        ),
      ),
    );
    await page.goto("/#/settings/scripts");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await page.getByRole("button", { name: "add" }).click();
    await page.evaluate(() => document.fonts.ready);
    expect(await stray(page)).toEqual([]);
    await expectNoSidewaysScroll(page);
  });

  test("a renamed server: the note under its key is shown whole and nothing scrolls sideways", async ({ page }) => {
    await page.goto("/#/settings/servers/gpu");
    const name = page.getByLabel(/^name/).last();
    await name.fill("a-renamed-gpu-server");
    const note = page.getByText("Renamed: the saved key stays with the old name. Type the key again, or the server is saved without one.");
    await expect(note).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await stray(page)).toEqual([]);
    await expectNoSidewaysScroll(page);
  });

  test("the main model after a refused save: both messages are shown whole and nothing scrolls sideways", async ({ page, network }) => {
    network.use(
      http.get("/api/settings", () => HttpResponse.json(makeSettingsDoc())),
      http.put("/api/settings", () =>
        HttpResponse.json(
          { detail: [{ loc: ["decision", "model"], msg: "Ollama refused: no such model", type: "value_error" }, { loc: ["llm", "max_output_tokens"], msg: "not a number", type: "value_error" }] },
          { status: 422 },
        ),
      ),
    );
    await page.goto("/#/settings/llm");
    await page.getByLabel(/^model/).first().selectOption("test-worker");
    await (await headAction(page.getByRole("button", { name: "save" }))).click();
    await expect(page.getByText("Ollama refused: no such model")).toBeVisible();
    expect(await stray(page)).toEqual([]);
    await expectNoSidewaysScroll(page);
  });

  test("the Save button of a form with nothing changed keeps a readable label (4.5 : 1 on the light page, 4 : 1 on the dark)", async ({ page }) => {
    await page.goto("/#/settings/llm");
    await expect(page.getByLabel(/^model/).first()).toBeVisible();
    // (on a phone Save stands in the head's "more actions" menu: it is measured there, as it is drawn)
    await headAction(page.getByRole("button", { name: "save" }));
    const { ratio, disabled, light } = await saveContrast(page);
    expect(disabled, "nothing changed yet").toBe(true);
    expect(ratio, `contrast of the disabled Save label (${light ? "light" : "dark"})`).toBeGreaterThanOrEqual(light ? 4.5 : 4);
  });
});
