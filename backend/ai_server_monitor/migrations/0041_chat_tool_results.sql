-- 0.22.0: a tool result too big for the model's context is kept whole instead of cut
-- (agent/kept.py). A chat keeps its own here, as r1, r2, ... (`ref`), for as long as the chat
-- exists; the model reads one with bash and stdin: "rN". `body` is the kept text, zlib-packed
-- (tracing/codec.pack); `about` the command or the arguments it came from, on one line.
CREATE TABLE chat_tool_results (
    session_id TEXT    NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
    ref        INTEGER NOT NULL,
    ts         REAL    NOT NULL,
    tool       TEXT    NOT NULL,
    about      TEXT    NOT NULL,
    size       INTEGER NOT NULL,   -- characters of the kept text
    body       BLOB    NOT NULL,
    PRIMARY KEY (session_id, ref)
);
