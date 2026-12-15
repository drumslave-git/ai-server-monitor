// Layout checks in real Chromium against the built app (vite preview). The API is answered by the same
// MSW handlers the Vitest tests use (tests/mocks/handlers), wired in through tests/e2e/fixtures.ts.
// Every spec runs at three widths in both colour schemes: one Playwright project per combination. A spec that sets its
// own window width (*.fixed.spec.ts) would only repeat itself there: it runs in two projects of its own, one per scheme.
// That full matrix runs in CI and in the release gate (`npm run test:e2e`); a local run takes the phone and desktop
// projects and the fixed-width one, dark only (`npm run test:e2e:small`, see package.json).
import { defineConfig, devices } from "@playwright/test";

// The phone is a real mobile profile: Pixel 5 (Android Chrome: touch, mobile user agent, device scale 2.75), its
// viewport cut to the area a page gets on a real phone once the browser bars take their share (393 × 700, from the
// descriptor's 393 × 727). The other two widths are desktop Chrome at a set window size.
const WIDTHS = [
  { name: "phone", device: { ...devices["Pixel 5"], viewport: { width: 393, height: 700 } } },
  { name: "tablet", device: { ...devices["Desktop Chrome"], viewport: { width: 768, height: 1024 } } },
  { name: "desktop", device: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
] as const;
const SCHEMES = ["dark", "light"] as const;

const PORT = 4173;
// The one instant every run stands at: the mocks count their data's times from it (tests/mocks/clock.ts) and every page's
// clock is fixed at it (tests/e2e/fixtures.ts), so a page shows the same times and ages, and the same pictures, every run.
// Set here, before the workers start, so each one has it before it imports the mocks.
process.env.MOCK_NOW ??= String(Date.parse("2026-12-15T12:00:00Z"));
const FIXED = /\.fixed\.spec\.ts$/;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    ...WIDTHS.flatMap(({ name, device }) =>
      SCHEMES.map((colorScheme) => ({
        name: `${name}-${device.viewport.width}-${colorScheme}`,
        testIgnore: FIXED,
        use: { ...device, colorScheme },
      })),
    ),
    ...SCHEMES.map((colorScheme) => ({
      name: `fixed-width-${colorScheme}`,
      testMatch: FIXED,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, colorScheme },
    })),
  ],
  webServer: {
    command: `npx vite build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
