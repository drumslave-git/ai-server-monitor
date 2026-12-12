-- 0.22.0: benchmark results are kept per server + model. Each model of a run records the name of
-- the server (Settings → LLM servers) it was played on; NULL for a model played before 0.22.0 until
-- the app fills it at start from the server whose address it was played at (none: it stays NULL
-- and the page shows the address).
ALTER TABLE benchmark_models ADD COLUMN server TEXT;
CREATE INDEX idx_benchmark_models_server_model ON benchmark_models(server, model);

-- The first run (ten Ollama models, played before thinking levels and repeats existed) goes, with
-- its models, levels, scenarios and readings: only that run, and only as it was stored then. The
-- guard (no levels, no attempts) is needed: on a fresh install run 1 is a normal run of this
-- version, which has both, and stays. One plain delete, kept nowhere.
DELETE FROM benchmark_runs WHERE id = 1 AND levels IS NULL AND attempts IS NULL;
