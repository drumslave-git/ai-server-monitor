import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "happy-dom",
    include: ["tests/unit/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
    // Vitest starts one worker per CPU of the machine (24 on the owner's), also in a container that is allowed two CPUs'
    // worth of time: the workers then starve each other, and the tests that are heaviest (hundreds of rows) pass their 5 s
    // timeout. Four workers fill a 2-CPU container; more only help a machine that has the CPUs to spare.
    maxWorkers: 4,
    coverage: {
      provider: "v8",
      // Only the app source counts. Playwright runs do not add to this number.
      include: ["src/**/*.{ts,tsx}"],
      // api-types.ts is generated from the backend's OpenAPI document (npm run gen:api), not written code.
      exclude: ["src/api-types.ts"],
      reporter: ["text-summary", "text"],
      // the numbers are worth seeing when a test fails too
      reportOnFailure: true,
      // the owner's gate (80 % for the frontend as for the backend)
      thresholds: { lines: 80 },
    },
  },
});
