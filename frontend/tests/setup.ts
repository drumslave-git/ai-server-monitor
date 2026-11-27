import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./mocks/server";

// A call no handler answers is a test failure, not a silent pass-through to the network.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/"); // the address is state now (filters): each test starts on the start page
  server.resetHandlers();
});
afterAll(() => server.close());
