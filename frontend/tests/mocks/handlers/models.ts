// The Models page: its totals answer the period it asks for (a longer period, more calls).
import { http, HttpResponse, type RequestHandler } from "msw";
import { modelStatsOf, type ModelStats } from "../fixtures/models";

export const modelsHandlers: RequestHandler[] = [
  http.get("/api/models/stats", ({ request }) => {
    const period = (new URL(request.url).searchParams.get("period") ?? "24h") as ModelStats["period"];
    return HttpResponse.json(modelStatsOf(period));
  }),
];
