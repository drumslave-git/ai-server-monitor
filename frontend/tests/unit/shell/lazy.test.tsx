// Each page loads when it is first opened: until its code has arrived the main part says so, and the rail is
// already there. The dashboard's code is held back here until the test lets it through.
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../../../src/App";
import { installFakeEventSource } from "./fake-event-source";

const gate = vi.hoisted(() => {
  let open = () => {};
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open: () => open() };
});

vi.mock("../../../src/pages/Dashboard", async () => {
  await gate.ready;
  return { DashboardPage: () => <div>dashboard page</div> };
});

installFakeEventSource();

afterEach(async () => {
  // Let the requests the shell sent on mount finish before the page is torn down.
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
  location.hash = "";
});

it("says the page is loading until its code has arrived, with the rail already there", async () => {
  location.hash = "";
  render(<App />);
  expect(screen.getByText("Loading…")).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "dashboard" })).toHaveLength(2);
  expect(screen.queryByText("dashboard page")).not.toBeInTheDocument();
  gate.open();
  expect(await screen.findByText("dashboard page")).toBeInTheDocument();
  expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
});
