// The calls of the Rules page, of a rule's editor and of the rules panel on a check's page. The list and the firings answer
// the filters the server reads (check, rule); a save answers with the rule as the API would store it.
import { http, HttpResponse, type RequestHandler } from "msw";
import { nowSeconds } from "../fixtures/dashboard";
import { firingsList, makeRule, ruleTestAnswerFor, rulesList, type RuleItem } from "../fixtures/rules";
import type { ApiRequest } from "../types";

type RuleCreateBody = ApiRequest<"/api/rules", "post">;
type RuleUpdateBody = ApiRequest<"/api/rules/{rule_id}", "patch">;
type RuleTestBody = ApiRequest<"/api/rules/test", "post">;

const notFound = () => HttpResponse.json({ detail: "Rule not found" }, { status: 404 });

export const rulesHandlers: RequestHandler[] = [
  http.get("/api/rules/firings", ({ request }) => {
    const q = new URL(request.url).searchParams;
    const check = q.get("check");
    const rule = q.get("rule");
    const limit = Number(q.get("limit") ?? 100);
    return HttpResponse.json({
      firings: firingsList()
        .filter((f) => (!check || f.check_slug === check) && (!rule || f.rule_id === Number(rule)))
        .slice(0, limit),
    });
  }),
  // the test answers the form it was sent: its own conditions and actions (a host command added in the form is in it)
  http.post("/api/rules/test", async ({ request }) => HttpResponse.json(ruleTestAnswerFor((await request.json()) as RuleTestBody))),
  http.get("/api/rules", ({ request }) => {
    const check = new URL(request.url).searchParams.get("check");
    return HttpResponse.json({ rules: rulesList().filter((r) => !check || r.check_slug === check) });
  }),
  http.post("/api/rules", async ({ request }) => {
    const body = (await request.json()) as RuleCreateBody;
    const now = nowSeconds();
    return HttpResponse.json(makeRule({ ...body, id: 99, conditions: body.conditions ?? [], created: now, updated: now }), { status: 201 });
  }),
  http.get("/api/rules/:id", ({ params }) => {
    const rule = rulesList().find((r) => r.id === Number(params.id));
    return rule ? HttpResponse.json(rule) : notFound();
  }),
  http.patch("/api/rules/:id", async ({ params, request }) => {
    const rule = rulesList().find((r) => r.id === Number(params.id));
    if (!rule) return notFound();
    const body = (await request.json()) as RuleUpdateBody;
    const changed = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== null)) as Partial<RuleItem>;
    return HttpResponse.json({ ...rule, ...changed, updated: nowSeconds() });
  }),
  http.delete("/api/rules/:id", ({ params }) => (rulesList().some((r) => r.id === Number(params.id)) ? new HttpResponse(null, { status: 204 }) : notFound())),
];
