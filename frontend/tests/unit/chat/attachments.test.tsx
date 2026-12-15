// Chat attachments (ASM-46): files added by the button, a drop or a paste; the chips; the capability check that says
// "no images" before sending; the multipart send; a refused send that keeps everything; the bubbles of a reloaded thread.
import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerEvents, capabilitiesNo, sseResponse } from "../../mocks/fixtures/chat";
import { server } from "../../mocks/server";
import { renderChat } from "./render";

let created: string[] = [];
let revoked: string[] = [];

beforeEach(() => {
  created = [];
  revoked = [];
  let n = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const url = `blob:test/${n++}`;
    created.push(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  history.replaceState(null, "", "#/");
});

const picture = (name = "chart.png") => new File(["png-bytes"], name, { type: "image/png" });
const notes = (name = "notes.txt") => new File(["one\ntwo\n"], name, { type: "text/plain" });

const box = () => screen.getByRole("textbox", { name: "Message" });
const sendButton = () => screen.getByRole("button", { name: "send" });
const fileInput = () => document.querySelector<HTMLInputElement>("input[type=file]")!;
const pane = () => screen.getByRole("presentation", { name: "Conversation" });
const off = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";

/** What POST /api/chat/upload received: its text fields and the names of its files. */
type Upload = { fields: Record<string, string>; files: string[]; contentType: string | null };
function uploads(answer: () => Response | Promise<Response> = () => sseResponse(answerEvents())) {
  const seen: Upload[] = [];
  server.use(
    http.post("/api/chat/upload", async ({ request }) => {
      const form = await request.formData();
      const fields: Record<string, string> = {};
      const files: string[] = [];
      for (const [key, value] of form.entries()) {
        if (typeof value === "string") fields[key] = value;
        else files.push(`${key}:${value.name}`);
      }
      seen.push({ fields, files, contentType: request.headers.get("content-type") });
      return answer();
    }),
  );
  return seen;
}

const dropOf = (files: File[]) => ({
  dataTransfer: {
    files,
    items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
    types: ["Files"],
  },
});

describe("adding files", () => {
  it("the attach button opens the file dialog, and the files it gives become chips", async () => {
    const user = userEvent.setup();
    renderChat("#/chat/new");
    const click = vi.spyOn(fileInput(), "click");
    await user.click(screen.getByRole("button", { name: "attach files" }));
    expect(click).toHaveBeenCalled();
    expect(fileInput()).toHaveAttribute("multiple");
    await user.upload(fileInput(), [picture(), notes()]);
    expect(await screen.findByText("chart.png")).toBeInTheDocument();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
    // an image has its picture, a text file its icon; the size stands under the name
    expect(document.querySelector("img.fd-attach-thumb")).toHaveAttribute("src", created[0]);
    expect(document.querySelectorAll(".fd-attach-glyph")).toHaveLength(1);
    expect(screen.getByText("9 B")).toBeInTheDocument();
  });

  it("files dropped on the conversation are attached, and the overlay shows while they are dragged over it", async () => {
    renderChat("#/chat/new");
    expect(screen.queryByText("Drop files to attach")).not.toBeInTheDocument();
    fireEvent.dragEnter(pane(), dropOf([notes()]));
    expect(await screen.findByText("Drop files to attach")).toBeInTheDocument();
    fireEvent.drop(pane(), dropOf([notes("dropped.log")]));
    expect(await screen.findByText("dropped.log")).toBeInTheDocument();
    expect(screen.queryByText("Drop files to attach")).not.toBeInTheDocument();
  });

  it("a screenshot pasted into the message box is attached once and not pasted; plain text pastes as it did", async () => {
    renderChat("#/chat/new");
    // (a browser gives a pasted screenshot both as a file item and in `files`)
    const shot = picture("screenshot.png");
    const withFile = createEvent.paste(box(), {
      clipboardData: { files: [shot], items: [{ kind: "file", type: shot.type, getAsFile: () => shot }], types: ["Files"] },
    });
    fireEvent(box(), withFile);
    expect(withFile.defaultPrevented).toBe(true);
    expect(await screen.findByText("screenshot.png")).toBeInTheDocument();
    // one chip: the paste reaches the composer and the drop area around it, and only one of them attaches it
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.getAllByText("screenshot.png")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^remove / })).toHaveLength(1);
    const text = createEvent.paste(box(), { clipboardData: { files: [], items: [{ kind: "string", type: "text/plain" }], types: ["text/plain"], getData: () => "hello" } });
    fireEvent(box(), text);
    expect(text.defaultPrevented).toBe(false);
  });

  it("removing a chip drops the file and revokes its picture's URL; leaving the page revokes the rest", async () => {
    const user = userEvent.setup();
    const { unmount } = renderChat("#/chat/new");
    await user.upload(fileInput(), [picture("one.png"), picture("two.png"), notes()]);
    await screen.findByText("one.png");
    await user.click(screen.getByRole("button", { name: "remove one.png" }));
    expect(screen.queryByText("one.png")).not.toBeInTheDocument();
    expect(revoked).toEqual([created[0]]);
    await user.click(screen.getByRole("button", { name: "remove notes.txt" }));
    expect(revoked).toEqual([created[0]]);
    unmount();
    expect(revoked).toEqual([created[0], created[1]]);
  });

  it("the send button is on with files alone, and off again when the last one is removed", async () => {
    const user = userEvent.setup();
    renderChat("#/chat/new");
    expect(off(sendButton())).toBe(true);
    await user.upload(fileInput(), notes());
    await screen.findByText("notes.txt");
    expect(off(sendButton())).toBe(false);
    await user.click(screen.getByRole("button", { name: "remove notes.txt" }));
    expect(off(sendButton())).toBe(true);
  });
});

describe("images and a model that cannot read them", () => {
  it("asks the server when an image is added; text files ask nothing", async () => {
    const user = userEvent.setup();
    let asked = 0;
    server.use(
      http.get("/api/chat/capabilities", () => {
        asked++;
        return HttpResponse.json({ images: true, reason: "" });
      }),
    );
    renderChat("#/chat/new");
    await user.upload(fileInput(), notes());
    await screen.findByText("notes.txt");
    expect(asked).toBe(0);
    await user.upload(fileInput(), picture());
    await screen.findByText("chart.png");
    await waitFor(() => expect(asked).toBe(1));
    expect(off(sendButton())).toBe(false);
  });

  it("says why before sending: the image chip is refused, the reason shows, send is off until the image is removed", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/chat/capabilities", () => HttpResponse.json(capabilitiesNo)));
    renderChat("#/chat/new");
    await user.type(box(), "what is this?");
    await user.upload(fileInput(), [picture(), notes()]);
    expect(await screen.findByRole("alert")).toHaveTextContent(capabilitiesNo.reason);
    const chip = screen.getByText("chart.png").closest(".fd-attach")!;
    expect(chip).toHaveClass("fd-attach-error");
    expect(within(chip as HTMLElement).getByText(/refused/)).toBeInTheDocument();
    expect(screen.getByText("notes.txt").closest(".fd-attach")).not.toHaveClass("fd-attach-error");
    expect(off(sendButton())).toBe(true);
    await user.click(sendButton());
    await user.click(screen.getByRole("button", { name: "remove chart.png" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(off(sendButton())).toBe(false);
  });

  it("goes by the newest read of what the model takes when an older, slower one lands after it", async () => {
    const user = userEvent.setup();
    let asked = 0;
    let landed = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/chat/capabilities", async () => {
        asked++;
        if (asked > 1) return HttpResponse.json({ images: true, reason: "" });
        await gate;
        landed = true;
        return HttpResponse.json(capabilitiesNo);
      }),
    );
    renderChat("#/chat/new");
    await user.upload(fileInput(), picture());
    await waitFor(() => expect(asked).toBe(1));
    await user.upload(fileInput(), picture("chart2.png"));
    await waitFor(() => expect(asked).toBe(2));
    release();
    await waitFor(() => expect(landed).toBe(true));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(off(sendButton())).toBe(false);
  });

  it("when the capabilities cannot be read the image stays: the server decides at the send", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/chat/capabilities", () => HttpResponse.json({ detail: "boom" }, { status: 500 })));
    renderChat("#/chat/new");
    await user.upload(fileInput(), picture());
    await screen.findByText("chart.png");
    await waitFor(() => expect(off(sendButton())).toBe(false));
    expect(screen.getByText("chart.png").closest(".fd-attach")).not.toHaveClass("fd-attach-error");
  });
});

describe("sending files", () => {
  it("posts multipart to /api/chat/upload: the text, the session of the open conversation and every file", async () => {
    const user = userEvent.setup();
    const seen = uploads();
    renderChat("#/chat/s-disk");
    await screen.findByText("What is using the disk on host-a?");
    await user.type(box(), "  and this one?  ");
    await user.upload(fileInput(), [picture(), notes()]);
    await screen.findByText("notes.txt");
    await user.click(sendButton());
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].fields).toEqual({ message: "and this one?", session_id: "s-disk" });
    expect(seen[0].files).toEqual(["files:chart.png", "files:notes.txt"]);
    // (the browser sets the multipart boundary itself: no JSON content type)
    expect(seen[0].contentType).toMatch(/^multipart\/form-data/);
  });

  it("a new conversation sends no session_id, and files alone send no message", async () => {
    const user = userEvent.setup();
    const seen = uploads();
    renderChat("#/chat/new");
    await user.upload(fileInput(), notes());
    await screen.findByText("notes.txt");
    await user.click(sendButton());
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].fields).toEqual({});
    expect(seen[0].files).toEqual(["files:notes.txt"]);
  });

  it("the bubble shows the files at once, the composer clears and is one line again, and the reply streams in", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    uploads(async () => {
      await gate;
      return sseResponse(answerEvents());
    });
    renderChat("#/chat/new");
    await user.type(box(), "look{Shift>}{Enter}{/Shift}at these");
    await user.upload(fileInput(), [picture(), notes()]);
    await screen.findByText("notes.txt");
    await user.click(sendButton());
    // before the answer: the bubble has the picture (a link to the whole image) and the text file (the chips leave the composer once the server took them)
    await waitFor(() => expect(document.querySelector(".fd-msg-you")).not.toBeNull());
    expect(box()).toHaveValue("");
    const bubble = document.querySelector<HTMLElement>(".fd-msg-you")!;
    expect(within(bubble).getByRole("link", { name: /chart\.png/ })).toHaveAttribute("target", "_blank");
    expect(within(bubble).getByText("notes.txt")).toBeInTheDocument();
    release();
    await waitFor(() => expect(document.querySelector(".fd-composer .fd-attach")).toBeNull());
    expect(await screen.findByText("About 12 GB of memory is free.")).toBeInTheDocument();
    expect(document.querySelector(".fd-composer-expanded")).toBeNull();
  });

  it("a 422 keeps the text and the files, shows the reason in the composer and leaves no bubble behind", async () => {
    const user = userEvent.setup();
    const seen = uploads(() => HttpResponse.json({ detail: "backup.bin is neither text nor an image the model can read" }, { status: 422 }));
    renderChat("#/chat/new");
    await user.type(box(), "can you read it?");
    await user.upload(fileInput(), new File(["\u0000\u0001"], "backup.bin", { type: "application/octet-stream" }));
    await screen.findByText("backup.bin");
    await user.click(sendButton());
    const alert = await screen.findByText("backup.bin is neither text nor an image the model can read");
    expect(alert.closest(".fd-composer")).not.toBeNull();
    expect(seen).toHaveLength(1);
    expect(box()).toHaveValue("can you read it?");
    expect(screen.getByText("backup.bin").closest(".fd-composer")).not.toBeNull();
    expect(document.querySelector(".fd-msg")).toBeNull();
    // (the same files can be sent again, or taken away)
    expect(off(sendButton())).toBe(false);
    await user.click(screen.getByRole("button", { name: "remove backup.bin" }));
    expect(screen.queryByText("backup.bin")).not.toBeInTheDocument();
  });

  it("a failure that is not a 4xx shows in the thread like any answer that broke", async () => {
    const user = userEvent.setup();
    uploads(() => HttpResponse.json({ detail: "the service is down" }, { status: 503 }));
    renderChat("#/chat/new");
    await user.upload(fileInput(), notes());
    await screen.findByText("notes.txt");
    await user.click(sendButton());
    expect(await screen.findByText("the service is down")).toBeInTheDocument();
    expect(document.querySelector(".fd-msg-you")).not.toBeNull();
  });
});

describe("the thread after a reload", () => {
  it("shows what meta.attachments says: the picture opens the file in a new tab, a text chip has its size and lines", async () => {
    renderChat("#/chat/s-files");
    expect(await screen.findByText("Why is the disk graph flat after midnight?")).toBeInTheDocument();
    const bubble = screen.getByText("Why is the disk graph flat after midnight?").closest(".fd-msg")! as HTMLElement;
    const image = within(bubble).getByRole("link", { name: /disk-graph\.png/ });
    expect(image).toHaveAttribute("href", "/api/chat/sessions/s-files/attachments/att-1");
    expect(image).toHaveAttribute("target", "_blank");
    expect(image.querySelector("img")).toHaveAttribute("src", "/api/chat/sessions/s-files/attachments/att-1");
    expect(within(image).getByText("48.2 KB")).toBeInTheDocument();
    const text = within(bubble).getByRole("link", { name: /backup-notes\.txt/ });
    expect(text).toHaveAttribute("href", "/api/chat/sessions/s-files/attachments/att-2");
    expect(text.querySelector(".fd-attach-meta")).toHaveTextContent("1.8 KB · 42 lines");
  });

  it("a message of only a file renders without text, and its tooltip names the path the model was given", async () => {
    renderChat("#/chat/s-files");
    const inBubble = (links: HTMLElement[]) => links.find((l) => l.closest(".fd-msg"))!;
    const chip = inBubble(await screen.findAllByRole("link", { name: /nightly-backup/ }));
    expect(chip).toHaveAttribute("href", "/api/chat/sessions/s-files/attachments/att-3");
    expect(chip.querySelector(".fd-attach-meta")).toHaveTextContent("912 KB · 9,120 lines");
    const bubble = chip.closest(".fd-msg")!;
    expect(bubble.querySelector(".fd-msg-body")!.childNodes).toHaveLength(1);
    const tip = document.getElementById(chip.getAttribute("aria-describedby")!)!;
    expect(tip).toHaveTextContent("/tmp/asm-chat/s-files/att-3.log");
    // an inline file has no path to tell
    expect(inBubble(screen.getAllByRole("link", { name: /backup-notes/ }))).not.toHaveAttribute("aria-describedby");
  });

  it("after the answer is stored, the bubble is the stored one: the local picture's URL is let go", async () => {
    const user = userEvent.setup();
    uploads();
    server.use(
      http.get("/api/chat/sessions/s-new", () =>
        HttpResponse.json({
          id: "s-new",
          title: "Example new chat",
          channel: "web",
          created: 1,
          updated: 1,
          cards: [],
          messages: [
            { id: 1, ts: 1, role: "user", content: "see", meta: { attachments: [{ id: "att-9", name: "chart.png", size: 9, kind: "image", mime: "image/png", lines: null, sha256: "e".repeat(64), delivery: "image", path: null }] } },
            { id: 2, ts: 1, role: "assistant", content: "About 12 GB of memory is free.", meta: { trace_turn: "t-new" } },
          ],
        }),
      ),
    );
    renderChat("#/chat/new");
    await user.type(box(), "see");
    await user.upload(fileInput(), picture());
    await screen.findByText("chart.png");
    await user.click(sendButton());
    await waitFor(() => expect(document.querySelector("img[src='/api/chat/sessions/s-new/attachments/att-9']")).not.toBeNull());
    expect(revoked).toContain(created[0]);
  });
});
