// The states of the check pages that checks.spec.ts measures at every width and checks-shots.fixed.spec.ts photographs:
// each one opens a page and brings it into a state with something open (the AI card, its conversation, a test result, a dialog).
import type { Page } from "@playwright/test";
import { centre, expect } from "./fixtures";

export type CheckState = { name: string; run: (page: Page) => Promise<void> };

async function load(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The check's Write with AI card opened and filled in; send: press its button, which starts the conversation in the card. */
async function writeWithAi(page: Page, send: boolean) {
  await load(page, "#/jobs/script:disk");
  await page.getByRole("button", { name: "Write with AI", exact: true }).click();
  await page.getByLabel(/^what should change/).fill("also check inodes");
  if (send) await page.getByRole("button", { name: "write with AI", exact: true }).click();
}

export const STATES: CheckState[] = [
  { name: "check", run: (page) => load(page, "#/jobs/script:disk") },
  {
    name: "check-test-run",
    run: async (page) => {
      await load(page, "#/jobs/script:disk");
      await page.getByRole("button", { name: "test run" }).click();
      await expect(page.getByText("DISK OK").first()).toBeVisible();
    },
  },
  { name: "check-ai-card", run: (page) => writeWithAi(page, false) },
  {
    name: "check-ai-chat",
    run: async (page) => {
      await writeWithAi(page, true);
      // the conversation with the main model in the card, ended with its answer
      const answer = page.getByRole("region", { name: "Conversation" }).getByText("The script passes.");
      await expect(answer).toBeVisible();
      await centre(answer);
    },
  },
  {
    name: "check-ai-editor",
    run: async (page) => {
      await writeWithAi(page, true);
      // the script the model wrote is in the editor on the same page, with its test's result under it, not saved
      await expect(page.locator(".cm-content").getByText(/DISK OK - 41%/)).toBeVisible();
      const result = page.getByText("41% used, inodes 3%", { exact: true });
      await expect(result).toBeVisible();
      await centre(result);
    },
  },
  {
    name: "check-delete-dialog",
    run: async (page) => {
      await load(page, "#/jobs/script:disk");
      await page.getByRole("button", { name: "delete" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  { name: "check-new", run: (page) => load(page, "#/jobs/new") },
  { name: "check-run-failed", run: (page) => load(page, "#/jobs/script:disk/runs/53") },
  {
    name: "check-run-fix",
    run: async (page) => {
      await load(page, "#/jobs/script:disk/runs/53");
      await page.getByRole("button", { name: "fix with AI", exact: true }).click();
      // the conversation in the run's card, its tested script with the button that opens it in the check's editor
      const open = page.getByRole("button", { name: "open in the editor" });
      await expect(open).toBeVisible();
      await centre(open);
    },
  },
  {
    name: "check-run-fix-opened",
    run: async (page) => {
      await load(page, "#/jobs/script:disk/runs/53");
      await page.getByRole("button", { name: "fix with AI", exact: true }).click();
      await page.getByRole("button", { name: "open in the editor" }).click();
      // the check's page: the fixed script in the editor, the conversation in its Write with AI card
      await expect(page.locator(".cm-content").getByText(/DISK OK - (stored|41%)/)).toBeVisible();
      await expect(page.getByRole("link", { name: "open it there" })).toBeVisible();
    },
  },
  { name: "gallery", run: (page) => load(page, "#/jobs?view=gallery") },
  {
    name: "gallery-open",
    run: async (page) => {
      await load(page, "#/jobs?view=gallery");
      await page.getByRole("button", { name: /Disk space/ }).first().click();
      await expect(page.getByRole("textbox", { name: "Script of Disk space" })).toBeVisible();
    },
  },
  { name: "summary", run: (page) => load(page, "#/jobs/daily") },
  { name: "list", run: (page) => load(page, "#/jobs") },
];
