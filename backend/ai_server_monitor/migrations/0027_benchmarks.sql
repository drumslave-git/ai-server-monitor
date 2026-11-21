-- 0.12: benchmarks. A run is a list of models played one after another through the same
-- scenarios on a fake server (benchmarks/); each model keeps its scores, speed and verdict, and
-- each scenario what was checked and said, so the Benchmarks page can show past runs. Nothing
-- prunes them: the owner deletes a run on the page.

CREATE TABLE benchmark_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- running | done | stopped | interrupted (the app stopped meanwhile) | error
    status TEXT NOT NULL,
    started_at REAL NOT NULL,
    finished_at REAL,
    judge TEXT NOT NULL DEFAULT '',
    pass_score INTEGER NOT NULL,
    error TEXT
);

CREATE TABLE benchmark_models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    -- queued | running | judging | done | failed | stopped
    status TEXT NOT NULL,
    -- what it is doing now (a scenario, or what is waited for), shown while it runs
    phase TEXT NOT NULL DEFAULT '',
    started_at REAL,
    finished_at REAL,
    -- JSON: {category: 0-100}, {tokens_per_s, ttft_ms, wall_s, ...}, {role: {fits, reason}}
    scores TEXT,
    speed TEXT,
    verdict TEXT,
    error TEXT
);
CREATE INDEX idx_benchmark_models_run ON benchmark_models(run_id, position);

CREATE TABLE benchmark_scenarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id INTEGER NOT NULL REFERENCES benchmark_models(id) ON DELETE CASCADE,
    scenario_id TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    score REAL NOT NULL,
    -- JSON: [{label, passed, detail}], {score, reason} (dialogs), the words exchanged
    checks TEXT NOT NULL,
    judge TEXT,
    transcript TEXT NOT NULL DEFAULT '',
    duration_s REAL NOT NULL DEFAULT 0,
    error TEXT
);
CREATE INDEX idx_benchmark_scenarios_model ON benchmark_scenarios(model_id);
