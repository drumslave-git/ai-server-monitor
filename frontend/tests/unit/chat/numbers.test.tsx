// The conversation's numbers (chat/numbers.tsx): the server and model that made the last answer link to their calls, the thinking
// tokens of the last reply are shown, and the composer's meter writes "ctx —" where the context size is not known.
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONTEXT_WIDEST, ChatNumbers, contextText } from "../../../src/chat/numbers";
import type { AnswerStats, Turn } from "../../../src/chat/thread";
import { answerStats } from "../../mocks/fixtures/chat";

// happy-dom has no layout: a ResizeObserver that reports one size stands in for the browser's
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(target: Element) {
        this.cb([{ target, contentRect: { width: 320, height: 176 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

const answer = (over: Record<string, unknown> = {}): Turn => ({ role: "assistant", text: "ok", tools: [], thinking: [], ts: 1_800_000_000, stats: answerStats(over) as AnswerStats });

describe("the conversation's numbers", () => {
  it("link the server to its calls and the model to the calls of that model on that server", () => {
    render(<ChatNumbers turns={[answer()]} />);
    expect(screen.getByRole("link", { name: "test-server" }).getAttribute("href")).toBe("#/logs/llm?server=test-server");
    expect(screen.getByRole("link", { name: "test-main" }).getAttribute("href")).toBe("#/logs/llm?server=test-server&model=test-main");
  });

  it("write a dash, no link, for a server or model the answer did not record", () => {
    render(<ChatNumbers turns={[answer({ server: null, model: null })]} />);
    expect(screen.queryByRole("link", { name: /test-/ })).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("show the thinking tokens of the last reply when the server reported them", () => {
    const { unmount } = render(<ChatNumbers turns={[answer({ reasoning_tokens: 1234 })]} />);
    expect(screen.getByText("thinking")).toBeInTheDocument();
    expect(screen.getByText("1,234 tokens")).toBeInTheDocument();
    unmount();
    render(<ChatNumbers turns={[answer({ reasoning_tokens: null })]} />);
    expect(screen.queryByText("thinking")).toBeNull();
  });

  it("mark the context estimate and say when the app counted a call's tokens", () => {
    render(<ChatNumbers turns={[answer({ estimated: true })]} />);
    expect(screen.getByText(/the server sent no usage for a call, so the app counted its tokens/)).toBeInTheDocument();
    expect(screen.getByText(/≈ System, tools and history are an estimate/)).toBeInTheDocument();
    const bar = screen.getByRole("figure", { name: "What fills the context" });
    expect(within(bar).getByText(/system/).textContent).toContain("≈");
  });
});

describe("contextText", () => {
  it("writes the percent of the context size, and 'ctx —' without a size or a prompt", () => {
    expect(contextText([answer()]).text).toBe("ctx 37 %"); // 12,000 + 200 of 32,768
    expect(contextText([answer({ context_size: null })])).toEqual({ value: 0, max: 1, text: "ctx —" });
    expect(contextText([answer({ prompt_tokens: null })]).text).toBe("ctx —");
    expect(contextText([]).text).toBe("ctx —");
  });

  it("is never wider than the meter's widest words, a full context's (the meter keeps their room)", () => {
    // the words are drawn in a font of one width a character: as many characters, as wide
    expect(contextText([answer({ prompt_tokens: 32568 })]).text).toBe(CONTEXT_WIDEST); // 32,568 + 200 of 32,768
    for (const prompt of [0, 300, 12000, 32568, 40000]) expect(contextText([answer({ prompt_tokens: prompt })]).text.length).toBeLessThanOrEqual(CONTEXT_WIDEST.length);
    expect(contextText([]).text.length).toBeLessThanOrEqual(CONTEXT_WIDEST.length);
  });
});
