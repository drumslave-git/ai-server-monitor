// The calls the Jobs page makes besides the three the dashboard handlers answer (GET /api/jobs, GET /api/jobs/:slug/runs,
// POST /api/jobs/:slug/run) and GET /api/mcp/tools (handlers/mcp.ts). Saves answer with the job as the API would store it.
import { http, HttpResponse, type RequestHandler } from "msw";
import { makeJob, nowSeconds } from "../fixtures/dashboard";
import { examples, jobsList, perfAnswer, runWithQueue, testResult, type JobCreateBody, type JobUpdateBody } from "../fixtures/jobs";

/** The slug of `/api/jobs/<slug>[/...]` as a server reads it: the path segment decoded once (msw's `params` are decoded
 *  already, and decoding them again would hide a link that encodes the slug twice). */
const slugOf = (request: Request) => decodeURIComponent(new URL(request.url).pathname.split("/")[3]);

export const jobsHandlers: RequestHandler[] = [
  http.get("/api/jobs/runs/:id", ({ params }) => {
    const run = runWithQueue(Number(params.id));
    return run ? HttpResponse.json(run) : HttpResponse.json({ detail: "Run not found" }, { status: 404 });
  }),
  http.get("/api/jobs/:slug", ({ request }) => {
    const job = jobsList().jobs.find((j) => j.slug === slugOf(request));
    return job ? HttpResponse.json(job) : HttpResponse.json({ detail: "Job not found" }, { status: 404 });
  }),
  http.post("/api/jobs/classify-domains", () => HttpResponse.json({ domains: ["docker"] })),
  http.post("/api/jobs", async ({ request }) => {
    const body = (await request.json()) as JobCreateBody;
    const { params: _params, note, prompt, timeout_s: _timeout, ...rest } = body;
    return HttpResponse.json(makeJob({ ...rest, note: note ?? "", prompt: prompt ?? "", notify: body.notify ?? "changed", domains: body.domains ?? [], members: body.members ?? [] }), { status: 201 });
  }),
  http.patch("/api/jobs/:slug", async ({ request }) => {
    const job = jobsList().jobs.find((j) => j.slug === slugOf(request));
    if (!job) return HttpResponse.json({ detail: "Job not found" }, { status: 404 });
    const body = (await request.json()) as JobUpdateBody;
    // a new slug follows the server's rule: one another job has is refused
    if (body.slug && body.slug !== job.slug && jobsList().jobs.some((j) => j.slug === body.slug))
      return HttpResponse.json({ detail: `a job '${body.slug}' exists already` }, { status: 409 });
    const changed = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== null));
    return HttpResponse.json({ ...job, ...changed, updated: nowSeconds() });
  }),
  http.delete("/api/jobs/:slug", () => new HttpResponse(null, { status: 204 })),
  http.get("/api/jobs/:slug/perf", () => HttpResponse.json(perfAnswer())),
  http.get("/api/examples", () => HttpResponse.json(examples())),
  http.post("/api/examples/:slug/add", ({ params }) => HttpResponse.json(makeJob({ slug: `${String(params.slug)}-copy`, name: "A copy" }), { status: 201 })),
  http.post("/api/jobs/:slug/update-from-example", ({ request }) => HttpResponse.json({ ...jobsList().jobs.find((j) => j.slug === slugOf(request)), example_update: false })),
  http.post("/api/checks/test", () => HttpResponse.json(testResult())),
];
