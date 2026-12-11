-- 0.22.0: the models are picked from a list of named LLM servers; each call records the name of
-- the server it went to (NULL for calls made before, and for calls outside the server list).

ALTER TABLE llm_calls ADD COLUMN server TEXT;
