// Hooks and the markdown renderer shared by the pages. Everything visible comes from ./kit.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useEffect, useState } from "react";
import { Prose, Rich, type Tone } from "./kit";

/** A status level; the kit calls it a tone. */
export type Level = Tone;

/** One segment of the address, decoded. A malformed escape (`%zz`) cannot be: the segment stays as typed, and the page
 *  says it does not know it, like any other unknown name. */
export function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Whether a media query matches, kept up to date as the window changes. */
export function useMatchMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Fetch `load()` now and every `intervalMs`; `reload` triggers it on demand. `load` is the one of the render in which
 *  the fetch starts: when it reads something that changes (a filter), name that in `deps` to fetch again with it. */
/** Reads of one thing that can overlap (a poll tick, a stream event, a switch of id): only the newest one asked for may
 *  write its answer, so an older, slower one never takes the newer answer's place. Ask before each read, check after it:
 *  `const isNewest = ask(); const d = await read(); if (isNewest()) set(d);`. An ask whose answer is not wanted (the
 *  thing was cleared) makes every read before it stale. */
export const newestRead = () => {
  let last = 0;
  return () => {
    const mine = ++last;
    return () => mine === last;
  };
};

/** newestRead for a component: one counter for all its reads of one thing, kept across renders. */
export const useNewestRead = () => useState(newestRead)[0];

export function usePoll<T>(load: () => Promise<T>, intervalMs: number, deps: readonly unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const ask = newestRead();
    const run = () => {
      const isNewest = ask();
      return load().then(
        (d) => {
          if (alive && isNewest()) {
            setData(d);
            setError(null);
          }
        },
        (e: Error) => alive && isNewest() && setError(e.message),
      );
    };
    void run();
    const timer = setInterval(run, intervalMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, intervalMs, ...deps]);
  return { data, error, reload: () => setTick((t) => t + 1) };
}

export function Markdown({ text }: { text: string }) {
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true }) as string);
  return <Prose html={html} />;
}

/** One line of markdown (`**bold**`, `code`), as inline markup: a headline or a clause the model wrote. */
export function InlineMarkdown({ text }: { text: string }) {
  return <Rich html={DOMPurify.sanitize(marked.parseInline(text, { async: false, gfm: true }) as string)} />;
}
