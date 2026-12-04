// What the Jobs page shows beyond the dashboard's jobs: one job by slug, one run with its queue, the MCP tools
// page the domains field reads, and a few more jobs for the list. All values are invented.
// Every time is relative to `now` (unix seconds, default: the real clock).
import type { ApiRequest, ApiResponse } from "../types";
import { dashboardJobs, makeJob, makeRun, nowSeconds, type JobItem, type RunItem } from "./dashboard";

export type { JobItem, RunItem };
export type McpToolsAnswer = ApiResponse<"/api/mcp/tools">;
export type ClassifyAnswer = ApiResponse<"/api/jobs/classify-domains", "post">;
export type JobCreateBody = ApiRequest<"/api/jobs", "post">;
export type JobUpdateBody = ApiRequest<"/api/jobs/{slug}", "patch">;

/** The dashboard's jobs plus two added with the app, one made by the LLM, one with a cron schedule and one
 *  without a colon in its slug: what the list shows when it has something of every kind. */
export function jobsList(now = nowSeconds()): ApiResponse<"/api/jobs"> {
  const base = dashboardJobs(now);
  return {
    ...base,
    jobs: [
      ...base.jobs,
      makeJob({ slug: "test:builtin", name: "Builtin check", created_by: "builtin", interval_s: 3600, next_run: now + 900 }),
      makeJob({ slug: "test:edited", name: "Edited builtin", created_by: "builtin", interval_s: 86400, next_run: now + 7200 }),
      makeJob({ slug: "other:llm", name: "Made by the model", created_by: "llm", cron: "30 7 * * 1", interval_s: null, next_run: now + 86400 }),
      makeJob({ slug: "loose", name: "Loose check", interval_s: null, cron: null }),
      scriptJob(now),
    ],
  };
}

/** One job (or summary) of the dashboard's list by slug, or undefined. */
export const jobBySlug = (slug: string, now = nowSeconds()): JobItem | undefined => dashboardJobs(now).jobs.find((j) => j.slug === slug);

/** A run of a job with the fields the run view shows: model, steps, tokens, the MCP domains. */
export function detailedRun(over: Partial<RunItem> & Pick<RunItem, "id" | "job_slug">, now = nowSeconds()): RunItem {
  return makeRun(
    {
      duration_s: 95,
      model: "test-worker",
      steps: 4,
      prompt_tokens: 1200,
      completion_tokens: 340,
      mcp: { domains: ["docker"], unreachable: {}, unsorted: [] },
      ...over,
    },
    now,
  );
}

/** One run by id as `GET /api/jobs/runs/<id>` answers. Known ids are the last runs of the dashboard's jobs. */
export function runWithQueue(id: number, now = nowSeconds()): RunItem | undefined {
  const last = [...dashboardJobs(now).jobs.flatMap((j) => (j.last_run ? [j.last_run] : [])), ...scriptRuns(now), summaryRun(now)];
  const run = last.find((r) => r.id === id);
  if (!run) return undefined;
  return detailedRun(run, now);
}

/** The MCP tools the domains field offers: "docker" (2 of 3 tools on, one of them writes), "storage" (1 of 1 on),
 *  "unused" (a domain without tools) and "off" (tools, none on). */
export function mcpTools(): McpToolsAnswer {
  const tool = (server: string, name: string, over: Partial<McpToolsAnswer["tools"][number]> = {}): McpToolsAnswer["tools"][number] => ({
    name: `${server}_${name}`,
    server,
    tool: name,
    description: `Fake tool ${name}.`,
    domain: "docker",
    domain_id: 1,
    enabled: true,
    kind: "read",
    read_only: true,
    seen_ts: 1_700_000_000,
    set_by: "model",
    sort_error: null,
    ...over,
  });
  return {
    sorting: false,
    servers: [{ name: "fake-host", enabled: true, error: null, listed_ts: 1_700_000_000 }],
    domains: [
      { id: 1, name: "docker", description: "Containers on fake-host.", set_by: "model", tools: 3, used_by: [] },
      { id: 2, name: "storage", description: "Disks on fake-host.", set_by: "model", tools: 1, used_by: [] },
      { id: 3, name: "unused", description: "Nothing sorted into it.", set_by: "owner", tools: 0, used_by: [] },
      { id: 4, name: "off", description: "Tools nobody switched on.", set_by: "owner", tools: 1, used_by: [] },
    ],
    tools: [
      tool("fake-host", "list_containers"),
      tool("fake-host", "restart_container", { kind: "write", read_only: false }),
      tool("fake-host", "container_logs", { enabled: false }),
      tool("fake-host", "disk_usage", { domain: "storage", domain_id: 2 }),
      tool("fake-host", "old_tool", { domain: "off", domain_id: 4, enabled: false }),
    ],
  };
}

export type ExampleItem = ApiResponse<"/api/examples">[number];
export type CheckDraftAnswer = ApiRequest<"/api/checks/draft", "post"> extends never ? never : ApiResponse<"/api/checks/draft", "post">;
export type CheckTestAnswer = ApiResponse<"/api/checks/test", "post">;
export type PerfAnswer = ApiResponse<"/api/jobs/{slug}/perf">;

export const DISK_SCRIPT = `#!/bin/bash
# Disk space of the root volume.
# param WARN=80 percent used that is a warning
# param CRIT=95 percent used that is critical
# secret TOKEN the token of the stats endpoint
used=$(df --output=pcent / | tail -1 | tr -dc 0-9)
echo "DISK OK - $used% used | used=$used%;$WARN;$CRIT;0;100"
`;

/** A check that is a script, with two parameters, a secret that is not set, a newer example and two proposals waiting. */
export const scriptJob = (now = nowSeconds()): JobItem =>
  makeJob({
    slug: "script:disk",
    name: "Disk of the root volume",
    script: DISK_SCRIPT,
    prompt: "",
    note: "Look at the trend, not at one value.",
    timeout_s: 20,
    example: "disk",
    example_update: true,
    pending_proposals: 2,
    interval_s: 600,
    next_run: now + 300,
    params: [
      { name: "WARN", default: "80", description: "percent used that is a warning", value: "75" },
      { name: "CRIT", default: "95", description: "percent used that is critical", value: "95" },
    ],
    secrets: [{ name: "TOKEN", description: "the token of the stats endpoint", configured: false }],
    last_run: makeRun({ id: 51, job_slug: "script:disk", status: "warn", summary: "DISK WARNING - 91% used", started: now - 500, finished: now - 499, trigger: "schedule", exit_code: 1, output_bytes: 40, output: "DISK WARNING - 91% used | used=91%;80;95;0;100" }, now),
  });

/** Runs of the script check: an error one with output and exit code, a warning one, a good one. */
export function scriptRuns(now = nowSeconds()): RunItem[] {
  return [
    makeRun({ id: 53, job_slug: "script:disk", status: "error", summary: "df: command not found", error: "exit code 127: df: command not found", started: now - 100, finished: now - 99, trigger: "manual", exit_code: 127, output_bytes: 22, output: "df: command not found" }, now),
    makeRun({ id: 51, job_slug: "script:disk", status: "warn", summary: "DISK WARNING - 91% used", started: now - 500, finished: now - 499, exit_code: 1, output_bytes: 40, output: "DISK WARNING - 91% used | used=91%;80;95;0;100" }, now),
    makeRun({ id: 49, job_slug: "script:disk", status: "ok", summary: "DISK OK - 40% used", started: now - 4000, finished: now - 3999, exit_code: 0, output_bytes: 30, output: "DISK OK - 40% used" }, now),
  ];
}

/** A run of the summary "daily" that read a period of runs of its checks. */
export function summaryRun(now = nowSeconds()): RunItem {
  return detailedRun({ id: 41, job_slug: "daily", status: "warn", summary: "## Disk is filling up", period_start: now - 86400, period_end: now - 300, chunks: { reused: 3, written: 1 } } as Partial<RunItem> & Pick<RunItem, "id" | "job_slug">, now);
}

export function examples(): ExampleItem[] {
  return [
    {
      slug: "disk",
      name: "Disk space",
      kind: "check",
      text: DISK_SCRIPT,
      note: "Look at the trend.",
      interval_s: 600,
      cron: null,
      notify: "warn_crit",
      members: [],
      params: [
        { name: "WARN", default: "80", description: "percent used that is a warning", value: "" },
        { name: "CRIT", default: "95", description: "percent used that is critical", value: "" },
      ],
      secrets: [{ name: "TOKEN", description: "the token of the stats endpoint", configured: false }],
      hash: "abc123",
      copies: ["script:disk"],
    },
    { slug: "ping", name: "Ping", kind: "check", text: "#!/bin/bash\n# Reachability of a host.\necho 'PING OK'\n", note: "", interval_s: 300, cron: null, notify: "warn_crit", members: [], params: [], secrets: [], hash: "def456", copies: [] },
    { slug: "daily", name: "Daily summary", kind: "summary", text: "Sum up the day.", note: "", interval_s: null, cron: "0 6 * * *", notify: "changed", members: ["disk", "ping"], params: [], secrets: [], hash: "ghi789", copies: ["daily", "daily-2"] },
  ] as ExampleItem[];
}

export function perfAnswer(now = nowSeconds()): PerfAnswer {
  const points: [number, number][] = [70, 74, 79, 85, 91].map((v, i) => [now - (5 - i) * 600, v]);
  return { series: [{ label: "used", uom: "%", warn: "80", crit: "95", warn_value: 80, crit_value: 95, min: 0, max: 100, value: 91, points }] } as PerfAnswer;
}

export const testResult = (over: Partial<CheckTestAnswer> = {}): CheckTestAnswer => ({
  status: "ok",
  summary: "DISK OK - 40% used",
  findings: [],
  perf: [{ label: "used", uom: "%", value: 40, warn: "80", crit: "95", warn_value: 80, crit_value: 95, min: 0, max: 100 }],
  exit_code: 0,
  output: "DISK OK - 40% used | used=40%;80;95;0;100",
  output_bytes: 42,
  duration_s: 0.2,
  error: null,
  params: [{ name: "WARN", default: "80", description: "percent used that is a warning", value: "" }],
  secrets: [],
  ...over,
});

export const draftAnswer = (): CheckDraftAnswer => ({
  script: "#!/bin/bash\n# Disk space, checked twice.\necho 'DISK OK - 41% used'\n",
  note: "Compare with the last run.",
  explanation: "I **rewrote** the check to read `df` twice.",
  test: testResult(),
});
