-- 0.12: the chat keeps what the model thought and what it said before a tool call. `thinking` is
-- the reasoning the model streamed for the step the message belongs to (shown folded above the
-- answer); `narration` is the text it streamed before calling a tool (shown above that call). Both
-- are for the owner's eyes only: the history query reads role and content and never these.
ALTER TABLE chat_messages ADD COLUMN thinking TEXT;
ALTER TABLE chat_messages ADD COLUMN narration TEXT;
