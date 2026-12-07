import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { api, ApiError, type TestStep } from "../../src/api";
import { sseResponse } from "../mocks/fixtures/chat";
import { testStream } from "../mocks/fixtures/settings";
import { server } from "../mocks/server";

/** The request the app sent: method, path, query, JSON body, content type. */
function record(method: "get" | "put" | "post" | "patch" | "delete", path: string, answer: () => Response = () => HttpResponse.json({ ok: true })) {
  const seen: { body: unknown; contentType: string | null; search: string }[] = [];
  server.use(
    http[method](path, async ({ request }) => {
      const text = await request.text();
      seen.push({ body: text ? JSON.parse(text) : undefined, contentType: request.headers.get("content-type"), search: new URL(request.url).search });
      return answer();
    }),
  );
  return seen;
}

describe("api", () => {
  it("get returns the parsed JSON and sends no body", async () => {
    const seen = record("get", "/api/thing", () => HttpResponse.json({ a: 1 }));
    await expect(api.get("/api/thing?x=1")).resolves.toEqual({ a: 1 });
    expect(seen).toEqual([{ body: undefined, contentType: null, search: "?x=1" }]);
  });

  it.each([
    ["put", api.put],
    ["post", api.post],
    ["patch", api.patch],
  ] as const)("%s sends the body as JSON", async (method, call) => {
    const seen = record(method, "/api/thing");
    await call("/api/thing", { name: "x" });
    expect(seen[0].body).toEqual({ name: "x" });
    expect(seen[0].contentType).toBe("application/json");
  });

  it("del resolves to null for an empty answer", async () => {
    server.use(http.delete("/api/thing", () => new HttpResponse(null, { status: 204 })));
    await expect(api.del("/api/thing")).resolves.toBeNull();
  });

  it("an error answer throws an ApiError with the status and the detail text as its message", async () => {
    server.use(http.get("/api/thing", () => HttpResponse.json({ detail: "no such thing" }, { status: 404 })));
    const error = await api.get("/api/thing").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, detail: "no such thing", message: "no such thing" });
  });

  it("a validation error list becomes 'field: message' entries without body/query", async () => {
    server.use(
      http.post("/api/thing", () =>
        HttpResponse.json(
          {
            detail: [
              { loc: ["body", "cron"], msg: "invalid cron" },
              { loc: ["query", "limit"], msg: "too big" },
              { loc: ["body"], msg: "bad body" },
            ],
          },
          { status: 422 },
        ),
      ),
    );
    const error = await api.post("/api/thing", {}).catch((e: unknown) => e as ApiError);
    expect((error as ApiError).message).toBe("cron: invalid cron; limit: too big; bad body");
    expect((error as ApiError).status).toBe(422);
  });

  it("an error answer without a detail falls back to the status", async () => {
    server.use(http.get("/api/thing", () => HttpResponse.json({}, { status: 500 })));
    await expect(api.get("/api/thing")).rejects.toMatchObject({ status: 500, message: "HTTP 500" });
  });

  it("an error answer that is not JSON is reported as a failure, not as an ApiError", async () => {
    server.use(http.get("/api/thing", () => new HttpResponse("<html>bad gateway</html>", { status: 502 })));
    await expect(api.get("/api/thing")).rejects.toBeInstanceOf(SyntaxError);
  });
});

describe("api.test", () => {
  const STEPS: TestStep[] = [
    { t: 0, text: "Connecting" },
    { t: 0.4, text: "Connected" },
  ];

  it("asks for the stream, hears each step in order, and resolves to the result", async () => {
    let accept: string | null = null;
    server.use(
      http.post("/api/settings/test/mcp", ({ request }) => {
        accept = request.headers.get("accept");
        return testStream(STEPS, { done: { ok: true, message: "Connected: 2 tools." } });
      }),
    );
    const heard: TestStep[] = [];
    await expect(api.test("/api/settings/test/mcp", { name: "home" }, (s) => heard.push(s))).resolves.toEqual({ ok: true, message: "Connected: 2 tools." });
    expect(accept).toBe("text/event-stream");
    expect(heard).toEqual(STEPS);
  });

  it("reads events split across the pieces of the stream, and skips keepalive comments", async () => {
    server.use(
      http.post("/api/settings/test/mcp", () =>
        sseResponse([["log", { t: 0, text: "one" }], ["log", { t: 1, text: "two" }], ["done", { ok: true }]], 7),
      ),
    );
    const heard: string[] = [];
    await expect(api.test("/api/settings/test/mcp", {}, (s) => heard.push(s.text))).resolves.toEqual({ ok: true });
    expect(heard).toEqual(["one", "two"]);
  });

  it("a failed test is the ApiError its error answer would be", async () => {
    const detail = [{ loc: ["body", "base_url"], msg: "Value error, no scheme" }];
    server.use(http.post("/api/settings/test-llm", () => testStream(STEPS.slice(0, 1), { failed: { status: 422, detail } })));
    const heard: TestStep[] = [];
    const error = await api.test("/api/settings/test-llm", {}, (s) => heard.push(s)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, message: "base_url: Value error, no scheme" });
    expect(heard).toEqual(STEPS.slice(0, 1));
  });

  it("a plain answer (an error before the test starts) is read as JSON", async () => {
    server.use(http.post("/api/settings/test/nope", () => HttpResponse.json({ detail: "Unknown test: nope" }, { status: 404 })));
    await expect(api.test("/api/settings/test/nope", {}, () => {})).rejects.toMatchObject({ status: 404, message: "Unknown test: nope" });
    server.use(http.post("/api/settings/test/ok", () => HttpResponse.json({ ok: true })));
    await expect(api.test("/api/settings/test/ok", {}, () => {})).resolves.toEqual({ ok: true });
  });

  it("a stream that ends before the result says the connection ended", async () => {
    server.use(http.post("/api/settings/test/mcp", () => sseResponse([["log", { t: 0, text: "Connecting" }]])));
    await expect(api.test("/api/settings/test/mcp", {}, () => {})).rejects.toThrow("The connection to the server ended before the test did.");
  });
});
