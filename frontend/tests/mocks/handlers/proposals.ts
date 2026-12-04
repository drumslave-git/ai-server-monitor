// The calls of the Proposals page and of the banner on a check's page. A decision answers with the proposal decided.
import { http, HttpResponse, type RequestHandler } from "msw";
import { proposalsList } from "../fixtures/proposals";

export const proposalsHandlers: RequestHandler[] = [
  http.get("/api/proposals", ({ request }) => {
    const status = new URL(request.url).searchParams.get("status");
    return HttpResponse.json({ proposals: proposalsList().filter((p) => !status || p.status === status) });
  }),
  http.get("/api/proposals/:id", ({ params }) => {
    const proposal = proposalsList().find((p) => p.id === Number(params.id));
    return proposal ? HttpResponse.json(proposal) : HttpResponse.json({ detail: "Proposal not found" }, { status: 404 });
  }),
  http.post("/api/proposals/:id/approve", ({ params }) => {
    const proposal = proposalsList().find((p) => p.id === Number(params.id));
    return proposal ? HttpResponse.json({ ...proposal, status: "approved", decided: 1_800_000_000, decided_by: "web" }) : HttpResponse.json({ detail: "Proposal not found" }, { status: 404 });
  }),
  http.post("/api/proposals/:id/reject", ({ params }) => {
    const proposal = proposalsList().find((p) => p.id === Number(params.id));
    return proposal ? HttpResponse.json({ ...proposal, status: "rejected", decided: 1_800_000_000, decided_by: "web" }) : HttpResponse.json({ detail: "Proposal not found" }, { status: 404 });
  }),
];
