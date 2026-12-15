// The Jobs section: checks (scripts) and summaries. The pages are in ./jobs.
import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, type Job } from "../jobs";
import { ErrorText, Meta } from "../kit";
import { useUrlFilters } from "../route";
import { useNewestRead } from "../ui";
import { CheckPage, NewCheckPage } from "./jobs/Check";
import { GalleryPage } from "./jobs/Gallery";
import { JobList } from "./jobs/List";
import { CheckRunPage } from "./jobs/Run";
import { SummaryEdit, SummaryNew, SummaryPage } from "./jobs/Summary";

/** Routes (params after `#/jobs`):
 *    (none)               list
 *    ?view=gallery        the gallery of examples (`example=<slug>` opens one)
 *    new                  write a check
 *    new/summary          create a summary
 *    <slug>               a check (its editor, numbers and runs) or a summary (its runs, the newest one opened)
 *    <slug>/runs/<id>     a run of it
 *    <slug>/edit          a summary's form (a check is edited on its own page)
 */
export function JobsPage({ params }: { params: string[] }) {
  const [slug, sub, id] = params;
  if (slug === "new") return sub === "summary" ? <SummaryNew /> : <NewCheckPage />;
  if (slug) return <JobRoute slug={slug} sub={sub} id={id} />;
  return <Index />;
}

function Index() {
  const [filters] = useUrlFilters(["view"] as const);
  return filters.view === "gallery" ? <GalleryPage /> : <JobList />;
}

/** The page of one job depends on its kind. */
function JobRoute({ slug, sub, id }: { slug: string; sub?: string; id?: string }) {
  const [kind, setKind] = useState<{ slug: string; kind: Job["kind"] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // a switch of job while a read is under way: neither the kind nor the error of the job left behind lands
  const ask = useNewestRead();
  useEffect(() => {
    setError(null);
    const isNewest = ask();
    api.get<Job>(`/api/jobs/${encodeURIComponent(slug)}`).then(
      (j) => isNewest() && setKind({ slug, kind: j.kind }),
      (e) => isNewest() && setError(errorText(e)),
    );
  }, [slug, ask]);
  if (error) return <ErrorText>{error}</ErrorText>;
  if (kind?.slug !== slug) return <Meta>Loading…</Meta>;
  const runId = sub === "runs" && /^\d+$/.test(id ?? "") ? Number(id) : null;
  if (kind.kind === "check") return runId !== null ? <CheckRunPage key={runId} slug={slug} runId={runId} /> : <CheckPage key={slug} slug={slug} />;
  if (sub === "edit") return <SummaryEdit slug={slug} />;
  return <SummaryPage slug={slug} runId={runId} />;
}
