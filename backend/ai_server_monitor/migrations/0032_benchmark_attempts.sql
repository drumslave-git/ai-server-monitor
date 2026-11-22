-- Repeats: a model plays every scenario several times (attempts) at each level; scores and speed
-- are the median over the attempts, with the spread (lowest and highest) beside them.
--
-- benchmark_runs.attempts: how many times each scenario was played; NULL for a run from before
-- (played once).
-- benchmark_scenarios.attempt: which attempt a stored scenario row is (1 for the old rows).
-- benchmark_levels.per_attempt: JSON list, one {scores, speed} per attempt, from which the level's
-- median scores and speed and their spread are made (score.aggregate_scores, score.level_spread).
ALTER TABLE benchmark_runs ADD COLUMN attempts INTEGER;
ALTER TABLE benchmark_scenarios ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE benchmark_levels ADD COLUMN per_attempt TEXT;
