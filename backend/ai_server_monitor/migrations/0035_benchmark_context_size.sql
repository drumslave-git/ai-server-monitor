-- The context size typed for a chat model of a benchmark run (the scratch app is sized from it).
ALTER TABLE benchmark_models ADD COLUMN context_size INTEGER;
