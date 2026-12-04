-- 0.17.0: script checks replace the topic jobs.
--
-- * jobs.kind is `check` (a script in Nagios plugin format with its own schedule) or `summary`
--   (an LLM write-up over the checks). Topic jobs are deleted with their runs.
-- * jobs.model, builtin, edited and retired are gone. The two the Python seeding step still
--   needs (was the summary a builtin the owner never edited) and the old memberships are kept
--   in the tables `jobs_seed_summaries` and `jobs_seed_members`; the step drops them.
-- * job_runs loses queue_run_id and gets the script run fields and the summary period.
-- * New tables chunk_summaries and proposals.
--
-- Foreign keys are on during migrations: dropping `jobs` would delete the rows that reference
-- it, so job_domains and summary_members are moved aside first.

CREATE TABLE jobs_seed_summaries AS
SELECT slug, CASE WHEN builtin = 1 AND edited = 0 THEN 1 ELSE 0 END AS replace_prompt
FROM jobs WHERE kind = 'summary' AND retired = 0;

CREATE TABLE jobs_seed_members AS
SELECT s.slug AS summary_slug, m.slug AS member_slug, sm.position AS position
FROM summary_members sm
JOIN jobs s ON s.id = sm.summary_id
JOIN jobs m ON m.id = sm.job_id
WHERE s.kind = 'summary' AND s.retired = 0 AND m.kind = 'topic' AND m.retired = 0;

CREATE TABLE job_domains_keep AS
SELECT jd.job_id, jd.domain_id FROM job_domains jd JOIN jobs j ON j.id = jd.job_id
WHERE j.kind = 'summary' AND j.retired = 0;
DROP TABLE job_domains;
DROP TABLE summary_members;

DELETE FROM job_runs
WHERE job_slug IN (SELECT slug FROM jobs WHERE kind = 'topic' OR retired = 1);

CREATE TABLE jobs_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('check', 'summary')),
    prompt TEXT NOT NULL DEFAULT '',  -- a summary's instructions
    script TEXT,                      -- a check's script
    note TEXT NOT NULL DEFAULT '',    -- a check's note on how to read its output
    interval_s INTEGER,
    cron TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    timeout_s INTEGER,                -- a check's; NULL = Settings → Chat → command timeout
    params TEXT,                      -- JSON {NAME: value} of a check's own values
    example TEXT,                     -- the gallery example this was copied from
    example_hash TEXT,                -- that example's content hash when copied or updated
    created_by TEXT NOT NULL CHECK (created_by IN ('builtin', 'user', 'llm')),
    created REAL NOT NULL,
    updated REAL NOT NULL,
    notify TEXT NOT NULL DEFAULT 'never' CHECK (notify IN ('always', 'changed', 'warn_crit', 'never')),
    CHECK (interval_s IS NULL OR cron IS NULL)
);
INSERT INTO jobs_new (
    id, slug, name, kind, prompt, interval_s, cron, enabled, created_by, created, updated, notify
)
SELECT id, slug, name, kind, prompt, interval_s, cron, enabled, created_by, created, updated, notify
FROM jobs WHERE kind = 'summary' AND retired = 0;
DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;

CREATE TABLE job_domains (
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    domain_id INTEGER NOT NULL REFERENCES mcp_domains(id),
    PRIMARY KEY (job_id, domain_id)
);
INSERT INTO job_domains (job_id, domain_id) SELECT job_id, domain_id FROM job_domains_keep;
DROP TABLE job_domains_keep;

CREATE TABLE summary_members (
    summary_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (summary_id, job_id)
);
CREATE INDEX idx_summary_members_job ON summary_members(job_id);

DROP INDEX idx_job_runs_queue;
ALTER TABLE job_runs DROP COLUMN queue_run_id;
ALTER TABLE job_runs ADD COLUMN exit_code INTEGER;
ALTER TABLE job_runs ADD COLUMN output TEXT;          -- a check's whole raw output
ALTER TABLE job_runs ADD COLUMN output_bytes INTEGER;
ALTER TABLE job_runs ADD COLUMN perf TEXT;            -- JSON list of performance data
ALTER TABLE job_runs ADD COLUMN duration_s REAL;
ALTER TABLE job_runs ADD COLUMN period_start REAL;    -- a summary's period
ALTER TABLE job_runs ADD COLUMN period_end REAL;
ALTER TABLE job_runs ADD COLUMN chunks TEXT;          -- JSON {reused, written}

CREATE TABLE chunk_summaries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_slug TEXT NOT NULL,
    first_started REAL NOT NULL,
    last_started REAL NOT NULL,
    runs INTEGER NOT NULL,
    level INTEGER NOT NULL,           -- 0 from raw runs, 1+ from lower chunk summaries
    text TEXT NOT NULL,
    model TEXT,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    created REAL NOT NULL,
    trace_turn TEXT
);
CREATE INDEX idx_chunk_summaries_job ON chunk_summaries(job_slug, first_started);

CREATE TABLE proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('improve_script', 'new_check', 'schedule', 'disable')),
    job_slug TEXT NOT NULL,
    payload TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    source_kind TEXT NOT NULL CHECK (source_kind IN ('summary_run', 'chat', 'fix')),
    source_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'failed')),
    error TEXT,
    created REAL NOT NULL,
    decided REAL,
    decided_by TEXT CHECK (decided_by IN ('web', 'telegram'))
);
CREATE INDEX idx_proposals_status ON proposals(status, created);
