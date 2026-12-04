// The proposals the model made (a better script, a new check, another schedule, switching a check off). All values are invented.
import type { ApiResponse } from "../types";

export type ProposalItem = ApiResponse<"/api/proposals">["proposals"][number];
type Test = NonNullable<ProposalItem["test"]>;

const NOW = 1_800_000_000;

export const makeTest = (over: Partial<Test> = {}): Test => ({
  status: "ok",
  summary: "Disk 41 % used",
  findings: [],
  perf: [],
  output: "OK - disk 41 % used | used=41%;80;90",
  output_bytes: 38,
  exit_code: 0,
  duration_s: 0.3,
  params: [],
  secrets: [],
  ...over,
});

export const OLD_SCRIPT = "#!/bin/sh\ndf -h / | tail -1\n";
export const NEW_SCRIPT = "#!/bin/sh\n# note: look at the used percentage\ndf -P / | awk 'NR==2 {print \"OK - disk \" $5 \" used\"}'\n";

export const makeProposal = (over: Partial<ProposalItem> = {}): ProposalItem => ({
  id: 1,
  kind: "improve_script",
  job_slug: "test:disk",
  job_name: "Disk space",
  payload: { script: NEW_SCRIPT, note: "The first number is the used percentage." },
  reason: "The script printed the whole df table, so the summary could not tell how full the disk is.",
  source_kind: "summary_run",
  source_id: "41",
  status: "pending",
  error: null,
  created: NOW - 600,
  decided: null,
  decided_by: null,
  check_deleted: false,
  current: { script: OLD_SCRIPT, note: "", cron: null, interval_s: 3600, enabled: true },
  test: makeTest(),
  ...over,
});

/** One of each kind, in each state the page shows. */
export function proposalsList(): ProposalItem[] {
  return [
    makeProposal(),
    makeProposal({
      id: 2,
      kind: "new_check",
      job_slug: "test:backup-age",
      job_name: null,
      payload: { slug: "test:backup-age", name: "Backup age", script: "#!/bin/sh\necho OK - backup is 3 h old\n", note: "Warn after a day.", interval_s: 21600, notify: "warn_crit" },
      reason: "Nothing watches the nightly backup, and the Daily summary asked twice whether it ran.",
      source_kind: "chat",
      source_id: "s-disk",
      created: NOW - 3600,
      current: null,
    }),
    makeProposal({
      id: 3,
      kind: "schedule",
      job_slug: "test:docker",
      job_name: "Docker status",
      payload: { cron: "*/5 * * * *" },
      reason: "A container crashed between two hourly runs and nobody saw it for 50 minutes.",
      created: NOW - 7200,
      current: { script: "#!/bin/sh\ndocker ps\n", note: "", cron: null, interval_s: 3600, enabled: true },
      test: null,
    }),
    makeProposal({
      id: 4,
      kind: "disable",
      job_slug: "test:ntp",
      job_name: "Clock drift",
      payload: {},
      reason: "The host syncs through its hypervisor; this check has been green for a month and says nothing new.",
      created: NOW - 86_400,
      test: null,
    }),
    makeProposal({ id: 5, status: "approved", decided: NOW - 100, decided_by: "telegram", created: NOW - 9000 }),
    makeProposal({ id: 6, status: "rejected", decided: NOW - 200, decided_by: "web", job_slug: "test:docker", job_name: "Docker status", created: NOW - 9500 }),
    makeProposal({ id: 7, status: "failed", error: "script: the shebang line is missing", decided: NOW - 300, decided_by: "web", created: NOW - 9900 }),
  ];
}
