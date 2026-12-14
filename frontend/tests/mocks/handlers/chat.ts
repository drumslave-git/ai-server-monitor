import { http, HttpResponse, type RequestHandler } from "msw";
import { answerEvents, authorEvents, capabilitiesYes, explainEvents, pictureSvg, runEvents, sessionDocs, sessionList, sseResponse } from "../fixtures/chat";

export const chatHandlers: RequestHandler[] = [
  // `channel` filters the list on the server (web or telegram), as the backend does
  http.get("/api/chat/sessions", ({ request }) => {
    const channel = new URL(request.url).searchParams.get("channel");
    return HttpResponse.json(channel ? { ...sessionList, items: sessionList.items.filter((s) => s.channel === channel) } : sessionList);
  }),
  http.get("/api/chat/sessions/:id", ({ params }) => {
    const doc = sessionDocs[String(params.id)];
    return doc ? HttpResponse.json(doc) : HttpResponse.json({ detail: "no such conversation" }, { status: 404 });
  }),
  http.delete("/api/chat/sessions/:id", () => new HttpResponse(null, { status: 204 })),
  http.get("/api/chat/capabilities", () => HttpResponse.json(capabilitiesYes)),
  http.get("/api/chat/sessions/:id/attachments/:attachment", ({ params }) =>
    String(params.attachment) === "att-2" || String(params.attachment) === "att-3"
      ? new HttpResponse("line one line two", { headers: { "Content-Type": "text/plain" } })
      : new HttpResponse(pictureSvg(String(params.attachment)), { headers: { "Content-Type": "image/svg+xml" } }),
  ),
  // The answers come as event streams.
  http.post("/api/chat", () => sseResponse(answerEvents())),
  http.post("/api/chat/upload", () => sseResponse(answerEvents())),
  http.post("/api/chat/explain", async ({ request }) => {
    const body = (await request.json()) as { run_id: number; finding: number | null };
    const label = body.finding === null ? "Explain this run" : "Explain this finding";
    return sseResponse(explainEvents(label, `Run ${body.run_id} of Example job: one finding.`));
  }),
  // Write with AI and Fix with AI: the server composes the first message from the request, the check and the run
  http.post("/api/chat/write-check", async ({ request }) => {
    const body = (await request.json()) as { request: string; slug?: string; name?: string };
    const author = { label: `Write with AI: ${body.request}`, source: `What the owner wants:\n${body.request}`, check: body.slug ?? null, name: body.name ?? null };
    return sseResponse(authorEvents(author));
  }),
  http.post("/api/chat/fix-run", async ({ request }) => {
    const body = (await request.json()) as { run_id: number };
    const author = { label: "Fix with AI: Disk of the root volume, run from 2026-12-06 10:00", source: `Run ${body.run_id}: status error`, check: "script:disk", name: "Disk of the root volume" };
    return sseResponse(authorEvents(author));
  }),
  http.post("/api/chat/sessions/:id/run", async ({ request }) => {
    const body = (await request.json()) as { command: string };
    return sseResponse(runEvents(body.command));
  }),
  // The rest of the conversation's own calls, so no page reaches the network with them: a question card answered,
  // an answer asked again (a stream like any answer), and a conversation branched off at an answer (into s-disk).
  http.post("/api/chat/cards/:id/answer", ({ params }) =>
    HttpResponse.json({ id: Number(params.id), call_id: "call-card", session_id: "s-disk", status: "answered", created: 0, questions: [] }),
  ),
  http.post("/api/chat/sessions/:id/messages/:mid/regenerate", () => sseResponse(answerEvents())),
  http.post("/api/chat/sessions/:id/messages/:mid/branch", () => HttpResponse.json({ session_id: "s-disk" })),
];
