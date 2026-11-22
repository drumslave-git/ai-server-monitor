-- What the machine was doing while a model played, and what the model is.
--
-- benchmark_samples: one row per reading while a thinking level of a model was played (the
-- model's load and unload, and the judge, are outside it). `ts` is the Unix time; the GPU
-- columns are NULL on a host without a readable NVIDIA GPU, `power_w` on a GPU that does not
-- report it, `cpu` on the first reading of a level (it is a difference between two readings).
-- With several GPUs: VRAM and power are summed, `gpu_util` is the busiest one's.
-- benchmark_levels.hardware: JSON, the level's readings at a glance: {n, vram_total, ram_total,
-- <gpu_util|vram_used|power_w|cpu|ram_used>: {avg, peak}} (benchmarks/hardware.py: stats).
-- benchmark_models.facts: JSON, what the backend says about the model (benchmarks/facts.py):
-- backend and its version, quantization, size, context (largest and loaded), the sampling
-- values really used and where each comes from, and the GPUs of the host. NULL for a model of
-- a run from before.
CREATE TABLE benchmark_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level_id INTEGER NOT NULL REFERENCES benchmark_levels(id) ON DELETE CASCADE,
    ts REAL NOT NULL,
    gpu_util REAL,
    vram_used INTEGER,
    vram_total INTEGER,
    power_w REAL,
    cpu REAL,
    ram_used INTEGER,
    ram_total INTEGER
);
CREATE INDEX idx_benchmark_samples_level ON benchmark_samples(level_id, ts);

ALTER TABLE benchmark_levels ADD COLUMN hardware TEXT;
ALTER TABLE benchmark_models ADD COLUMN facts TEXT;
