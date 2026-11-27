import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { server } from "./mocks/server";

// The clock is stopped at the moment the setup file loads, for the module imports (fixtures build their
// times from it) and for every test. "5m ago" for `now - 300` then holds however long a loaded machine
// takes between importing a fixture and rendering the page. Only Date is faked: timers, waitFor and
// userEvent keep running on real time. A test that fakes timers itself replaces this for its own length.
const START = new Date();
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(START);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});

// A call no handler answers is a test failure, not a silent pass-through to the network.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/"); // the address is state now (filters): each test starts on the start page
  server.resetHandlers();
});
afterAll(() => server.close());
