// No dim text on the Chat page (src/kit/README.md, "Type"), at every width and in both colour schemes: the line under the
// conversation's title (its channel, messages and age) is mono 500 in the text colour of a message, and the composer's
// italic placeholder is drawn in IBM Plex Mono's own italic face, not a slant the browser makes of the upright one (which
// drew it thinner and blurred).
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

const colour = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).color);

test.describe("Chat, no dim text", () => {
  test("the line under the conversation's title is mono 500 in a message's colour; the placeholder has a real italic face", async ({ page }) => {
    await page.goto("/#/chat/s-disk");
    const pane = page.getByRole("region", { name: "Conversation", exact: true });
    const meta = pane.locator(".fd-panel-title > .fd-meta").first();
    await expect(meta).toBeVisible();
    await expect(meta).toContainText("message");
    const style = await meta.evaluate((el) => {
      const s = getComputedStyle(el);
      return { weight: s.fontWeight, family: s.fontFamily, opacity: s.opacity };
    });
    expect(style.family).toContain("IBM Plex Mono");
    expect(style.weight, "mono 500, not 400 under the 600 title").toBe("500");
    expect(style.opacity).toBe("1");
    const message = page.locator(".fd-msg-body").first();
    await expect(message).toBeVisible();
    expect(await colour(meta), "the text colour of a message").toBe(await colour(message));

    const composer = page.locator(".fd-composer-text");
    await expect(composer).toHaveAttribute("placeholder", /.+/);
    const placeholder = await composer.evaluate((el) => {
      const s = getComputedStyle(el, "::placeholder");
      return { style: s.fontStyle, family: s.fontFamily, weight: s.fontWeight, colour: s.color, opacity: s.opacity };
    });
    expect(placeholder.style).toBe("italic");
    expect(placeholder.family).toContain("IBM Plex Mono");
    expect(placeholder.opacity).toBe("1");
    expect(placeholder.colour, "the text colour, not a grey").toBe(await colour(composer));
    // the face the browser takes for it: before the italic faces were loaded it fell back to the upright one and slanted it
    const faces = await page.evaluate(async (weight) => {
      const got = await document.fonts.load(`italic ${weight} 15px "IBM Plex Mono"`, "Ask about the server");
      return got.map((f) => ({ family: f.family, style: f.style, status: f.status }));
    }, placeholder.weight);
    expect(faces.length, "a face is found").toBeGreaterThan(0);
    expect(faces.every((f) => f.style === "italic" && f.status === "loaded"), JSON.stringify(faces)).toBe(true);
  });
});
