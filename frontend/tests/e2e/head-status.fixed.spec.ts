// A page head's status (a refused save's error) on the button line stands level with the buttons: its text's middle at the
// buttons' middle, at every width where it stands beside them (at 1280 it sat about 4px high, level with the smaller title,
// while the 44px buttons stood lower). A rule's editor and a check's page alike, each with a short name in its head, so the
// error has room beside the title: the head shows the stored name, and the example rule's "Battery low and discharging"
// leaves it none at 768, where it stands under the title (kit.css .fd-head-title). A fixed-width spec: it sets its own
// window sizes, so it runs in the two fixed-width projects (dark and light) only.
import { http, HttpResponse } from "msw";
import { makeRule } from "../mocks/fixtures/rules";
import { expect, test } from "./fixtures";

for (const { width, height } of [
  { width: 3440, height: 1440 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
])
  for (const [what, hash, field] of [
    ["rule", "#/rules/1", "Battery 2"],
    ["check", "#/jobs/test%3Adisk", "Disk 2"],
  ] as const)
    test(`a ${what}'s refused save at ${width} px: its error level with the buttons`, async ({ page, network }) => {
      network.use(
        http.get("/api/rules/1", () => HttpResponse.json(makeRule({ id: 1, name: "Battery" }))),
        http.patch("/api/rules/:id", () => HttpResponse.json({ detail: "database is locked" }, { status: 500 })),
        http.patch("/api/jobs/:slug", () => HttpResponse.json({ detail: "database is locked" }, { status: 500 })),
      );
      await page.setViewportSize({ width, height });
      await page.goto(`/${hash}`);
      const head = page.locator("header.fd-head").first();
      await expect(head.locator("h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      await page.getByRole("textbox", { name: /^name/ }).first().fill(field);
      await head.getByRole("button", { name: "save" }).click();
      const status = head.locator(".fd-head-status");
      await expect(status).toContainText("database is locked");
      const m = await head.evaluate((el) => {
        const shown = [...el.querySelectorAll(".fd-head-acts > .fd-btn, .fd-head-more")].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0);
        const text = document.createRange();
        text.selectNodeContents(el.querySelector(".fd-head-status")!);
        // the text's line: its pieces' boxes (the dot of a status stands a few pixels off its line's text: the text's
        // own boxes are the tallest)
        const boxes = [...text.getClientRects()].filter((b) => b.width > 0 && b.height > 0);
        const tallest = Math.max(...boxes.map((b) => b.height));
        const line = boxes.filter((b) => b.height >= tallest - 0.5);
        const top = Math.min(...line.map((b) => b.top));
        const bottom = Math.max(...line.map((b) => b.bottom));
        return {
          text: (top + bottom) / 2,
          buttons: (Math.min(...shown.map((b) => b.top)) + Math.max(...shown.map((b) => b.bottom))) / 2,
          beside: Math.min(...shown.map((b) => b.top)) < bottom && Math.max(...shown.map((b) => b.bottom)) > top,
        };
      });
      expect(m.beside, "the error on the button line").toBe(true);
      expect(Math.abs(m.text - m.buttons), `the error's middle ${m.text}px, the buttons' ${m.buttons}px`).toBeLessThanOrEqual(1);
    });
