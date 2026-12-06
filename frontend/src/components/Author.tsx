// Write with AI and Fix with AI: each opens a new chat with the main model, as Explain does. The model tests its scripts with
// `check_test`; the owner opens a tested script in the check's editor from the chat, and nothing is saved until they save it there.
import { jobHref } from "./EntityRefs";

/** What a new chat starts with: a check to write (or improve: `slug` and the editor's `script`), or a failed run to fix. */
export type AuthorRequest =
  | { kind: "write"; request: string; slug: string | null; name?: string; script?: string }
  | { kind: "fix"; runId: number };

let pending: AuthorRequest | null = null;

/** Opens a new chat for `request`. */
export function startAuthor(request: AuthorRequest) {
  pending = request;
  location.hash = "#/chat/new";
}

/** The Chat page takes the request once when it opens (a reload does not repeat it). */
export function takeAuthor(): AuthorRequest | null {
  const request = pending;
  pending = null;
  return request;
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

/** Opens the check's editor (a new check's when `slug` is null) with `script` in it. */
export function openInEditor(next: PendingDraft) {
  draft = next;
  location.hash = next.slug ? jobHref(next.slug) : "#/jobs/new";
}
