// src/components/SchemaForm.tsx, the Tools section of an MCP server: the list of loaded tools is the result of the
// server's test, and it stays when the server's default policy is switched (the policy is not something the test
// sends to the server), while a field the test does use takes the list away.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { Json, JsonObject, JsonSchema } from "../../../src/api";
import { ObjectFields, type FormContext } from "../../../src/components/SchemaForm";
import { server } from "../../mocks/server";

const str = (): JsonSchema => ({ type: "string" });
const entry = { name: "alpha", url: "http://a.test", default_policy: "approve", tool_filter: [] as string[], tool_overrides: [] as JsonObject[] };
const list: JsonSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: str(),
      url: str(),
      default_policy: { type: "string", enum: ["suggest", "approve", "auto"] },
      tool_filter: { type: "array", items: { type: "string" } },
      tool_overrides: { type: "array", items: { type: "object", properties: { name: str(), policy: str(), kind: str() } } },
    },
  },
  test: "mcp",
} as JsonSchema;
const groups = {
  "servers.*": [
    { title: "Connection", fields: ["name", "url"], test: true },
    { title: "Tools", fields: ["default_policy", "tool_filter", "tool_overrides"], tools: true },
  ],
};
const tools = [
  { name: "list_things", title: null, description: "List the things.", read_only: true },
  { name: "change_thing", title: null, description: "Change one thing.", read_only: false },
];

function Harness({ initial, onValue }: { initial: Json; onValue: (v: Json) => void }) {
  const [value, setValue] = useState<Json>(initial);
  const ctx: FormContext = { defs: {}, errors: {}, suggestions: {}, groups };
  return (
    <ObjectFields
      schema={{ type: "object", properties: { servers: list } }}
      value={value}
      path=""
      ctx={ctx}
      onChange={(v) => {
        onValue(v);
        setValue(v);
      }}
    />
  );
}

async function loaded() {
  let last: Json = { servers: [entry] };
  let tests = 0;
  server.use(
    http.post("/api/settings/test/:kind", () => {
      tests++;
      return HttpResponse.json({ ok: true, message: "Connected: 2 tools.", details: { tools } });
    }),
  );
  const user = userEvent.setup();
  render(<Harness initial={last} onValue={(v) => (last = v)} />);
  await user.click(screen.getByRole("button", { name: "alpha", expanded: false }));
  await user.click(screen.getByRole("button", { name: "load tools" }));
  await screen.findByText("Connected: 2 tools.");
  return { user, value: () => last, tests: () => tests };
}

describe("the tools of an MCP server and its default policy", () => {
  it("keeps the loaded tools when the default policy is switched to auto, and on to suggest and back", async () => {
    const { user, value, tests } = await loaded();
    await user.click(screen.getByRole("radio", { name: "auto" }));
    expect((value() as { servers: JsonObject[] }).servers[0].default_policy).toBe("auto");
    expect(screen.getByText("Connected: 2 tools.")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Use list_things" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "reload tools" })).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "suggest" }));
    await user.click(screen.getByRole("radio", { name: "approve" }));
    expect((value() as { servers: JsonObject[] }).servers[0].default_policy).toBe("approve");
    expect(screen.getByRole("switch", { name: "Use change_thing" })).toBeInTheDocument();
    expect(tests()).toBe(1);
  });

  it("still lets the tools be chosen after the policy was switched", async () => {
    const { user, value } = await loaded();
    await user.click(screen.getByRole("radio", { name: "auto" }));
    await user.click(screen.getByRole("switch", { name: "Use change_thing" }));
    expect((value() as { servers: JsonObject[] }).servers[0]).toMatchObject({ default_policy: "auto", tool_filter: ["change_thing"] });
    expect(screen.getByText("1 of 2 tools on")).toBeInTheDocument();
  });

  it("still takes the tools away when a field the test sends changes", async () => {
    const { user } = await loaded();
    await user.type(screen.getByLabelText(/^url/), "/mcp");
    expect(screen.queryByText("Connected: 2 tools.")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Use list_things" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "load tools" })).toBeInTheDocument();
  });
});
