// What the page tests of the Jobs section share: rendering `JobsPage` at a route, and recording what a page sends.
import { render } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { AutomationProvider } from "../../../src/automation";
import { JobsPage } from "../../../src/pages/Jobs";
import { server } from "../../mocks/server";

export const renderJobs = (...params: string[]) =>
  render(
    <AutomationProvider>
      <JobsPage params={params} />
    </AutomationProvider>,
  );

export type Seen = { url: URL; body: Record<string, unknown> | undefined };

/** Answers a write to `path` with `answer` and records what the page sent. */
export function capture(method: "post" | "patch" | "delete", path: string, answer: () => Response = () => HttpResponse.json({})) {
  const seen: Seen[] = [];
  server.use(
    http[method](path, async ({ request }) => {
      const text = await request.text();
      seen.push({ url: new URL(request.url), body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined });
      return answer();
    }),
  );
  return seen;
}
