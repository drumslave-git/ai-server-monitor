-- A job run has no total time limit and no per-job step count any more: it ends when the model
-- makes no progress for its no-progress minutes (Settings → Main / Worker model) or is stopped.
-- DROP COLUMN, not a table rebuild: the job_domains, summary_members and job_runs rows that point
-- at jobs stay as they are.
ALTER TABLE jobs DROP COLUMN timeout_s;
ALTER TABLE jobs DROP COLUMN max_steps;
