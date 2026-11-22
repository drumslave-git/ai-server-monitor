-- A model of a benchmark run is played as a chat model (the scenarios of 0.12) or as a decision
-- model (the small yes/no and pick-one calls the app makes with it: benchmarks/decide.py).
-- `invalid`: how many of a decision model's replies could not be used (not the shape asked for);
-- NULL for a chat model, which has no such count.
ALTER TABLE benchmark_models ADD COLUMN role TEXT NOT NULL DEFAULT 'chat';
ALTER TABLE benchmark_models ADD COLUMN invalid INTEGER;
