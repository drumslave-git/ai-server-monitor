// Write with AI and Fix with AI: a chat with the main model embedded in the check's page (Write with AI) and in the page of a
// failed run (Fix with AI). It is an ordinary conversation, listed in Chat. The model writes the script with `check_test`, which
// tests it: on the check's page each one goes into the editor at once, from a run's page the owner opens one there. Nothing is
// saved until they save it in the editor.
import { checkPlace, placeConversation } from "../chat/conversation";
import { jobHref } from "./EntityRefs";

/** What a new conversation starts with: a check to write (or improve: `slug` and the editor's `script`), or a failed run to fix. */
export type AuthorRequest =
  | { kind: "write"; request: string; slug: string | null; name?: string; script?: string }
  | { kind: "fix"; runId: number };

/** How the conversation for `request` starts: the address, its body, and what its first message says until the server's own
 *  label comes (useConversation's `start`). */
export function authorStart(request: AuthorRequest): [url: string, body: unknown, label: string] {
  if (request.kind === "fix") return ["/api/chat/fix-run", { run_id: request.runId }, "Fix with AI"];
  const body = { request: request.request, slug: request.slug ?? undefined, name: request.name, script: request.script };
  return ["/api/chat/write-check", body, `Write with AI: ${request.request}`];
}

/** A script from a chat, for the editor of the check `slug` (null: a new check, called `name`). Not saved: the editor reads it
 *  when it opens. */
export type PendingDraft = { slug: string | null; script: string; name?: string | null };

let draft: PendingDraft | null = null;

export function setPendingDraft(next: PendingDraft | null) {
  draft = next;
}

/** The script waiting for the editor of the check `slug` (null: the new check page). */
export function getPendingDraft(slug: string | null): PendingDraft | null {
  return draft && draft.slug === slug ? draft : null;
}

/** Opens the check's editor (a new check's when `slug` is null) with `script` in it, and the conversation `session` it came
 *  from in its Write with AI card. */
export function openInEditor(next: PendingDraft, session?: string | null) {
  draft = next;
  if (session) placeConversation(checkPlace(next.slug), session);
  location.hash = next.slug ? jobHref(next.slug) : "#/jobs/new";
}
