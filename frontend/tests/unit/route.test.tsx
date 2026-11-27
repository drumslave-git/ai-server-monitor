// The address with a query (`#/logs/llm?status=error`): the parser, the link builder, the filters hook and the search box.
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHash, useSearchBox, useUrlFilters, withQuery } from "../../src/route";

describe("parseHash", () => {
  it("splits the path into decoded segments and reads the query", () => {
    const { path, query } = parseHash("#/jobs/test%3Adisk/runs/7?status=error&trigger=manual");
    expect(path).toEqual(["jobs", "test:disk", "runs", "7"]);
    expect(query.get("status")).toBe("error");
    expect(query.get("trigger")).toBe("manual");
  });

  it("reads a path without a query, an empty hash and a query without a path", () => {
    expect(parseHash("#/mcp")).toMatchObject({ path: ["mcp"] });
    expect(parseHash("#/mcp").query.size).toBe(0);
    expect(parseHash("").path).toEqual([]);
    expect(parseHash("#/?q=a%20b").query.get("q")).toBe("a b");
  });

  it("does not take a question mark inside the query for a second query", () => {
    expect(parseHash("#/logs/app?q=what?&level=error").query.get("q")).toBe("what?");
  });
});

describe("withQuery", () => {
  it("adds the pairs with a value, in order, and encodes them", () => {
    expect(withQuery("#/logs/llm", { status: "error", model: "a b/c" })).toBe("#/logs/llm?status=error&model=a+b%2Fc");
  });

  it("leaves out empty, null and undefined values, and the mark when nothing is left", () => {
    expect(withQuery("#/jobs", { status: "", kind: null, group: undefined })).toBe("#/jobs");
    expect(withQuery("#/jobs", { status: "ok", kind: "" })).toBe("#/jobs?status=ok");
  });

  it("writes a number as text", () => {
    expect(withQuery("#/approvals", { batch: 12 })).toBe("#/approvals?batch=12");
  });
});

describe("useUrlFilters", () => {
  beforeEach(() => {
    location.hash = "#/logs/llm";
  });
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("reads the known names from the address, empty when not set, and ignores the others", () => {
    location.hash = "#/logs/llm?status=error&other=1";
    const { result } = renderHook(() => useUrlFilters(["status", "model"] as const));
    expect(result.current[0]).toEqual({ status: "error", model: "" });
  });

  it("changes the address without a history entry of its own, and keeps the path and the other names", () => {
    location.hash = "#/logs/llm?status=error";
    const before = history.length;
    const { result } = renderHook(() => useUrlFilters(["status", "model"] as const));
    act(() => result.current[1]({ model: "x" }));
    expect(location.hash).toBe("#/logs/llm?status=error&model=x");
    expect(result.current[0]).toEqual({ status: "error", model: "x" });
    expect(history.length).toBe(before);
  });

  it("takes a name out of the address when it is set to an empty value", () => {
    location.hash = "#/logs/llm?status=error&model=x";
    const { result } = renderHook(() => useUrlFilters(["status", "model"] as const));
    act(() => result.current[1]({ status: "" }));
    expect(location.hash).toBe("#/logs/llm?model=x");
    act(() => result.current[1]({ model: "" }));
    expect(location.hash).toBe("#/logs/llm");
  });

  it("follows an address that changes from outside (a link, Back)", () => {
    const { result } = renderHook(() => useUrlFilters(["status"] as const));
    expect(result.current[0].status).toBe("");
    act(() => {
      window.history.replaceState(null, "", "#/logs/llm?status=ok");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(result.current[0].status).toBe("ok");
  });

  it("does nothing when the value is the one it already has", () => {
    location.hash = "#/logs/llm?status=error";
    const { result } = renderHook(() => useUrlFilters(["status"] as const));
    const spy = vi.spyOn(window.history, "replaceState");
    act(() => result.current[1]({ status: "error" }));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("starts at the start page when the address has no hash yet", () => {
    window.history.replaceState(null, "", "/");
    const { result } = renderHook(() => useUrlFilters(["q"] as const));
    act(() => result.current[1]({ q: "disk" }));
    expect(location.hash).toBe("#/?q=disk");
  });
});

describe("useSearchBox", () => {
  function Box({ value, commit }: { value: string; commit: (t: string) => void }) {
    const [text, setText] = useSearchBox(value, commit, 100);
    return <input aria-label="search" value={text} onChange={(e) => setText(e.target.value)} />;
  }

  it("shows what is typed at once and hands it over once after the pause, trimmed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const commit = vi.fn();
    render(<Box value="" commit={commit} />);
    await user.type(screen.getByLabelText("search"), " dis ");
    expect(screen.getByLabelText("search")).toHaveValue(" dis ");
    expect(commit).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(150));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("dis");
    vi.useRealTimers();
  });

  it("shows a value that changed from outside, and does not hand it back", () => {
    vi.useFakeTimers();
    const commit = vi.fn();
    const { rerender } = render(<Box value="" commit={commit} />);
    rerender(<Box value="from the address" commit={commit} />);
    expect(screen.getByLabelText("search")).toHaveValue("from the address");
    act(() => void vi.advanceTimersByTime(500));
    expect(commit).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
