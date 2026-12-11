-- 0.22.0: chat and LLM stats.
--
-- Each call records the standard /v1 usage details: prompt tokens the server reused from its cache
-- (usage.prompt_tokens_details.cached_tokens) and reply tokens spent on thinking
-- (usage.completion_tokens_details.reasoning_tokens). NULL when the server does not report them.
ALTER TABLE llm_calls ADD COLUMN cached_tokens INTEGER;
ALTER TABLE llm_calls ADD COLUMN reasoning_tokens INTEGER;

-- Hourly totals per server, model and purpose, for the Models page. Written for every call, also
-- with the call log off, and never pruned. `hour` is the epoch second the hour starts at.
-- Token sums count only calls whose server reported the usage (`counted_calls`); speed counts
-- only finished calls with a first token (`gen_*`); the cache share only calls that reported
-- cached tokens (`cache_*`).
CREATE TABLE llm_hourly (
    hour INTEGER NOT NULL,
    server TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    purpose TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    counted_calls INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    cache_calls INTEGER NOT NULL DEFAULT 0,
    cache_prompt_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    gen_calls INTEGER NOT NULL DEFAULT 0,
    gen_tokens INTEGER NOT NULL DEFAULT 0,
    gen_ms INTEGER NOT NULL DEFAULT 0,
    ttft_ms INTEGER NOT NULL DEFAULT 0,
    total_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, server, model, purpose)
);

-- Filled once from the call log as it is now; later calls add themselves.
INSERT INTO llm_hourly (
    hour, server, model, purpose, calls, errors, counted_calls, prompt_tokens, completion_tokens,
    gen_calls, gen_tokens, gen_ms, ttft_ms, total_ms
)
SELECT
    CAST(ts / 3600 AS INTEGER) * 3600,
    COALESCE(server, ''),
    COALESCE(model, ''),
    purpose,
    COUNT(*),
    SUM(status = 'error'),
    SUM(usage_estimated = 0 AND prompt_tokens IS NOT NULL),
    SUM(CASE WHEN usage_estimated = 0 AND prompt_tokens IS NOT NULL
        THEN prompt_tokens ELSE 0 END),
    SUM(CASE WHEN usage_estimated = 0 AND prompt_tokens IS NOT NULL
        THEN COALESCE(completion_tokens, 0) ELSE 0 END),
    SUM(status = 'ok' AND usage_estimated = 0 AND prompt_tokens IS NOT NULL
        AND ttft_ms IS NOT NULL AND completion_tokens > 0 AND total_ms > ttft_ms),
    SUM(CASE WHEN status = 'ok' AND usage_estimated = 0 AND prompt_tokens IS NOT NULL
        AND ttft_ms IS NOT NULL AND completion_tokens > 0 AND total_ms > ttft_ms
        THEN completion_tokens ELSE 0 END),
    SUM(CASE WHEN status = 'ok' AND usage_estimated = 0 AND prompt_tokens IS NOT NULL
        AND ttft_ms IS NOT NULL AND completion_tokens > 0 AND total_ms > ttft_ms
        THEN total_ms - ttft_ms ELSE 0 END),
    SUM(CASE WHEN status = 'ok' AND usage_estimated = 0 AND prompt_tokens IS NOT NULL
        AND ttft_ms IS NOT NULL AND completion_tokens > 0 AND total_ms > ttft_ms
        THEN ttft_ms ELSE 0 END),
    SUM(COALESCE(total_ms, 0))
FROM llm_calls
GROUP BY 1, 2, 3, 4;
