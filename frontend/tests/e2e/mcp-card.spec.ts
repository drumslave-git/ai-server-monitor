// Three details of the MCP card, in real Chromium at the width of each project: a tool's selects show their whole
// chosen value, the card's remove button stays on the title's line, and a test result's "ok" stands beside its words.
import { http, HttpResponse } from "msw";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const TOOLS = [
  { name: "list_things", title: null, description: "List the things.", read_only: true },
  { name: "change_thing", title: null, description: "Change one thing.", read_only: false },
];
const loadTools = () => http.post("/api/settings/test/mcp", () => HttpResponse.json({ ok: true, message: "Connected: 2 tools.", details: { tools: TOOLS } }));

test.describe("MCP card", () => {
  test("every select of the tools picker shows its whole chosen value", async ({ page, network }) => {
    network.use(loadTools());
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-card-focus");
    await card.getByRole("button", { name: "load tools" }).click();
    const selects = card.getByRole("region", { name: "Tools" }).locator("select");
    await expect(selects.first()).toBeVisible();
    expect(await selects.count()).toBeGreaterThanOrEqual(3); // read kind, write kind, write policy
    for (let i = 0; i < (await selects.count()); i++) {
      const select = selects.nth(i);
      await select.scrollIntoViewIfNeeded();
      const m = await select.evaluate((el: HTMLSelectElement) => {
        const cs = getComputedStyle(el);
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = cs.font;
        const arrow = 24; // what a select keeps for its arrow (the allowance TrimTips makes too)
        return {
          text: el.selectedOptions[0].textContent!,
          need: ctx.measureText(el.selectedOptions[0].textContent!).width,
          have: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - arrow,
        };
      });
      expect(m.need, `"${m.text}" is cut`).toBeLessThanOrEqual(m.have);
    }
    await expectNoSidewaysScroll(page);
  });

  test("the card's remove button stays on the line of its title", async ({ page }) => {
    await page.goto("/#/settings/mcp/test-server");
    const head = page.locator(".fd-card-focus > .fd-card-head");
    const title = (await head.locator(".fd-card-toggle").boundingBox())!;
    const button = (await head.getByRole("button", { name: "remove" }).boundingBox())!;
    const box = (await head.boundingBox())!;
    expect(button.y, "the button starts above the end of the title line").toBeLessThan(title.y + title.height);
    expect(button.x + button.width, "inside the head").toBeLessThanOrEqual(box.x + box.width + 1);
    const meta = head.locator(".fd-card-meta");
    await expect(meta).toBeVisible(); // the address is still shown
    const under = (await meta.boundingBox())!.y >= title.y + title.height;
    if (under) {
      // the status and the address share one line under the title, which starts where the title's text starts
      const text = await head.locator(".fd-card-toggle > span").evaluate((el) => el.getBoundingClientRect().x);
      const sub = head.locator(".fd-card-sub");
      const at = await sub.evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft));
      expect(at).toBeCloseTo(text, 0);
      const status = (await sub.locator(".fd-status").boundingBox())!;
      const m = (await meta.boundingBox())!;
      expect(Math.abs(status.y + status.height / 2 - (m.y + m.height / 2)), "the status and the address are on one line").toBeLessThan(4);
      expect(status.x, "the status comes first").toBeLessThan(m.x);
    }
    await expectNoSidewaysScroll(page);
  });

  test("the ok of a test result stands on the line of its words", async ({ page, network }) => {
    network.use(loadTools());
    await page.goto("/#/settings/mcp/test-server");
    const connection = page.locator(".fd-card-focus").getByRole("region", { name: "Connection", exact: true });
    await connection.getByRole("button", { name: "load tools" }).click();
    const words = connection.locator(".fd-testline-text", { hasText: "Connected: 2 tools." });
    await expect(words).toBeVisible();
    const ok = connection.locator(".fd-row", { has: page.locator(".fd-testline-text", { hasText: "Connected: 2 tools." }) }).locator(".fd-status");
    const w = (await words.boundingBox())!;
    const o = (await ok.boundingBox())!;
    expect(w.y, "the words start on the line of the ok").toBeLessThan(o.y + o.height);
    expect(o.x + o.width, "the ok is before the words").toBeLessThanOrEqual(w.x + 1);
  });

  test("the select-all and deselect-all buttons of every part of the picker stand side by side, on the line of its count", async ({ page, network }) => {
    network.use(loadTools());
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-card-focus");
    await card.getByRole("button", { name: "load tools" }).click();
    const tools = card.getByRole("region", { name: "Tools" });
    await expect(tools.locator("select").first()).toBeVisible();
    for (const name of ["tools of this server", "read tools", "write tools"]) {
      const select = (await tools.getByRole("button", { name: `select all ${name}`, exact: true }).boundingBox())!;
      const deselect = (await tools.getByRole("button", { name: `deselect all ${name}`, exact: true }).boundingBox())!;
      expect(Math.abs(select.y - deselect.y), `the buttons for the ${name} stand on one line`).toBeLessThanOrEqual(1);
      const count = (await tools.getByRole("button", { name: `select all ${name}`, exact: true }).evaluate((b) => b.closest(".fd-inline")!.firstElementChild!.getBoundingClientRect().toJSON())) as DOMRect;
      expect(select.y, `the buttons for the ${name} start above the end of the count's line`).toBeLessThan(count.y + count.height);
    }
    await expectNoSidewaysScroll(page);
  });
});
