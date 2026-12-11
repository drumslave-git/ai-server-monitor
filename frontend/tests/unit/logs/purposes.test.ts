// Every purpose the app writes has a label on the Logs and Models pages. The purposes are free strings in the API (stored rows of
// removed features keep theirs), so there is no generated enum to check against: BACKEND_PURPOSES is the backend's
// `tracing.scope.Purpose`, and the backend test test_purposes.py fails when its code writes a purpose that list does not name.
import { describe, expect, it } from "vitest";
import { PURPOSE_LABEL, purposeLabel } from "../../../src/pages/logs/format";

const BACKEND_PURPOSES = ["chat", "chat_title", "chat_marks", "subagent", "job", "test", "mcp_sort", "mcp_classify", "other"];

describe("PURPOSE_LABEL", () => {
  it("has a label for each purpose the backend writes, and none for another", () => {
    expect(Object.keys(PURPOSE_LABEL).sort()).toEqual([...BACKEND_PURPOSES].sort());
    for (const p of BACKEND_PURPOSES) expect(purposeLabel(p)).not.toBe("Earlier feature");
  });

  it("names the purposes of the helper calls", () => {
    expect(purposeLabel("chat_marks")).toBe("Command marks");
    expect(purposeLabel("mcp_sort")).toBe("MCP tool sorting");
    expect(purposeLabel("mcp_classify")).toBe("MCP domain pick");
  });

  it("names a purpose it does not know, a removed feature in an old row, one neutral way", () => {
    expect(purposeLabel("prom_plan")).toBe("Earlier feature");
  });
});
