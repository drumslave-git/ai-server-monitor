// The states of the check pages that checks.spec.ts measures at every width and checks-shots.fixed.spec.ts photographs:
// each one opens a page and brings it into a state with something open (the AI card with its answer, a test result, a dialog).
import type { Page } from "@playwright/test";
import { centre, expect } from "./fixtures";

export type CheckState = { name: string; run: (page: Page) => Promise<void> };

async function load(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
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
  {
    name: "check-ai-answer",
    run: async (page) => {
      await load(page, "#/jobs/script:disk");
      await page.getByRole("button", { name: "Write with AI", exact: true }).click();
      await page.getByLabel(/^what should change/).fill("also check inodes");
      await page.getByRole("button", { name: "write with AI", exact: true }).click();
      await expect(page.getByText("Difference to the script now")).toBeVisible();
      // the diff and the buttons under it in the middle of the window
      await centre(page.locator(".fd-diff"));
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
      await expect(page.getByText("Difference to the script now")).toBeVisible();
      await centre(page.locator(".fd-diff"));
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
