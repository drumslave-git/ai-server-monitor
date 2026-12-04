// The calls the dashboard makes besides /api/status (that one is in shell.ts: the dashboard tests and the
// layout checks that need the summaries' state use `dashboardStatus()` from the dashboard fixtures).
import { http, HttpResponse, type RequestHandler } from "msw";
import { dashboardJobs, dashboardRuns, dashboardTiles } from "../fixtures/dashboard";
import { scriptRuns } from "../fixtures/jobs";

export const dashboardHandlers: RequestHandler[] = [
  http.get("/api/jobs", () => HttpResponse.json(dashboardJobs())),
  // `status` and `trigger` filter the runs on the server, as the backend does
  http.get("/api/jobs/:slug/runs", ({ params, request }) => {
    const q = new URL(request.url).searchParams;
    const slug = String(params.slug);
    const items = (slug === "script:disk" ? scriptRuns() : dashboardRuns(slug).items).filter((r) => (!q.get("status") || r.status === q.get("status")) && (!q.get("trigger") || r.trigger === q.get("trigger")));
    return HttpResponse.json({ items });
  }),
  http.get("/api/checks/tiles", () => HttpResponse.json(dashboardTiles())),
  http.post("/api/jobs/:slug/run", () => HttpResponse.json({ run_id: 99 })),
];
