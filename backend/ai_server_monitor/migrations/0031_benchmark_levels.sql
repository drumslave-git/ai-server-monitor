-- Thinking levels: a model of a run plays every scenario at each level the owner ticked
-- (auto, none, low, medium, high = the reasoning_effort sent; auto = not sent), and the results
-- (scores, speed, verdict) are kept per level.
--
-- benchmark_levels: one row per (model, level). `level` is NULL for a model of a run from before
-- the levels existed: it was played at what the owner had configured then (not recorded), and its
-- scores, speed and verdict are moved here from the model row.
-- `summary`: JSON, the level at a glance: {score, pass_rate, median_s, tokens_out, reasoning_chars,
-- empty, limit, failed}, see score.level_summary.
CREATE TABLE benchmark_levels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id INTEGER NOT NULL REFERENCES benchmark_models(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    level TEXT,
    scores TEXT,
    speed TEXT,
    verdict TEXT,
    invalid INTEGER,
    summary TEXT
);
CREATE INDEX idx_benchmark_levels_model ON benchmark_levels(model_id);

INSERT INTO benchmark_levels (model_id, position, level, scores, speed, verdict, invalid)
SELECT id, 1, NULL, scores, speed, verdict, invalid FROM benchmark_models
WHERE scores IS NOT NULL OR speed IS NOT NULL OR verdict IS NOT NULL;

ALTER TABLE benchmark_models DROP COLUMN scores;
ALTER TABLE benchmark_models DROP COLUMN speed;
ALTER TABLE benchmark_models DROP COLUMN verdict;
ALTER TABLE benchmark_models DROP COLUMN invalid;

-- The levels a run ticked, as a JSON list in play order; NULL for a run from before the levels.
ALTER TABLE benchmark_runs ADD COLUMN levels TEXT;
-- Said on a model that was played at fewer levels than ticked (it does not think: once is enough).
ALTER TABLE benchmark_models ADD COLUMN levels_note TEXT;

-- Per played scenario: the level, the reasoning it took (characters of reasoning over its
-- requests), the tokens written, and why there was no answer: 'empty' (nothing came back after
-- thinking) or 'limit' (cut off by the output limit). NULL for old rows.
ALTER TABLE benchmark_scenarios ADD COLUMN level TEXT;
ALTER TABLE benchmark_scenarios ADD COLUMN reasoning_chars INTEGER;
ALTER TABLE benchmark_scenarios ADD COLUMN tokens_out INTEGER;
ALTER TABLE benchmark_scenarios ADD COLUMN answer_issue TEXT;
