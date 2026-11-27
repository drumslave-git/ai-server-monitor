// The address: a hash path with an optional query, `#/logs/llm?status=error&model=x`. The path names the page and
// what it shows; the query holds the filters of a list, so a link to a filtered list, the back button and a copied
// address all keep them.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { decodeSegment } from "./ui";

/** The hash split into its decoded path segments and its query. */
export function parseHash(hash: string): { path: string[]; query: URLSearchParams } {
  const body = hash.replace(/^#\/?/, "");
  const at = body.indexOf("?");
  const path = at < 0 ? body : body.slice(0, at);
  return { path: path.split("/").filter(Boolean).map(decodeSegment), query: new URLSearchParams(at < 0 ? "" : body.slice(at + 1)) };
}

/** An address with a query: the pairs with a value, in the order given (an empty value is left out). */
export function withQuery(href: string, query: Record<string, string | number | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `${href}?${text}` : href;
}

const CHANGED = "asm:urlchange";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/** The filters of a list page, kept in the address: `keys` are the query names it knows, each "" when not set.
 *  `set` changes some of them and REPLACES the current history entry (typing in a search box or picking from a
 *  select makes no step of its own, so Back returns to where the page was opened from); a link to a filtered list
 *  is an ordinary navigation and does make one. A value of "" leaves the name out of the address. */
export function useUrlFilters<K extends string>(keys: readonly K[]): [Record<K, string>, (patch: Partial<Record<K, string>>) => void] {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const names = keys.join("\n");
  const values = useMemo(() => {
    const { query } = parseHash(hash);
    return Object.fromEntries(keys.map((key) => [key, query.get(key) ?? ""])) as Record<K, string>;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, names]);
  const set = useCallback((patch: Partial<Record<K, string>>) => {
    const current = window.location.hash;
    const at = current.indexOf("?");
    const params = new URLSearchParams(at < 0 ? "" : current.slice(at + 1));
    for (const [key, value] of Object.entries(patch) as [string, string | undefined][]) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const text = params.toString();
    const next = `${at < 0 ? current || "#/" : current.slice(0, at)}${text ? `?${text}` : ""}`;
    if (next === current) return;
    window.history.replaceState(null, "", next);
    // replaceState says nothing by itself: tell the pages that read the address
    window.dispatchEvent(new Event(CHANGED));
    window.dispatchEvent(new Event("hashchange"));
  }, []);
  return [values, set];
}

/** The text of a search box that follows the address: what is typed shows at once, the address takes it after a short
 *  pause (one history rewrite per word, not per key), and an address changed from outside (Back, a link) shows in the box. */
export function useSearchBox(value: string, commit: (text: string) => void, delayMs = 350): [string, (text: string) => void] {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (text.trim() === value) return;
    const timer = setTimeout(() => commit(text.trim()), delayMs);
    return () => clearTimeout(timer);
  }, [text, value, commit, delayMs]);
  return [text, setText];
}
