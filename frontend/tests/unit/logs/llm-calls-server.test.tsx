// The LLM calls list filtered by server: a link from the Models page names the server with the model (a model two servers
// serve), the list asks for the calls of that server, shows the filter as a chip, and takes it away again.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { LlmCallsList } from "../../../src/pages/logs/LlmCalls";
import { callList, defaultCalls } from "../../mocks/fixtures/logs";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();
afterEach(() => {
  location.hash = "";
});

function recordList() {
  const seen: URLSearchParams[] = [];
  server.use(
    http.get("/api/logs/llm", ({ request }) => {
      seen.push(new URL(request.url).searchParams);
      return HttpResponse.json(callList(defaultCalls()));
    }),
  );
  return seen;
}

describe("LLM calls list: the server filter", () => {
  it("asks for the calls of the server, model and purpose in the address", async () => {
    const seen = recordList();
    location.hash = "#/logs/llm?server=rig-one&model=test-main&purpose=chat&status=error";
    render(<LlmCallsList link={null} />);
    await screen.findByRole("table");
    const q = seen.at(-1)!;
    expect(q.get("server")).toBe("rig-one");
    expect(q.get("model")).toBe("test-main");
    expect(q.get("purpose")).toBe("chat");
    expect(q.get("status")).toBe("error");
  });

  it("shows the server as a chip beside the model, and asks for every server once it is cleared", async () => {
    const user = userEvent.setup();
    const seen = recordList();
    location.hash = "#/logs/llm?server=rig-one&model=test-main";
    render(<LlmCallsList link={null} />);
    await screen.findByRole("table");
    expect(screen.getByRole("group", { name: "server" })).toHaveTextContent("rig-one");
    expect(screen.getByRole("group", { name: "model" })).toHaveTextContent("test-main");
    await user.click(screen.getByRole("button", { name: "Clear the server filter" }));
    await waitFor(() => expect(seen.at(-1)!.has("server")).toBe(false));
    expect(seen.at(-1)!.get("model")).toBe("test-main");
    expect(location.hash).not.toContain("server=");
    expect(screen.queryByRole("group", { name: "server" })).toBeNull();
  });

  it("asks for every server when the address names none", async () => {
    const seen = recordList();
    location.hash = "#/logs/llm?model=old-small";
    render(<LlmCallsList link={null} />);
    await screen.findByRole("table");
    expect(seen.at(-1)!.has("server")).toBe(false);
    expect(screen.queryByRole("group", { name: "server" })).toBeNull();
  });
});
