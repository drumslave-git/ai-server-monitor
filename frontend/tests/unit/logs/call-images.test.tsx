// An image part in a recorded message (ASM-46): its bytes are not stored, only its hash, which the call's `images`
// resolve to the stored attachment. One that is gone shows as such.
import { render, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { CallDetail } from "../../../src/pages/logs/CallDetail";
import { makeFullCall, type CallAnswer } from "../../mocks/fixtures/logs";
import { server } from "../../mocks/server";

const HERE = "a".repeat(64);
const GONE = "b".repeat(64);

async function openWith(images: unknown[] | undefined) {
  const over = {
    messages: [
      { role: "system", content: "You are the monitor assistant." },
      {
        role: "user",
        content: [
          { type: "text", text: "What is in these pictures?" },
          { type: "image_url", image_url: { url: `sha256:${HERE}` } },
          { type: "image_url", image_url: { url: `sha256:${GONE}` } },
        ],
      },
    ],
    images,
  } as unknown as Partial<CallAnswer>;
  server.use(http.get("/api/logs/llm/:id", () => HttpResponse.json(makeFullCall(over))));
  render(<CallDetail id={12} />);
  await screen.findByRole("heading", { level: 1 });
  // The timeline beside the call is fetched after it. Wait for it: a request still on its way when the file ends is
  // sent to the real network (127.0.0.1:3000, refused) once the mock server closes.
  await screen.findByRole("heading", { name: "Timeline" });
}

const stored = { sha256: HERE, session_id: "s-1", attachment_id: "att-1", name: "disk-graph.png", mime: "image/png", size: 49_152 };

describe("CallDetail: images in the messages", () => {
  it("shows a stored image with its name and size, and a click opens it from the attachment route", async () => {
    await openWith([stored]);
    const link = screen.getByRole("link", { name: /disk-graph\.png/ });
    expect(link).toHaveAttribute("href", "/api/chat/sessions/s-1/attachments/att-1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(within(link).getByRole("img")).toHaveAttribute("src", "/api/chat/sessions/s-1/attachments/att-1");
    expect(within(link).getByText("49.2 KB")).toBeInTheDocument();
  });

  it("an image the call does not list shows a chip saying it is no longer stored", async () => {
    await openWith([stored]);
    const chip = screen.getByText("no longer stored").closest(".fd-attach")!;
    expect(chip).toHaveClass("fd-attach-error");
    expect(within(chip as HTMLElement).getByText("image")).toBeInTheDocument();
    expect(document.querySelectorAll("img")).toHaveLength(1);
  });

  it("a call without an images field shows every image part as no longer stored", async () => {
    await openWith(undefined);
    expect(screen.getAllByText("no longer stored")).toHaveLength(2);
  });
});
