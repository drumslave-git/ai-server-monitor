/** The mocks' "now" in milliseconds, which every time in their data is counted from. An e2e run fixes it (MOCK_NOW, set in
 *  playwright.config.ts, the instant its pages' clock stands at too), so a page shows the same data and the same ages on
 *  every run; elsewhere it is the clock's, which a Vitest test's fake timers set. */
export const mockNow = () =>
  typeof process !== "undefined" && process.env.MOCK_NOW ? Number(process.env.MOCK_NOW) : Date.now();
