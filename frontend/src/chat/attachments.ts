// Chat attachments (ASM-46): the shapes of the endpoints the generated types do not have yet, and the composer's
// list of files waiting to be sent.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useNewestRead } from "../ui";

/** One attachment of a stored user message (`meta.attachments`). */
export type StoredAttachment = {
  id: string;
  name: string;
  size: number;
  kind: "text" | "image";
  mime: string;
  lines: number | null;
  sha256: string;
  delivery: "inline" | "path" | "image";
  /** The path the model was told to read with its shell: only for delivery "path". */
  path: string | null;
};

/** GET /api/chat/capabilities: whether the main model reads images, and why not. */
export type ChatCapabilities = { images: boolean; reason: string };

/** An image of one LLM call (GET /api/logs/llm/{id}, `images`): the hashes that still match a stored attachment. */
export type CallImage = { sha256: string; session_id: string; attachment_id: string; name: string; mime: string; size: number };

/** The file of a stored attachment. */
export const attachmentUrl = (sessionId: string, attachmentId: string) => `/api/chat/sessions/${sessionId}/attachments/${attachmentId}`;

export const isImageFile = (file: File) => file.type.startsWith("image/");

/** A file the owner added to the message that is not sent yet. */
export type Pending = { key: string; file: File; image: boolean; url: string | null };

/** What a thread shows of an attachment: from the local file before a reload, from the stored one after. */
export type ThreadAttachment = {
  key: string;
  name: string;
  size: number;
  kind: "text" | "image";
  lines: number | null;
  /** Where a click opens the file (a new tab). */
  href: string;
  /** For an image, the picture. */
  thumb: string | null;
  /** More for the tooltip: the path the model was given. */
  hint: string | null;
};

export function storedToThread(sessionId: string, list: unknown): ThreadAttachment[] {
  if (!Array.isArray(list)) return [];
  return (list as StoredAttachment[]).map((a) => {
    const url = attachmentUrl(sessionId, a.id);
    return {
      key: a.id,
      name: a.name,
      size: a.size,
      kind: a.kind,
      lines: a.lines,
      href: url,
      thumb: a.kind === "image" ? url : null,
      hint: a.delivery === "path" && a.path ? `the model was given the path ${a.path}` : null,
    };
  });
}

export function pendingToThread(items: Pending[]): ThreadAttachment[] {
  return items.map((p) => ({
    key: p.key,
    name: p.file.name,
    size: p.file.size,
    kind: p.image ? "image" : "text",
    lines: null,
    href: p.url ?? "",
    thumb: p.image ? p.url : null,
    hint: null,
  }));
}

/** The files waiting in the composer. An image gets an object URL for its thumbnail; every URL is revoked when its
 *  file is removed and when the page goes. Adding an image asks the server whether the main model reads images:
 *  when it does not, `refused` is that reason and the images are the ones to remove. */
export function useAttachments() {
  const [items, setItems] = useState<Pending[]>([]);
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const live = useRef(new Set<string>());
  const count = useRef(0);
  const current = useRef<Pending[]>([]);
  current.current = items;

  // adds that overlap: only the newest read of what the model takes sets it
  const askCapabilities = useNewestRead();
  const add = useCallback((files: File[]) => {
    if (!files.length) return;
    const fresh = files.map((file): Pending => {
      const image = isImageFile(file);
      const url = image ? URL.createObjectURL(file) : null;
      if (url) live.current.add(url);
      return { key: `f${count.current++}`, file, image, url };
    });
    setItems((all) => [...all, ...fresh]);
    if (fresh.some((p) => p.image)) {
      const isNewest = askCapabilities();
      void api.get<ChatCapabilities>("/api/chat/capabilities").then(
        (c) => isNewest() && setCapabilities(c),
        () => undefined, // (the server decides at the send)
      );
    }
  }, [askCapabilities]);

  const revoke = (url: string | null) => {
    if (url && live.current.delete(url)) URL.revokeObjectURL(url);
  };

  const remove = useCallback((key: string) => {
    revoke(current.current.find((p) => p.key === key)?.url ?? null);
    setItems((all) => all.filter((p) => p.key !== key));
  }, []);

  /** Empties the list for a message that was sent: its URLs stay, the thread shows them until it is replaced. */
  const handOver = useCallback(() => setItems([]), []);

  /** Revokes every URL no file waiting in the composer uses (the thread was replaced by the stored one). */
  const sweep = useCallback(() => {
    const keep = new Set(current.current.map((p) => p.url));
    for (const url of [...live.current]) if (!keep.has(url)) revoke(url);
  }, []);

  useEffect(
    () => () => {
      for (const url of live.current) URL.revokeObjectURL(url);
      live.current.clear();
    },
    [],
  );

  const refused = items.some((p) => p.image) && capabilities && !capabilities.images ? capabilities.reason : null;
  return { items, add, remove, handOver, sweep, refused };
}
