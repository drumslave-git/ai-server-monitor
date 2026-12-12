// The calls of the Benchmarks page: the setup, the backends with their models, the runs and one model's scenarios.
// Starting a run answers as the API does (a run in flight); stop and delete answer with success.
import { http, HttpResponse, type RequestHandler } from "msw";
import { makeBackends, makeComparison, makeDetail, makeFailedRun, makeRun, makeRunningRun, makeSetup, makeStoredResults } from "../fixtures/benchmarks";

export const benchmarksHandlers: RequestHandler[] = [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeRunningRun(), makeRun(), makeFailedRun()] })),
  http.post("/api/benchmarks/runs", () => HttpResponse.json(makeRunningRun(), { status: 202 })),
  http.post("/api/benchmarks/runs/:id/stop", () => HttpResponse.json(makeRun({ status: "stopped" }))),
  http.delete("/api/benchmarks/runs/:id", () => new HttpResponse(null, { status: 204 })),
  http.get("/api/benchmarks/results", () => HttpResponse.json(makeStoredResults())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDetail())),
  http.get("/api/benchmarks/models/:id/hardware", () => HttpResponse.json({ levels: [] })),
];
