-- 0.22.0: a tool's JSON Schema for its arguments, as the server last listed it (JSON text), so
-- the rule editor can show it beside an MCP call's arguments. NULL until the server's next listing.
ALTER TABLE mcp_tools ADD COLUMN input_schema TEXT;
