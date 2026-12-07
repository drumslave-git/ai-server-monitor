-- 0.19.3: characters per token measured from the token counts the server reports (llm/rates.py).
-- scope '' is the model's densest rate over all its calls; a check's slug, the densest rate of
-- that check's summary chunk calls.
CREATE TABLE token_rates (
    model TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT '',
    chars INTEGER NOT NULL,
    tokens INTEGER NOT NULL,
    updated REAL NOT NULL,
    PRIMARY KEY (model, scope)
);
