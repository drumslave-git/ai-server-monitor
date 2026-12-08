// Flight Deck UI kit: every screen is built from these components and nothing else.
// The look lives in tokens.css and kit.css; a page never sets a colour, a font or a border itself.
// A part that is missing is added here first and then used (see README.md in this folder).
import "@fontsource/big-shoulders/800.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./tokens.css";
import "./kit.css";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FormEvent,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { GLYPHS, SPRITE, type IconName } from "./icons";
import { TrimTips } from "./trimtips";
export type { IconName } from "./icons";

// Interest invokers (a hint shown on hover, focus or long press) are native in Chromium 149+;
// elsewhere the interestfor polyfill adds them. It is loaded only where they are missing.
if (typeof HTMLButtonElement !== "undefined" && !("interestForElement" in HTMLButtonElement.prototype)) void import("interestfor");

/** ok = fine or on, warn = warning or waiting, crit = critical or failed, info = info or running, off = nothing to say. */
export type Tone = "ok" | "warn" | "crit" | "info" | "off";
/** What a cell of a strip can show: a tone, plain text colour, a scheduled run, the "now" mark, or empty. */
export type Cell = "ok" | "warn" | "crit" | "info" | "text" | "next" | "now" | "";

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");
const TONE_WORD: Record<Tone, string> = { ok: "ok", warn: "warning", crit: "critical", info: "info", off: "" };
const toneText = (tone: Tone | undefined) => (tone ? `fd-t-${tone}` : undefined);

/** Where a block sits in its parent's flex or grid: the only layout a component takes from outside.
 *  flex and width as in CSS; span: how many columns of a FormGrid it takes ("all": the whole line);
 *  toEnd: pushed to the far end of its row. */
type Place = { flex?: string; width?: string; span?: number | "all"; toEnd?: boolean };
function place({ flex, width, span, toEnd }: Place): CSSProperties | undefined {
  if (!flex && !width && !span && !toEnd) return undefined;
  return { flex, width, gridColumn: span === "all" ? "1 / -1" : span ? `span ${span}` : undefined, marginLeft: toEnd ? "auto" : undefined };
}

/** A step of the spacing scale (tokens.css): 1 = 4px, 2 = 8px, 3 = 12px, 4 = 16px, 5 = 20px, 6 = 24px. */
type Gap = 0 | 1 | 2 | 3 | 4 | 5 | 6;
const gapClass = (gap: Gap | undefined) => (gap === undefined ? undefined : `fd-gap-${gap}`);
type Align = "start" | "center" | "end" | "baseline";
const alignClass = (align: Align | undefined) => (align ? `fd-align-${align}` : undefined);

/** With onSubmit the block is a form (id lets a button outside it submit it). */
type AsForm = { id?: string; onSubmit?: (e: FormEvent<HTMLFormElement>) => void };

// ---- layout ----------------------------------------------------------------

/** The page: the rail beside the main part. It fills the window and does not scroll itself; its parts scroll. */
export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="fd">
      <IconSprite />
      <TrimTips />
      {children}
    </div>
  );
}

/** The root font size in pixels: every text of the kit is sized in rem, so this scales all of it (tokens.css
 *  says 16px until the page has been told the setting). */
export function setRootFontSize(px: number): void {
  document.documentElement.style.fontSize = `${px}px`;
}

/** One of the kit's icons (icons.tsx). It is decoration: the control it stands in carries the name. */
export function Icon({ name, size = 16 }: { name: IconName; size?: 16 | 20 | 24 }) {
  const Glyph = GLYPHS[name];
  return <Glyph size={size} aria-hidden="true" focusable="false" className="fd-icon" />;
}

/** The icons that HTML written as a string may use, drawn once as symbols (see iconButtonHtml). */
function IconSprite() {
  return (
    <svg className="fd-sprite" aria-hidden="true" focusable="false">
      {SPRITE.map((name) => {
        const Glyph = GLYPHS[name];
        return (
          <symbol key={name} id={`fd-icon-${name}`} viewBox="0 0 32 32">
            <Glyph size={32} />
          </symbol>
        );
      })}
    </svg>
  );
}

export type NavItem = { key: string; label: string; href: string; count?: number; icon?: IconName };

/** The navigation rail: brand, nav (icon and word each), and whatever stands at its foot (children). */
export function Rail({
  items,
  active,
  live,
  version,
  meters,
  children,
}: {
  items: NavItem[];
  active: string;
  /** Live updates connected: the lamp beside the mark. */
  live: boolean;
  /** The parts of the version ("v0.8.5", the commit), joined by dots with live or reconnecting. */
  version?: string[] | null;
  /** Gauges above the foot; at phone width a row of their own in the top bar. */
  meters?: ReactNode;
  children?: ReactNode;
}) {
  const list = useRef<HTMLElement>(null);
  // the list scrolls inside the rail in a short window: the current page is kept in view inside it (as `block: "nearest"`
  // would, but only the list moves, never the rail or the page)
  useLayoutEffect(() => {
    const place = () => {
      const nav = list.current;
      const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!nav || !current || nav.scrollHeight <= nav.clientHeight) return;
      const n = nav.getBoundingClientRect();
      const c = current.getBoundingClientRect();
      // the margin (scroll-padding-block in the CSS) leaves the edge strip on the gap and the start of the next page, not on the current one
      const margin = parseFloat(getComputedStyle(nav).scrollPaddingTop) || 0;
      const last = nav.scrollHeight - nav.clientHeight;
      let to = nav.scrollTop;
      if (c.top < n.top + margin) to += c.top - (n.top + margin);
      else if (c.bottom > n.bottom - margin) to += c.bottom - (n.bottom - margin);
      nav.scrollTop = Math.min(last, Math.max(0, to));
    };
    place();
    // the sizes are final once the fonts have loaded, and the list shrinks when the gauges and the automation box below it appear
    void document.fonts?.ready.then(place);
    const watch = typeof ResizeObserver === "undefined" || !list.current ? null : new ResizeObserver(place);
    if (list.current) watch?.observe(list.current);
    return () => watch?.disconnect();
  }, [active]);
  return (
    <>
      <aside className="fd-rail">
        <div className="fd-brand">
          <div className="fd-brand-mark">
            ASM
            <Lamp tone={live ? "ok" : "warn"} title={live ? "Live updates on" : "Reconnecting"} />
          </div>
          <span className="fd-meta">ai server monitor</span>
          <span className="fd-meta">
            <Parts>
              {version ?? []}
              {live ? "live" : "reconnecting"}
            </Parts>
          </span>
        </div>
        <nav ref={list} className="fd-nav" aria-label="Main">
          {items.map((item) => (
            <a key={item.key} className="fd-nav-item" href={item.href} aria-current={item.key === active ? "page" : undefined}>
              {item.icon && <Icon name={item.icon} />}
              <span>{item.label}</span>
              {item.count ? <Count>{item.count}</Count> : null}
            </a>
          ))}
        </nav>
        {meters && <div className="fd-gauges">{meters}</div>}
        {children && <div className="fd-auto">{children}</div>}
      </aside>
      <BottomBar items={items} active={active} />
    </>
  );
}

/** The phone's pages: one icon and a short word each, fixed at the foot of the screen.
 *  It stands in for the rail's list at phone width and is hidden beside it. Where the words do not all fit it scrolls
 *  sideways, with the current page in view. */
export function BottomBar({ items, active }: { items: NavItem[]; active: string }) {
  const bar = useRef<HTMLElement>(null);
  // the pages do not all fit a narrow phone: the bar scrolls sideways, and the current page is brought to its middle
  useLayoutEffect(() => {
    const place = () => {
      const nav = bar.current;
      const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (nav && current) nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
    };
    place();
    // the words are wider once the fonts have loaded
    void document.fonts?.ready.then(place);
  }, [active]);
  return (
    <nav ref={bar} className="fd-bottom" aria-label="Main">
      {items.map((item) => (
        <a key={item.key} className="fd-bottom-item" href={item.href} aria-current={item.key === active ? "page" : undefined}>
          {item.icon && <Icon name={item.icon} size={20} />}
          <span>{item.label}</span>
          {item.count ? <Count>{item.count}</Count> : null}
        </a>
      ))}
    </nav>
  );
}

/** The main part of the page. resetOn: when it changes (another page), whatever scrolls goes back to the top. */
export function Main({ resetOn, children }: { resetOn?: unknown; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    ref.current?.scrollTo(0, 0);
    document.scrollingElement?.scrollTo(0, 0);
  }, [resetOn]);
  return (
    <main ref={ref} className="fd-main">
      {children}
    </main>
  );
}

/** Whether a page head stays full where its scroller has too little to scroll. Compacting the head gives its scroller back the
 *  room the head gave up (the notes and padding), so the scroll range shrinks as the head does. Where the range left once the
 *  head is wholly compact is shorter than the shrink (--head-shrink), the page's end lies inside the shrink: there each step of
 *  the head moves the end, the scroll position follows it, and the page rocks at its end without being touched. The range
 *  left once compact is the same whatever the head's state at the moment (the range now, less what the head has still to give
 *  back), so the answer does not change with the scroll position. scrollHeight and clientHeight are whole pixels: 2px to spare. */
function headStays(head: HTMLElement, scroller: Element): boolean {
  const style = getComputedStyle(head);
  const px = (value: string) => parseFloat(value) || 0;
  // the compact padding: --space-3, as in @keyframes fd-head-compact
  const compactPad = px(style.getPropertyValue("--space-3"));
  const notes = [...head.querySelectorAll(":is(.fd-head-note, .fd-head-over .fd-meta)")].reduce((h, note) => h + note.getBoundingClientRect().height, 0);
  const toGive = notes + Math.max(0, px(style.paddingTop) - compactPad) + Math.max(0, px(style.paddingBottom) - compactPad);
  const rangeCompact = scroller.scrollHeight - scroller.clientHeight - toGive;
  return rangeCompact < px(style.getPropertyValue("--head-shrink")) + 2;
}

/** The head of a page. Write the title in normal case; actions go in as children.
 *  tools: a row under the title that belongs to the head (the filters of a list): it stays in view with it.
 *  fold: on a phone the tools fold behind one icon button with this name ("filters").
 *  The head stays at the top while the page scrolls and turns compact: no note, no meta, tighter padding (the title keeps its size).
 *  A page that would scroll less than the head's shrink once the head is compact keeps it full (headStays). */
export function PageHeader({
  title,
  note,
  back,
  meta,
  tools,
  fold,
  active,
  children,
}: {
  title: string;
  note?: ReactNode;
  back?: { label: string; href: string };
  meta?: ReactNode;
  tools?: ReactNode;
  fold?: string;
  /** With fold: how many of the folded filters are set; shown on the button, so a list opened by a link does not look unfiltered. */
  active?: number;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const toolsId = useId();
  const folds = Boolean(tools && fold);
  const ref = useRef<HTMLElement>(null);
  // Each scroll of the page's scroller (the one the head's compaction follows, --fd-page) settles, before that frame is drawn,
  // whether the head may turn compact there. The class is set on the element itself: React never changes this className.
  useEffect(() => {
    const head = ref.current;
    if (!head) return;
    const main = head.closest(".fd-main") ?? document.body;
    const onScroll = (event: Event) => {
      const scroller = event.target instanceof Element ? event.target : document.documentElement;
      if (!scroller.contains(head) && !main.contains(scroller)) return;
      if (getComputedStyle(scroller).scrollTimelineName !== "--fd-page") return;
      head.classList.toggle("fd-head-still", headStays(head, scroller));
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  return (
    <header ref={ref} className="fd-head fd-head-sticky">
      <div className="fd-head-text">
        {(back || meta) && (
          <div className="fd-head-over">
            {back && (
              <a className="fd-head-back" href={back.href}>
                ← {back.label}
              </a>
            )}
            {meta && <span className="fd-meta">{meta}</span>}
          </div>
        )}
        <h1>{title}</h1>
        {note && <p className="fd-head-note">{note}</p>}
      </div>
      {(children || folds) && (
        <div className="fd-head-actions">
          {children}
          {folds && (
            <div className="fd-head-fold">
              <IconButton icon="filter" label={fold!} count={active || undefined} aria-expanded={open} aria-controls={toolsId} onClick={() => setOpen(!open)} />
            </div>
          )}
        </div>
      )}
      {tools && (
        <div id={toolsId} className={cx("fd-head-tools", folds && "fd-head-tools-folds", open && "fd-head-tools-open")}>
          {tools}
        </div>
      )}
    </header>
  );
}

/** Panes side by side that fill the rest of the window and scroll each on its own (a list and what is open in it).
 *  On a phone they stand under each other and the page scrolls. stack: they stand under each other on a tablet too (761 to 1023 px),
 *  each scrolling on its own, for a page whose second pane would be left under 360 px beside the list (the rail takes 212 px of 768). */
export function Panes({ stack, children }: { stack?: boolean; children: ReactNode }) {
  return <div className={cx("fd-panes", stack && "fd-panes-stack")}>{children}</div>;
}

/** The columns of a page (README.md, "Layout system"). From the width class `from` up ("m": main 61rem (976px) and wider,
 *  where the narrowest lead and an assist fit side by side, for a form, an editor or a reading pane and its assist; "l": 1024px,
 *  for a table and its detail; "xl": 1440; "xxl": 2240) they stand side by side and each scrolls on its own; narrower they stand under each other
 *  and scroll together. A lead column takes the room, an assist column (Pane or Cols with `assist`) 24 to 40rem beside it.
 *  records: the lead is a table, kept to the records measure (54rem) so its rows read across; the detail stands beside it.
 *  "wide": a list that has no detail of a row (the jobs): its table takes the room of a table and its detail (54 + 1 + 40rem).
 *  "short": a table of few columns whose detail is the larger read (the benchmark runs): side by side the table starts from the
 *  narrowest lead (36rem) and the detail from its whole 40rem, so the detail is not left at 24rem beside a table that does not
 *  need the room.
 *  assist: this Cols is itself the assist column of the Cols it stands in.
 *  lead: a line over the columns, at the prose measure (what a Settings section is): the columns start under it side by
 *  side, so a lead column and its assist start at one line whatever the length of the line. */
export function Cols({ from, records, assist, lead, children }: { from: "m" | "l" | "xl" | "xxl"; records?: boolean | "wide" | "short"; assist?: boolean; lead?: ReactNode; children: ReactNode }) {
  const cols = (
    <div className={cx("fd-cols", `fd-cols-${from}`, records && "fd-cols-records", records === "wide" && "fd-cols-records-wide", records === "short" && "fd-cols-records-short", assist && "fd-col-assist")}>
      {children}
    </div>
  );
  if (!lead) return cols;
  return (
    <div className="fd-cols-led">
      <Text block dim>
        {lead}
      </Text>
      {cols}
    </div>
  );
}

/** Put in the lead column of Cols, or in the body of a lead Pane: where the assist column stands while the columns stack
 *  (Write with AI right under the script and its test run, a model's connection test right after its Connection group, the
 *  rest of the page after it). Side by side it is nothing. */
export function AssistSlot() {
  return <div className="fd-assist-slot" aria-hidden="true" />;
}

/** The root font size in px (16 where the page sets none, as in a test). */
export const rootPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/** The least width of an Overview card, in rem (kit.css .fd-overview: 22rem). */
const CARD_MIN_REM = 22;
/** The most columns of an Overview (kit.css .fd-overview: eight). */
const CARDS_MAX = 8;

/** The columns an Overview's cards stand in where they take more than one row: as many as the rows need, so the rows are
 *  as even as the count allows (4 cards where 3 fit stand 2 and 2, 5 where 4 fit 3 and 2) and no card stands alone in a
 *  last row while another split exists. Undefined while they take one row or the box is not measured: then the grid's own
 *  columns hold. An open card (it takes a whole row) is not counted. */
function useEvenColumns(ref: RefObject<HTMLElement | null>): number | undefined {
  const [cols, setCols] = useState<number>();
  const place = useCallback(() => {
    const el = ref.current;
    if (!el || !el.clientWidth) return setCols(undefined);
    const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
    const fit = Math.max(1, Math.min(CARDS_MAX, Math.floor((el.clientWidth + gap) / (CARD_MIN_REM * rootPx() + gap))));
    const n = [...el.children].filter((c) => !c.classList.contains("fd-card-open")).length;
    setCols(n > fit ? Math.ceil(n / Math.ceil(n / fit)) : undefined);
  }, [ref]);
  // the cards may change with any render (one added, one opened); the width with the window
  useLayoutEffect(() => place());
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(place);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref, place]);
  return cols;
}

/** Cards in as many columns as fit (each 22rem at least, eight at most); a card never grows to fill a row on its own.
 *  Where they take more than one row the rows are even: 4 cards where 3 fit stand 2 and 2, each an even share of the row.
 *  wide: a panel that reads across after the cards (the Dashboard's clock): under them, the cards sharing their row,
 *  while the place is narrower than 85rem (a card, the gap and a lane of the clock on one line); from there beside them,
 *  the cards a column of a quarter of the place. */
export function Overview({ label, wide, children }: { label?: string; wide?: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const cols = useEvenColumns(box);
  const cards = (
    <div
      ref={box}
      className="fd-overview"
      role={label ? "group" : undefined}
      aria-label={label}
      data-cols={cols}
      style={cols ? ({ "--overview-cols": cols } as CSSProperties) : undefined}
    >
      {children}
    </div>
  );
  if (!wide) return cards;
  return (
    <div className="fd-overview-wide">
      {cards}
      {wide}
    </div>
  );
}

/** One of the Panes, or a column of Cols. side: the narrow one at the left (a list of conversations, sections, domains);
 *  "wide" for a list whose rows carry more (the runs of a job). assist: the assist column of Cols (Write with AI,
 *  the detail of a row, a conversation's context), 24 to 40rem; "beside": it is shown only while it stands beside the
 *  lead (from the width class of its Cols up), for an assist that repeats what the page shows elsewhere too (the context
 *  of a conversation beside its thread).
 *  bare: no box of its own, for panels under each other. narrow: what stands in it keeps the form's reading width
 *  (a wide window does not stretch a panel's border past its fields). flow (with bare): its panels (the groups of a
 *  Section form, each a `FormGroup panel`) flow side by side in columns of `--form-col` or more, as many as fit, each at
 *  most `--form-max`; a part that is no panel (the section's note) takes the whole row. foot: stays at its foot (a composer, a save bar).
 *  resetOn: when it changes, the pane scrolls back to the top (another conversation, another record). endOn: when it
 *  changes, it scrolls to its end (a conversation that grows), but never past the owner's last question standing at its
 *  top, which stays there while the answer streams on; on a phone, where the page scrolls instead, the page does, the
 *  question standing under the page's sticky head. With onSubmit it is a form. */
export function Pane({
  side,
  assist,
  bare,
  narrow,
  flow,
  fit,
  label,
  title,
  meta,
  aside,
  foot,
  resetOn,
  endOn,
  id,
  onSubmit,
  drop,
  children,
}: {
  side?: boolean | "wide";
  assist?: boolean | "beside";
  bare?: boolean;
  narrow?: boolean;
  flow?: boolean;
  /** As wide as its widest table (a comparison of `Table fit`s), never wider than its place: its panels share that width. */
  fit?: boolean;
  /** Its name for assistive tech, when it has no title. */
  label?: string;
  title?: ReactNode;
  meta?: ReactNode;
  aside?: ReactNode;
  foot?: ReactNode;
  resetOn?: unknown;
  endOn?: unknown;
  /** Files can be dropped on the pane: `root` is what the drop handling (react-dropzone's getRootProps) puts on it,
   *  `over` is true while files are dragged over it (the overlay saying `label` shows). */
  drop?: { root: HTMLAttributes<HTMLElement>; over: boolean; label: string };
  children?: ReactNode;
} & AsForm) {
  const ref = useRef<HTMLDivElement>(null);
  /** The question a thread holds at its top while its answer streams on (see toThreadEnd); another conversation (resetOn) lets go. */
  const held = useRef<string | null>(null);
  useLayoutEffect(() => {
    ref.current?.scrollTo(0, 0);
    held.current = null;
  }, [resetOn]);
  useEffect(() => {
    const el = ref.current;
    if (endOn !== undefined && el) held.current = toThreadEnd(el, held.current);
  }, [endOn]);
  const className = cx("fd-pane", side && "fd-pane-side", side === "wide" && "fd-pane-side-wide", assist && "fd-col-assist", assist === "beside" && "fd-col-beside", bare && "fd-pane-bare", narrow && "fd-pane-narrow", flow && "fd-pane-flow", fit && "fd-pane-fit", endOn !== undefined && "fd-pane-thread");
  const body = (
    <>
      {(title || aside) && (
        <div className="fd-panel-head">
          {(title || meta) && (
            <div className="fd-panel-title">
              {title && <h2>{title}</h2>}
              {meta && <span className="fd-meta">{meta}</span>}
            </div>
          )}
          {aside && <div className="fd-panel-aside">{aside}</div>}
        </div>
      )}
      <div ref={ref} className="fd-pane-scroll">
        {children}
      </div>
      {foot && <div className="fd-pane-foot">{foot}</div>}
      {drop?.over && <DropOverlay label={drop.label} />}
    </>
  );
  if (onSubmit)
    return (
      <form id={id} className={className} aria-label={label} onSubmit={onSubmit}>
        {body}
      </form>
    );
  return (
    <section {...drop?.root} id={id} className={className} aria-label={label}>
      {body}
    </section>
  );
}

/** A thread that grew (or was opened) scrolls to its end, but never past the owner's last message standing at its top: a
 *  long answer is read from its question down, and a conversation of one question opens at its top, its title in view.
 *  Once the answer has outgrown the view and the question stands held at the top, the answer streams on below it and the
 *  thread is not scrolled again (whoever scrolls down to read on is not pulled back) until a new question comes.
 *  `body` is the pane's scrolling body; on a phone the page scrolls instead, under the page's sticky head. `held` names
 *  the question held at the top by the last call (its place among the questions and its text: the messages are drawn
 *  again when the stored thread replaces the streamed one, and another conversation reuses them); it returns the one
 *  held now (null: it went to the end). */
function toThreadEnd(body: HTMLElement, held: string | null): string | null {
  const own = getComputedStyle(body).overflowY === "auto";
  const scroller = own ? body : document.scrollingElement;
  if (!scroller) return null;
  const end = scroller.scrollHeight - scroller.clientHeight;
  const asks = body.querySelectorAll<HTMLElement>(".fd-msg-you");
  const last = asks[asks.length - 1];
  if (!last) {
    scroller.scrollTo(0, end);
    return null;
  }
  const name = `${asks.length}\n${last.textContent}`;
  if (name === held) return held;
  // what must stay in view: the last question, or the whole pane (its title) when that question is the first message
  const first = body.querySelector(".fd-msg") === last;
  const mark = first ? (own ? body : (body.closest<HTMLElement>(".fd-pane") ?? body)) : last;
  const top = own ? mark.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop : mark.getBoundingClientRect().top + scroller.scrollTop;
  const head = own ? 0 : (document.querySelector(".fd-main > .fd-head-sticky")?.getBoundingClientRect().height ?? 0);
  // (the gap above it: the thread's scroll padding, --space-3)
  const at = Math.max(0, first && own ? 0 : top - head - 12);
  scroller.scrollTo(0, Math.min(end, at));
  return at < end ? name : null;
}

/** Covers the pane while files are dragged over it. It takes no pointer, so the drag is not interrupted. */
export function DropOverlay({ label }: { label: string }) {
  return (
    <div className="fd-drop" role="status">
      <span className="fd-drop-label">
        <Icon name="attach" size={20} />
        {label}
      </span>
    </div>
  );
}

/** A section of the page (note: a line under the title; children: its buttons). */
export function SectionHead({ title, note, children }: { title: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="fd-section-head">
      <div className="fd-section-text">
        <h2>{title}</h2>
        {note && <p className="fd-head-note">{note}</p>}
      </div>
      {children && <div className="fd-actions">{children}</div>}
    </div>
  );
}

/** A box on the page. Its body is ruled lines (Row, Table, Fold, Finding, List) and padded parts (Pad), in any order. */
export function Panel({
  title,
  meta,
  note,
  aside,
  hazard,
  pad,
  inset,
  id,
  children,
  ...where
}: {
  /** An anchor to scroll to. */
  id?: string;
  title?: ReactNode;
  /** A mono line beside the title: data about the panel's content (a count, a time), never a sentence. */
  meta?: ReactNode;
  /** A sentence on how to read the panel ("the median of 3 attempts, the lowest and highest in brackets"): sans and dim,
   *  under the head. */
  note?: ReactNode;
  /** Controls at the right end of the head. */
  aside?: ReactNode;
  /** The stripe for something that waits on the owner. */
  hazard?: "warn" | "crit";
  /** The whole body is one Pad (prose, a form). */
  pad?: boolean;
  /** Sit on the page ground: a card inside another panel. */
  inset?: boolean;
  children?: ReactNode;
} & Place) {
  // a panel whose body is a list of cards (a form's list of entries) takes a whole row of a flow form and is no group of it
  const cards = Children.toArray(children).some((child) => isValidElement(child) && child.type === Cards);
  return (
    <section id={id} className={cx("fd-panel", inset && "fd-panel-inset", cards && "fd-panel-cards")} style={place(where)}>
      {hazard && <Hazard tone={hazard} />}
      {(title || aside) && (
        <div className="fd-panel-head">
          {(title || meta) && (
            <div className="fd-panel-title">
              {title && <h2>{title}</h2>}
              {meta && <span className="fd-meta">{meta}</span>}
            </div>
          )}
          {aside && <div className="fd-panel-aside">{aside}</div>}
        </div>
      )}
      {note && <p className="fd-panel-note">{note}</p>}
      {pad ? <Pad>{children}</Pad> : children}
    </section>
  );
}

/** A padded part of a panel: its children under each other. */
export function Pad({ gap, children, ...where }: { gap?: Gap; children: ReactNode } & Place) {
  return (
    <div className={cx("fd-panel-pad", gapClass(gap))} style={place(where)}>
      {children}
    </div>
  );
}

/** One line of a panel, ruled off from the one above. Its children stand side by side and wrap.
 *  column: under each other instead. sticky: stays at the foot of the window while its panel is in view
 *  (the composer of a thread). label names it for assistive tech: an article of its own. */
export function Row({
  current,
  column,
  gap,
  align,
  nowrap,
  sticky,
  label,
  ref,
  id,
  onSubmit,
  children,
}: {
  current?: boolean;
  column?: boolean;
  gap?: Gap;
  align?: Align;
  nowrap?: boolean;
  sticky?: boolean;
  label?: string;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
} & AsForm) {
  const className = cx("fd-row", column && "fd-row-col", nowrap && "fd-flex-nowrap", sticky && "fd-row-sticky", gapClass(gap), alignClass(align));
  const current_ = current ? "true" : undefined;
  if (onSubmit)
    return (
      <form id={id} className={className} aria-current={current_} onSubmit={onSubmit}>
        {children}
      </form>
    );
  if (label)
    return (
      <article ref={ref} id={id} className={className} aria-current={current_} aria-label={label}>
        {children}
      </article>
    );
  return (
    <div ref={ref as Ref<HTMLDivElement>} id={id} className={className} aria-current={current_}>
      {children}
    </div>
  );
}

export function Hazard({ tone = "warn" }: { tone?: "warn" | "crit" }) {
  return <div className={cx("fd-hazard", tone === "crit" && "fd-hazard-crit")} aria-hidden />;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="fd-empty">{children}</p>;
}

/** A line the owner has to read before going on, with its action as children. */
export function Notice({ title, children, action, tone }: { title?: ReactNode; children?: ReactNode; action?: ReactNode; tone?: "warn" | "crit" }) {
  return (
    <div className={cx("fd-notice", tone && `fd-notice-${tone}`)} role="status">
      <div className="fd-notice-text">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action}
    </div>
  );
}

/** The top of the dashboard: one status word, the sentence under it, its buttons (children), and counters beside (aside).
 *  meta: a line over all of it, the counters' width included, so it stays one line where it can.
 *  compact: one of several side by side (a smaller word; the headline is a second-level heading). */
export function Hero({
  meta,
  status,
  word,
  tone,
  headline,
  compact,
  children,
  aside,
}: {
  meta?: ReactNode;
  compact?: boolean;
  /** A Status shown above the word while something is in progress. */
  status?: ReactNode;
  word?: ReactNode;
  tone?: Tone;
  headline: ReactNode;
  children?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className={cx("fd-hero", compact && "fd-hero-compact")}>
      {meta && <span className="fd-meta">{meta}</span>}
      <div className="fd-hero-body">
        <div className="fd-hero-text">
          {status}
          {word && <span className={cx("fd-hero-word", toneText(tone))}>{word}</span>}
          {compact ? <h2 className="fd-hero-headline">{headline}</h2> : <h1 className="fd-hero-headline">{headline}</h1>}
          {children}
        </div>
        {aside}
      </div>
    </div>
  );
}

/** Buttons side by side. fill: the buttons of each line share its width (a link keeps its own), so a row that wraps in a
 *  narrow column stands as an even block instead of a ragged one. */
export function Actions({ children, fill, ...where }: { children: ReactNode; fill?: boolean } & Place) {
  return (
    <div className={cx("fd-actions", fill && "fd-actions-fill")} style={place(where)}>
      {children}
    </div>
  );
}

/** What the marks of a strip mean: a row of plain Status items. */
export function Legend({ children, ...where }: { children: ReactNode } & Place) {
  return (
    <div className="fd-legend" style={place(where)}>
      {children}
    </div>
  );
}

/** Children side by side that wrap on a narrow screen (panels in a row, a list beside its detail).
 *  stretch: all as tall as the tallest. */
export function Split({ stretch, id, onSubmit, children }: { stretch?: boolean; children: ReactNode } & AsForm) {
  const className = cx("fd-split", stretch && "fd-split-stretch");
  if (onSubmit)
    return (
      <form id={id} className={className} onSubmit={onSubmit}>
        {children}
      </form>
    );
  return (
    <div id={id} className={className}>
      {children}
    </div>
  );
}

/** Small things side by side on one line that wraps: controls, a status beside its note, fields in a row.
 *  between: the first at the start, the last at the end. */
export function Inline({
  gap,
  align,
  between,
  nowrap,
  children,
  ...where
}: { gap?: Gap; align?: Align; between?: boolean; nowrap?: boolean; children: ReactNode } & Place) {
  return (
    <div className={cx("fd-inline", between && "fd-inline-between", nowrap && "fd-flex-nowrap", gapClass(gap), alignClass(align))} style={place(where)}>
      {children}
    </div>
  );
}

/** Content that scrolls inside a height limit (CSS length) instead of stretching the page.
 *  endOn: when it changes, the box scrolls to its end (a conversation that grows), the page stays where it is.
 *  label: its name for assistive tech (a region). */
export function Scroll({ max, endOn, label, children }: { max: string; endOn?: unknown; label?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (endOn !== undefined && el) el.scrollTo(0, el.scrollHeight);
  }, [endOn]);
  return (
    <div ref={ref} className="fd-scroll" style={{ maxHeight: max }} role={label ? "region" : undefined} aria-label={label}>
      {children}
    </div>
  );
}

/** A small heading over what it names. */
export function Labeled({ label, children, ...where }: { label: ReactNode; children: ReactNode } & Place) {
  return (
    <div className="fd-labeled" style={place(where)}>
      <h3 className="fd-sub">{label}</h3>
      {children}
    </div>
  );
}

/** A part of the page whose changes are read out (a test's result appearing). Empty, it takes no room. */
export function Live({ children }: { children?: ReactNode }) {
  return (
    <div className="fd-live" role="status" aria-live="polite">
      {children}
    </div>
  );
}

/** A window over the page that must be answered: its title, then fields and an Actions row.
 *  It is open while it is rendered; onClose is called when it closes (Esc included). */
export function Dialog({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="fd-dialog" aria-labelledby={titleId} onClose={onClose}>
      <div className="fd-dialog-body">
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

/** A modal <dialog> that opens when it mounts. Closing goes through dialog.close(), so the browser gives
 *  focus back to the control that opened it. */
function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return ref;
}

/** A question before something that cannot be taken back (delete, reset). The safe answer has the focus;
 *  Esc is the same as "cancel". onConfirm runs only for the confirm button; onClose runs either way. */
/** A dialog's buttons, at its foot on the right: the safe answer first (cancel, close), the main action last.
 *  `start`: an action apart from the answer (delete), at the start of the row. */
export function DialogActions({ start, children }: { start?: ReactNode; children: ReactNode }) {
  return (
    <div className="fd-actions fd-dialog-actions">
      {start && <div className="fd-dialog-start">{start}</div>}
      <div className="fd-dialog-answer">{children}</div>
    </div>
  );
}

export function Confirm({
  title,
  confirm,
  variant = "danger",
  onConfirm,
  onClose,
  children,
}: {
  title: ReactNode;
  /** The confirm button's words: "delete", "reset". */
  confirm: string;
  variant?: "danger" | "warn" | "primary";
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const ref = useModal();
  const titleId = useId();
  const textId = useId();
  const closed = () => {
    const dialog = ref.current;
    const yes = dialog?.returnValue === "yes";
    if (dialog) dialog.returnValue = "";
    if (yes) onConfirm();
    onClose();
  };
  return (
    <dialog ref={ref} className="fd-dialog" aria-labelledby={titleId} aria-describedby={children ? textId : undefined} onClose={closed}>
      <form method="dialog" className="fd-dialog-body">
        <h2 id={titleId}>{title}</h2>
        {children && <div id={textId}>{children}</div>}
        <DialogActions>
          <button className={buttonClass({})} value="" autoFocus>
            cancel
          </button>
          <button className={buttonClass({ variant })} value="yes">
            {confirm}
          </button>
        </DialogActions>
      </form>
    </dialog>
  );
}

export type PickerItem = { value: string; title: ReactNode; meta?: ReactNode; /** What the filter looks in. */ text: string };
export type PickerGroup = { label: string; items: PickerItem[] };

/** A dialog to pick one thing from a long list: a filter box over the things in their groups.
 *  Picking closes it; onClose runs either way. */
export function Picker({
  title,
  groups,
  onPick,
  onClose,
  filterLabel = "filter",
  empty = "Nothing to pick.",
}: {
  title: ReactNode;
  groups: PickerGroup[];
  onPick: (value: string) => void;
  onClose: () => void;
  filterLabel?: string;
  empty?: ReactNode;
}) {
  const ref = useModal();
  const titleId = useId();
  const filterId = useId();
  const [filter, setFilter] = useState("");
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter((it) => words.every((w) => it.text.toLowerCase().includes(w))) }))
    .filter((g) => g.items.length);
  const count = shown.reduce((n, g) => n + g.items.length, 0);
  const pick = (value: string) => {
    onPick(value);
    ref.current?.close();
  };
  return (
    <dialog ref={ref} className="fd-dialog fd-dialog-wide" aria-labelledby={titleId} onClose={onClose}>
      <div className="fd-dialog-body">
        <h2 id={titleId}>{title}</h2>
        <div className="fd-field fd-picker-filter">
          <label className="fd-field-label" htmlFor={filterId}>
            {filterLabel}
          </label>
          <input id={filterId} className="fd-input" type="search" autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" />
        </div>
        <div className="fd-sr" role="status">
          {filter ? `${count} found` : ""}
        </div>
        <div className="fd-picker">
          {shown.length === 0 && <div className="fd-empty">{groups.some((g) => g.items.length) ? "Nothing matches." : empty}</div>}
          {shown.map((g) => (
            <section key={g.label} className="fd-picker-group" aria-label={g.label}>
              <h3 className="fd-picker-head">{g.label}</h3>
              <div className="fd-list">
                {g.items.map((it) => (
                  <div key={it.value} className="fd-item">
                    <button type="button" className="fd-item-main" onClick={() => pick(it.value)}>
                      <span className="fd-item-body">
                        <span className="fd-item-title">{it.title}</span>
                        {it.meta && <span className="fd-meta">{it.meta}</span>}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <DialogActions>
          <button type="button" className={buttonClass({})} onClick={() => ref.current?.close()}>
            close
          </button>
        </DialogActions>
      </div>
    </dialog>
  );
}

export type SortableEntry = {
  id: string;
  /** Plain words for what is read out and for the controls' names. */
  name: string;
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
};

/** A list whose order matters and can be changed: drag a row by its number (mouse or touch), pick it up
 *  with the keyboard (space, arrows, space; Esc cancels), or use its "up" and "down" buttons.
 *  onMove gets the old and the new index; onRemove, when given, adds a "remove" button to each row. */
export function SortableList({
  label,
  items,
  onMove,
  onRemove,
}: {
  /** What the list holds, for screen readers: "jobs of Health". */
  label: string;
  items: SortableEntry[];
  onMove: (from: number, to: number) => void;
  onRemove?: (id: string) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const [said, setSaid] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const refocus = useRef<{ id: string; which: "up" | "down" } | null>(null);
  const at = (id: UniqueIdentifier) => items.findIndex((it) => it.id === id);
  const name = (id: UniqueIdentifier) => items[at(id)]?.name ?? String(id);
  const place = (index: number) => `position ${index + 1} of ${items.length}`;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${name(active.id)}, ${place(at(active.id))}.`,
    onDragOver: ({ active, over }) => (over ? `${name(active.id)} is over ${place(at(over.id))}.` : `${name(active.id)} is outside the list.`),
    onDragEnd: ({ active, over }) => (over ? `${name(active.id)} dropped at ${place(at(over.id))}.` : `${name(active.id)} dropped where it was.`),
    onDragCancel: ({ active }) => `Moving ${name(active.id)} was cancelled; it stays at ${place(at(active.id))}.`,
  };
  const dragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) onMove(at(active.id), at(over.id));
  };
  const step = (index: number, by: -1 | 1) => {
    const to = index + by;
    if (to < 0 || to >= items.length) return;
    refocus.current = { id: items[index].id, which: by < 0 ? "up" : "down" };
    setSaid("");
    onMove(index, to);
    window.setTimeout(() => setSaid(`${items[index].name} is now at ${place(to)}.`), 500);
  };
  useLayoutEffect(() => {
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-sort-id="${CSS_ESCAPE(want.id)}"]`);
    const buttons = row ? [...row.querySelectorAll<HTMLButtonElement>("button[data-step]")] : [];
    const same = buttons.find((b) => b.dataset.step === want.which && !b.ariaDisabled);
    (same ?? buttons.find((b) => !b.ariaDisabled))?.focus();
  });
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={dragEnd}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: "To move this row, press space, then the up and down arrows, then space to drop it. Escape cancels.",
        },
      }}
    >
      <SortableContext items={items.map((it) => it.id)} strategy={verticalListSortingStrategy}>
        <div ref={listRef} className="fd-sort" role="list" aria-label={label}>
          {items.map((it, i) => (
            <SortableRow key={it.id} entry={it} index={i} count={items.length} onStep={(by) => step(i, by)} onRemove={onRemove} />
          ))}
        </div>
      </SortableContext>
      <div className="fd-sr" role="status">
        {said}
      </div>
    </DndContext>
  );
}

/** The global CSS (dnd-kit's CSS helper has the same name). */
const CSS_ESCAPE = (value: string) => globalThis.CSS.escape(value);

/** Where the row at `index` stands while the row at `from` is held over `to` (no move: where it is). */
function movedPosition(index: number, from: number, to: number) {
  if (from < 0 || to < 0 || from === to) return index;
  if (index === from) return to;
  if (from < index && index <= to) return index - 1;
  if (to <= index && index < from) return index + 1;
  return index;
}

function SortableRow({
  entry,
  index,
  count,
  onStep,
  onRemove,
}: {
  entry: SortableEntry;
  index: number;
  count: number;
  onStep: (by: -1 | 1) => void;
  onRemove?: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging, activeIndex, overIndex } = useSortable({ id: entry.id });
  const look: CSSProperties = { transform: CSS.Translate.toString(transform), transition };
  // while a row is being moved, every number shows where its row stands now, from the top
  const shown = movedPosition(index, activeIndex, overIndex);
  return (
    <div ref={setNodeRef} className={cx("fd-sort-item", isDragging && "fd-sort-dragging")} style={look} role="listitem" data-sort-id={entry.id}>
      <button
        ref={setActivatorNodeRef}
        type="button"
        className="fd-sort-handle"
        {...attributes}
        {...listeners}
        aria-label={`Move ${entry.name}, ${shown + 1} of ${count}`}
        aria-pressed={isDragging}
      >
        {String(shown + 1).padStart(2, "0")}
      </button>
      <span className="fd-sort-body">
        <span className="fd-item-title">{entry.title}</span>
        {entry.meta && <span className="fd-meta">{entry.meta}</span>}
      </span>
      {entry.trailing && <span className="fd-sort-trailing">{entry.trailing}</span>}
      <span className="fd-sort-buttons">
        <IconButton icon="moveUp" small data-step="up" disabled={shown === 0} onClick={() => onStep(-1)} label={`move ${entry.name} up`} hint="Move up" />
        <IconButton icon="moveDown" small data-step="down" disabled={shown === count - 1} onClick={() => onStep(1)} label={`move ${entry.name} down`} hint="Move down" />
        {onRemove && <IconButton icon="close" small onClick={() => onRemove(entry.id)} label={`remove ${entry.name}`} hint="Take out" />}
      </span>
    </div>
  );
}

/** Controls in a row above a list: filters, a search box, bulk buttons.
 *  side: what stands over the side pane of Panes (a search box), exactly as wide as it; the rest then
 *  lines up with the main pane. */
export function Toolbar({ side, children }: { side?: ReactNode; children: ReactNode }) {
  if (side === undefined) return <div className="fd-toolbar">{children}</div>;
  return (
    <div className="fd-toolbar fd-toolbar-panes">
      <div className="fd-toolbar-side">{side}</div>
      <div className="fd-toolbar fd-toolbar-main">{children}</div>
    </div>
  );
}

/** Fields in columns that collapse to one on a narrow screen. */
export function FormGrid({ children }: { children: ReactNode }) {
  return <div className="fd-form">{children}</div>;
}

/** A form of named groups: the title, an optional line or more (notes) under it, then the group's fields flowing
 *  in rows as wide as the pane allows (a group with fewer fields leaves no hole).
 *  The form keeps a readable width in a wide window. Put FormGroup in FormGroups. */
export function FormGroups({ children }: { children: ReactNode }) {
  return <div className="fd-form-groups">{children}</div>;
}
/** notes: what the group is and how to fill it, under its title, read before its fields; actions: buttons that act
 *  on the fields above (test the connection, load the tools), in a row under them; result: what they said
 *  (TestLines), under the row, read out as it appears; log: the steps they took, under the result and not read out
 *  (it changes too often). panel: the group is a panel of its own, its title on the band (the groups of a form that
 *  stands on the page, in a `Pane flow`, without FormGroups); without it the group is a section of the panel it stands
 *  in, its title over a hairline (never a frame in a frame). */
export function FormGroup({ title, notes, actions, result, log, panel, children }: { title: string; notes?: string[]; actions?: ReactNode; result?: ReactNode; log?: ReactNode; panel?: boolean; children: ReactNode }) {
  const body = (
    <>
      {notes?.map((note) => (
        <Text key={note} dim block>
          {note}
        </Text>
      ))}
      <div className="fd-form-cols">{children}</div>
      {actions && (
        <div className="fd-form-actions">
          <Actions>{actions}</Actions>
          <Live>{result}</Live>
          {log}
        </div>
      )}
    </>
  );
  if (panel) {
    return (
      <section className="fd-panel" aria-label={title}>
        <div className="fd-panel-head">
          <div className="fd-panel-title">
            <h3>{title}</h3>
          </div>
        </div>
        <div className="fd-panel-pad">{body}</div>
      </section>
    );
  }
  return (
    <section className="fd-form-group" aria-label={title}>
      <h3 className="fd-form-group-title">{title}</h3>
      {body}
    </section>
  );
}
/** Fields flowing in rows as a FormGroup lays them out, where a group title would repeat the panel's (the name
 *  and slug over a check's script). */
export function FormCols({ children }: { children: ReactNode }) {
  return <div className="fd-form-cols">{children}</div>;
}
/** A field of a FormGroup that takes the whole row (a text of several lines, JSON). */
export function FormWide({ children }: { children: ReactNode }) {
  return <div className="fd-form-wide">{children}</div>;
}

// ---- controls ---------------------------------------------------------------

type ButtonLook = { variant?: "default" | "primary" | "warn" | "danger" | "link"; block?: boolean };
const buttonClass = ({ variant, block }: ButtonLook) =>
  cx("fd-btn", variant && variant !== "default" && `fd-btn-${variant}`, block && "fd-btn-block");
/** What a control takes from the page: everything of its element except the look. */
type NoLook<T> = Omit<T, "className" | "style">;

/** Labels are lowercase verbs. Primary at most once per panel; warn is for something that changes the server;
 *  danger deletes something for good. */
/** icon: an icon before the word, for the one main action of a page (save, new conversation).
 *  cut: its word may be cut with an ellipsis where its line is shorter (a long name as a link; the trim tooltip shows it whole). */
export function Button({
  variant,
  block,
  icon,
  cut,
  type = "button",
  toEnd,
  children,
  ...rest
}: ButtonLook & { icon?: IconName; cut?: boolean } & Pick<Place, "toEnd"> & NoLook<ButtonHTMLAttributes<HTMLButtonElement>>) {
  return (
    <button {...rest} type={type} className={cx(buttonClass({ variant, block }), cut && "fd-btn-cut")} style={place({ toEnd })}>
      {icon && <Icon name={icon} />}
      {cut ? <span className="fd-btn-text">{children}</span> : children}
    </button>
  );
}

/** A link that looks like a button. icon: as for Button. */
export function LinkButton({ variant, block, icon, children, ...rest }: ButtonLook & { icon?: IconName } & NoLook<AnchorHTMLAttributes<HTMLAnchorElement>>) {
  return (
    <a {...rest} className={buttonClass({ variant, block })}>
      {icon && <Icon name={icon} />}
      {children}
    </a>
  );
}

/** A button that shows only an icon: for actions repeated on every item or standing in a toolbar
 *  (run, copy, delete, test, select all). label is its name, read out and shown as a hint on hover,
 *  focus or long press; hint, when given, is a longer hint shown instead (the name stays label).
 *  count: a number shown beside the icon (how many it acts on). small: for a row or a code block. */
export function IconButton({
  icon,
  label,
  hint,
  count,
  variant,
  small,
  type = "button",
  toEnd,
  disabled,
  onClick,
  ...rest
}: {
  icon: IconName;
  label: string;
  hint?: string;
  count?: number;
  variant?: "default" | "primary" | "warn" | "danger";
  small?: boolean;
} & Pick<Place, "toEnd"> &
  Omit<NoLook<ButtonHTMLAttributes<HTMLButtonElement>>, "children" | "title" | "aria-label">) {
  const hintId = useId();
  const name = count === undefined ? label : `${label} (${count})`;
  const describes = hint !== undefined && hint.toLowerCase() !== name.toLowerCase();
  // A disabled icon button still shows its hint, which is its only label: a native disabled button
  // gets no pointer or focus, so it is marked aria-disabled and does nothing when pressed instead.
  return (
    <>
      <button
        {...rest}
        {...({ interestfor: hintId } as object)}
        type={disabled ? "button" : type}
        onClick={disabled ? undefined : onClick}
        aria-disabled={disabled || undefined}
        aria-label={name}
        aria-describedby={describes ? hintId : undefined}
        className={cx(buttonClass({ variant }), "fd-btn-icon", small && "fd-btn-small")}
        style={place({ toEnd })}
      >
        <Icon name={icon} />
        {count !== undefined && (
          <span className="fd-btn-count" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
      <div id={hintId} className="fd-hint" role={describes ? "tooltip" : undefined} {...({ popover: "hint" } as object)}>
        {describes ? hint : name}
      </div>
    </>
  );
}

/** An IconButton that is a link (it goes somewhere, or downloads a file): its name in a hint the same way. */
export function IconLink({
  icon,
  label,
  hint,
  variant,
  small,
  ...rest
}: {
  icon: IconName;
  label: string;
  hint?: string;
  variant?: "default" | "primary" | "warn" | "danger";
  small?: boolean;
} & Omit<NoLook<AnchorHTMLAttributes<HTMLAnchorElement>>, "children" | "title" | "aria-label">) {
  const hintId = useId();
  const describes = hint !== undefined && hint.toLowerCase() !== label.toLowerCase();
  return (
    <>
      <a
        {...rest}
        {...({ interestfor: hintId } as object)}
        aria-label={label}
        aria-describedby={describes ? hintId : undefined}
        className={cx(buttonClass({ variant }), "fd-btn-icon", small && "fd-btn-small")}
      >
        <Icon name={icon} />
      </a>
      <div id={hintId} className="fd-hint" role={describes ? "tooltip" : undefined} {...({ popover: "hint" } as object)}>
        {describes ? hint : label}
      </div>
    </>
  );
}

/** label names the switch for assistive tech; text, when given, is shown beside it. */
export function Switch({
  checked,
  onChange,
  label,
  text,
  title,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  text?: ReactNode;
  title?: string;
  disabled?: boolean;
}) {
  const button = (
    <button type="button" role="switch" className="fd-switch" aria-checked={checked} aria-label={label} title={title} disabled={disabled} onClick={() => onChange(!checked)} />
  );
  if (!text) return button;
  return (
    <span className="fd-switch-row">
      {button}
      <span>{text}</span>
    </span>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
  hideLabel,
  some,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  /** Keep the label for assistive tech only (a checkbox in a table row). */
  hideLabel?: boolean;
  /** Some, not all, of what this checkbox stands for is selected. */
  some?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="fd-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        ref={(el) => {
          if (el) el.indeterminate = Boolean(some) && !checked;
        }}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={hideLabel ? "fd-sr" : undefined}>{label}</span>
    </label>
  );
}

/** One of several choices as a round mark and its label; the radios of a group share `name`. */
export function Radio({
  checked,
  onChange,
  label,
  name,
  disabled,
}: {
  checked: boolean;
  onChange: () => void;
  label: ReactNode;
  name: string;
  disabled?: boolean;
}) {
  return (
    <label className="fd-check fd-radio">
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>{label}</span>
    </label>
  );
}

/** Only the room of a checkbox: a line with nothing to tick among lines that have one. */
export function CheckboxBlank() {
  return <span className="fd-check-blank" aria-hidden />;
}

/** The short message under an invalid control (Field shows its `error` with it; use it directly under a control Field does not wrap). */
export function FieldError({ children }: { children: ReactNode }) {
  return <span className="fd-field-error">{children}</span>;
}

/** A labelled control with its help line. group: the control is a set of buttons, not one input.
 *  over: the label stands over the control at every width, where it is data longer than a form's label column
 *  (a backend's address over the models it offers). */
export function Field({
  label,
  help,
  error,
  group,
  over,
  htmlFor,
  children,
  ...where
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  group?: boolean;
  over?: boolean;
  /** Id of the control, when it is not the first input inside. */
  htmlFor?: string;
  children: ReactNode;
} & Place) {
  const body = (
    <>
      <span className="fd-field-label">{label}</span>
      {children}
      {help && <span className="fd-field-help">{help}</span>}
      {error && <FieldError>{error}</FieldError>}
    </>
  );
  if (group)
    return (
      <div className={cx("fd-field", over && "fd-field-over")} role="group" aria-label={typeof label === "string" ? label : undefined} style={place(where)}>
        {body}
      </div>
    );
  return (
    <label className={cx("fd-field", over && "fd-field-over")} htmlFor={htmlFor} style={place(where)}>
      {body}
    </label>
  );
}

export function Input({ invalid, flex, width, ...rest }: { invalid?: boolean } & Pick<Place, "flex" | "width"> & Omit<NoLook<InputHTMLAttributes<HTMLInputElement>>, "width">) {
  // (--fd-placeholder: the room its placeholder needs, which a field in a compact head keeps)
  const look = { ...place({ flex, width }), ...(rest.placeholder ? { "--fd-placeholder": `${rest.placeholder.length}ch` } : {}) } as CSSProperties;
  return <input {...rest} className="fd-input" style={look} aria-invalid={invalid || undefined} />;
}

export function Textarea({ invalid, ...rest }: { invalid?: boolean } & NoLook<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  return <textarea {...rest} className="fd-textarea" aria-invalid={invalid || undefined} />;
}

export function Select({ invalid, flex, width, ...rest }: { invalid?: boolean } & Pick<Place, "flex" | "width"> & NoLook<SelectHTMLAttributes<HTMLSelectElement>>) {
  return <select {...rest} className="fd-select" style={place({ flex, width })} aria-invalid={invalid || undefined} />;
}

/** Controls joined into one line: the inputs share the width, a button stands at the end
 *  (a secret with "clear", a name and its value with "remove"). */
export function Joined({ children, ...where }: { children: ReactNode } & Place) {
  return (
    <div className="fd-joined" style={place(where)}>
      {children}
    </div>
  );
}

/** A value shown where a control would stand: it cannot be changed here. */
export function FieldValue({ children }: { children: ReactNode }) {
  return <span className="fd-field-value">{children}</span>;
}

/** One of several chosen things, with the button that takes it away. label names that button for assistive tech. */
export function Chip({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <span className="fd-chip">
      <span>{children}</span>
      <button type="button" aria-label={label} onClick={onRemove}>
        remove
      </button>
    </span>
  );
}

export type Choice<T extends string> = { value: T; label: ReactNode };

/** One of a few options, all visible. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled,
  ...where
}: {
  options: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
} & Place) {
  // A radio group: Tab reaches the chosen option, the arrow keys move the choice.
  const move = (step: number) => {
    const i = options.findIndex((o) => o.value === value);
    onChange(options[(i + step + options.length) % options.length].value);
  };
  return (
    <div
      className="fd-seg"
      role="radiogroup"
      aria-label={label}
      style={place(where)}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") move(1);
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(-1);
        else return;
        e.preventDefault();
        // the chosen option carries the focus (the event's currentTarget is gone by the time the frame runs)
        const group = e.currentTarget;
        requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
      }}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          className="fd-seg-item"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Views of one page. A tab with an href is a link; otherwise onChange gets its key. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { key: T; label: ReactNode; href?: string }[];
  value: T;
  onChange?: (key: T) => void;
  label: string;
}) {
  return (
    <div className="fd-seg fd-tabs" role="tablist" aria-label={label}>
      {tabs.map((t) =>
        t.href ? (
          <a key={t.key} className="fd-seg-item" role="tab" aria-selected={t.key === value} href={t.href}>
            {t.label}
          </a>
        ) : (
          <button key={t.key} type="button" className="fd-seg-item" role="tab" aria-selected={t.key === value} onClick={() => onChange?.(t.key)}>
            {t.label}
          </button>
        ),
      )}
    </div>
  );
}

// ---- status and data ---------------------------------------------------------

/** A flat square. Never alone for a state that matters: pair it with a word (Status). */
export function Lamp({
  tone,
  hollow,
  blink,
  title,
}: {
  tone?: Tone | "text" | "next";
  /** Outlined, not filled: nothing ran. */
  hollow?: boolean;
  /** Blinks while something is running. */
  blink?: boolean;
  title?: string;
}) {
  return (
    <span
      className={cx("fd-lamp", tone && tone !== "off" && `fd-lamp-${tone}`, hollow && "fd-lamp-hollow", blink && "fd-spin")}
      title={title}
      aria-hidden={title ? undefined : true}
    />
  );
}

/** A lamp plus its word. plain keeps the word in the text colour (legends, the rail). */
export function Status({
  tone,
  plain,
  hollow,
  blink,
  href,
  children,
}: {
  tone?: Tone | "text" | "next";
  plain?: boolean;
  hollow?: boolean;
  blink?: boolean;
  /** Makes the word a link: it opens the list of what has this state. */
  href?: string;
  children: ReactNode;
}) {
  const word = !plain && tone && tone !== "text" && tone !== "next" ? toneText(tone) : undefined;
  const body = (
    <>
      <Lamp tone={tone} hollow={hollow} blink={blink} />
      <span>{children}</span>
    </>
  );
  return href === undefined ? <span className={cx("fd-status", word)}>{body}</span> : <a className={cx("fd-status", word, "fd-link")} href={href}>{body}</a>;
}

export function Tag({ tone, href, children }: { tone?: Exclude<Tone, "off">; /** Makes the tag a link to the list of what carries it. */ href?: string; children: ReactNode }) {
  const className = cx("fd-tag", tone && `fd-tag-${tone}`);
  return href === undefined ? <span className={className}>{children}</span> : <a className={cx(className, "fd-link")} href={href}>{children}</a>;
}

/** A small number that asks for attention: waiting approvals (warn), errors (crit). */
export function Count({ tone, href, children }: { tone?: "warn" | "crit"; /** Makes the number a link to what it counts. */ href?: string; children: ReactNode }) {
  const className = cx("fd-count", tone === "crit" && "fd-count-crit");
  return href === undefined ? <span className={className}>{children}</span> : <a className={cx(className, "fd-link")} href={href}>{children}</a>;
}

/** A few words or a number in a line of text that open the list of what they speak of ("ran 5 min ago", "3 jobs"). It
 *  keeps the colour and size of the line it stands in; a dotted underline says it is a link. */
export function Link({ children, ...rest }: Omit<NoLook<AnchorHTMLAttributes<HTMLAnchorElement>>, "children"> & { href: string; children: ReactNode }) {
  return (
    <a {...rest} className="fd-link">
      {children}
    </a>
  );
}

/** A name in a table row or list that opens the thing it names. mono for machine names and commands. */
export function TitleLink({ mono, truncate, ...rest }: { mono?: boolean; truncate?: boolean } & NoLook<AnchorHTMLAttributes<HTMLAnchorElement>>) {
  return <a {...rest} className={cx("fd-title-link", mono && "fd-mono", truncate && "fd-truncate")} />;
}

/** What an EntityLink points at, and so which icon it carries (the page's own icon where there is one). */
export type EntityKind = "chat" | "job" | "summary" | "run" | "approval" | "proposal" | "call" | "server" | "model" | "worker";

const ENTITY_ICON: Record<EntityKind, IconName> = {
  chat: "chat",
  job: "jobs",
  summary: "jobs",
  run: "run",
  approval: "approvals",
  proposal: "proposals",
  call: "logs",
  server: "mcp",
  model: "model",
  worker: "worker",
};

/** Where one thing names another (an approval's source chat, a run's job, a call's chat): the name as a link
 *  that opens that thing, with the icon of its kind. `kind` picks the icon; `href` is where the thing already
 *  lives. The same look everywhere, in a line of text or a table cell: one line, a name wider than its room is
 *  cut with an ellipsis and gets the tooltip of cut text; `mono` for machine names and ids. The name of a job or
 *  summary has any length, so it wraps instead (its icon stays at the first line). */
export function EntityLink({
  kind,
  mono,
  children,
  ...rest
}: { kind: EntityKind; mono?: boolean; children: ReactNode } & Omit<NoLook<AnchorHTMLAttributes<HTMLAnchorElement>>, "children">) {
  const name = kind === "job" || kind === "summary";
  return (
    <a {...rest} className={cx("fd-entity-link", mono && "fd-mono", name && "fd-name")}>
      <Icon name={ENTITY_ICON[kind]} />
      <span className={cx("fd-entity-text", !name && "fd-truncate")}>{children}</span>
    </a>
  );
}

/** Several EntityLinks in one line of text, "a, b, c": each link keeps its comma, so a line never starts with one.
 *  lead: a word before the first link ("in"), kept on the first link's line, so it never stands alone at a line's end. */
export function EntityList({ items, lead }: { items: ReactNode[]; lead?: string }) {
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className={cx("fd-entity-item", i < items.length - 1 && "fd-entity-item-more", i === 0 && lead && "fd-entity-lead")}>
            {i === 0 && lead && <span className="fd-entity-lead-text">{lead} </span>}
            {item}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** An EntityLink with plain text after it ("server · tool"), as one unit: the line never breaks between them, and
 *  when the unit is wider than its room the link is cut (with the tooltip of cut text) and the text stays whole. */
export function EntityTail({ link, children }: { link: ReactNode; children: ReactNode }) {
  return (
    <span className="fd-entity-tail">
      {link}
      <span className="fd-entity-tail-text">{children}</span>
    </span>
  );
}

/** Children under each other with the panel gap, or the gap given.
 *  measure "prose": the column is at most a line of prose wide (a conversation inside a wider column). */
export function Column({
  gap,
  align,
  measure,
  id,
  onSubmit,
  children,
  ...where
}: { gap?: Gap; align?: "start" | "end"; measure?: "prose"; children: ReactNode } & AsForm & Place) {
  const className = cx("fd-col", gapClass(gap), alignClass(align), measure && `fd-measure-${measure}`);
  if (onSubmit)
    return (
      <form id={id} className={className} style={place(where)} onSubmit={onSubmit}>
        {children}
      </form>
    );
  return (
    <div id={id} className={className} style={place(where)}>
      {children}
    </div>
  );
}

/** Counters stand in a row; flush drops the first one's rule at a panel's edge.
 *  beside: what the counts add up to (a strip of cells, its key), under each other beside the counters, which keep their
 *  own width, the rest of the line theirs; under the counters while the two do not fit on a line (the strip's 24rem),
 *  the counters then sharing the whole line. */
export function Counters({ flush, beside, children, ...where }: { flush?: boolean; beside?: ReactNode; children: ReactNode } & Place) {
  const counters = (
    <div className={cx("fd-counters", flush && "fd-counters-flush")} style={beside ? undefined : place(where)}>
      {children}
    </div>
  );
  if (!beside) return counters;
  return (
    <div className="fd-counters-band" style={place(where)}>
      {counters}
      <div className="fd-counters-beside">{beside}</div>
    </div>
  );
}

/** A big numeral for a real count. */
export function Counter({
  value,
  label,
  tone,
  size,
  plain,
  title,
  href,
}: {
  value: ReactNode;
  label: ReactNode;
  tone?: Tone;
  size?: "sm" | "xl";
  /** No rule and padding: the counter stands alone. */
  plain?: boolean;
  /** A heading between the numeral and its label. */
  title?: ReactNode;
  /** Makes the counter a link: it opens the list of what it counts. */
  href?: string;
}) {
  const className = cx("fd-counter", size && `fd-counter-${size}`, plain && "fd-counter-plain", href !== undefined && "fd-link");
  const body = (
    <>
      <span className={cx("fd-counter-value", toneText(tone))}>{value}</span>
      {title && <h2 className="fd-counter-title">{title}</h2>}
      <span className="fd-counter-label">{label}</span>
    </>
  );
  return href === undefined ? <div className={className}>{body}</div> : <a className={className} href={href}>{body}</a>;
}

type StripLook = { size?: "sm" | "lg"; fixed?: boolean; label?: string } & Place;

/** A strip of cells. label describes it to assistive tech; without one the strip is decoration for nearby text. */
export function Cells({ cells, size, fixed, label, ...where }: { cells: Cell[] } & StripLook) {
  // a strip with planned runs tells its cell count, which the outline of a planned cell is sized by (kit.css, .fd-cell-next)
  const planned = cells.includes("next");
  const style = planned ? ({ ...place(where), "--fd-cells-n": cells.length } as CSSProperties) : place(where);
  return (
    <div
      className={cx("fd-cells", size && `fd-cells-${size}`, fixed && "fd-cells-fixed", planned && "fd-cells-planned")}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={style}
    >
      {cells.map((c, i) => (
        <span key={i} className={cx("fd-cell", c && `fd-cell-${c}`)} />
      ))}
    </div>
  );
}

/** value out of max as filled cells. inner is a second value drawn first, in innerTone. Rows of one list share max. */
export function Meter({
  value,
  max,
  count = 20,
  tone = "ok",
  inner,
  innerTone = "info",
  fluid,
  label,
  ...where
}: {
  value: number;
  max: number;
  count?: number;
  /** A tone, or "text" for a plain amount. "off" draws the amount in the empty colour. */
  tone?: Tone | "text";
  inner?: number;
  innerTone?: Exclude<Tone, "off"> | "text";
  /** The cells share the width given instead of keeping their own. */
  fluid?: boolean;
  label?: string;
} & Place) {
  const fill = (v: number | undefined) => (v && v > 0 && max > 0 ? Math.max(1, Math.min(count, Math.round((v / max) * count))) : 0);
  const a = fill(value);
  const b = fill(inner);
  const filled: Cell = tone === "off" ? "" : tone;
  const cells: Cell[] = Array.from({ length: count }, (_, i) => (i < b ? innerTone : i < a ? filled : ""));
  return <Cells cells={cells} size="sm" fixed={!fluid} label={label} {...where} />;
}

/** One reading now: its name, the amount as text, and value out of max as cells in the plain text
 *  colour (no tone: it says how much, not whether that is good). A meter to assistive tech. */
export function Gauge({ label, value, max, text, title }: { label: string; value: number; max: number; text: string; title?: string }) {
  return (
    <div
      className="fd-gauge"
      role="meter"
      aria-label={title ? `${label}, ${title}` : label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(Math.max(value, 0), max)}
      aria-valuetext={text}
      title={title}
    >
      <span className="fd-gauge-head" aria-hidden="true">
        <span className="fd-gauge-label">{label}</span>
        <span className="fd-gauge-value">{text}</span>
      </span>
      <Meter value={value} max={max} tone="text" fluid />
    </div>
  );
}

export type ScheduleRun = { at: number; tone: Tone };
const WORST: Record<Tone, number> = { off: 0, ok: 1, info: 2, warn: 3, crit: 4 };

/** A job's runs on a clock of equal slots: `past` slots back from now, the "now" mark, `future` slots ahead.
 *  runs carry the time a run started (seconds); a slot shows the worst run that fell into it.
 *  next is the next scheduled run and every the seconds between runs (interval jobs): they give the dashed cells. */
export function Schedule({
  runs,
  now,
  slot = 1800,
  past = 24,
  future = 6,
  next,
  every,
  size,
  label,
  ...where
}: {
  runs: ScheduleRun[];
  now: number;
  slot?: number;
  past?: number;
  future?: number;
  next?: number | null;
  every?: number | null;
  size?: "sm" | "lg";
  label?: string;
} & Place) {
  const cells: Cell[] = [];
  const start = now - past * slot;
  const slots: Tone[] = Array.from({ length: past }, () => "off");
  for (const run of runs) {
    const i = Math.floor((run.at - start) / slot);
    if (i >= 0 && i < past && WORST[run.tone] > WORST[slots[i]]) slots[i] = run.tone;
  }
  for (const tone of slots) cells.push(tone === "off" ? "" : tone);
  if (future > 0) cells.push("now");
  const planned = new Set<number>();
  if (next && next > now) {
    for (let t = next; t <= now + future * slot; t += every && every > 0 ? every : Infinity) planned.add(Math.floor((t - now) / slot));
  }
  for (let j = 0; j < future; j++) cells.push(planned.has(j) ? "next" : "");
  return <Cells cells={cells} size={size} label={label} {...where} />;
}

/** One job on the clock: its lamp and name, its schedule, its latest result in a line, and when. */
export function Lane({
  name,
  tone,
  href,
  line,
  when,
  blink,
  stack,
  children,
}: {
  name: ReactNode;
  tone?: Tone;
  href: string;
  line?: ReactNode;
  when?: ReactNode;
  blink?: boolean;
  /** Phone layout: name and times on one line, the strip and the result under it. */
  stack?: boolean;
  /** The Schedule. */
  children: ReactNode;
}) {
  return (
    <div className={cx("fd-lane", stack && "fd-lane-stack")}>
      <a className="fd-lane-name" href={href}>
        <Lamp tone={tone} hollow={!tone || tone === "off"} blink={blink} />
        {name}
      </a>
      {stack && <span className="fd-meta">{when}</span>}
      {children}
      <div className="fd-lane-note">
        <span>{line}</span>
        {!stack && <span className="fd-meta">{when}</span>}
      </div>
    </div>
  );
}

/** One span from start to end on an axis of length total (same unit for all). Up to three parts:
 *  queued is where a wait before start began (drawn hollow, like a hollow lamp), inner is a point
 *  between start and end: the part before it is drawn in innerTone (waiting, then working). */
export function Bar({
  start,
  end,
  total,
  tone = "ok",
  inner,
  innerTone = "info",
  queued,
  size,
  label,
  ...where
}: {
  start: number;
  end: number;
  total: number;
  tone?: Exclude<Cell, "next" | "now" | "">;
  inner?: number;
  innerTone?: Exclude<Cell, "next" | "now" | "">;
  queued?: number;
  size?: "sm";
  label?: string;
} & Place) {
  const span = total > 0 ? total : 1;
  const a = Math.max(0, start);
  const b = Math.min(span, end);
  const m = inner === undefined ? a : Math.max(a, Math.min(b, inner));
  const q = queued === undefined ? a : Math.max(0, Math.min(a, queued));
  const pct = (v: number) => `${(v / span) * 100}%`;
  return (
    <div
      className={cx("fd-bar", size === "sm" && "fd-bar-sm")}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={place(where)}
    >
      {a > q && <span className="fd-bar-fill fd-bar-queued" style={{ left: pct(q), width: pct(a - q) }} />}
      {m > a && <span className={`fd-bar-fill fd-cell-${innerTone}`} style={{ left: pct(a), width: pct(m - a) }} />}
      <span className={`fd-bar-fill fd-cell-${tone}`} style={{ left: pct(m), width: `max(2px, ${pct(b - m)})` }} />
    </div>
  );
}

/** Evenly spread tick labels under a strip or a bar of the same width. */
export function Axis({ labels, ...where }: { labels: ReactNode[] } & Place) {
  return (
    <div className="fd-axis" aria-hidden style={place(where)}>
      {labels.map((l, i) => (
        <span key={i}>{l}</span>
      ))}
    </div>
  );
}

/** Something a machine said, quoted exactly. comment is a dim line above it. */
export function Code({
  inline,
  wrap,
  comment,
  maxHeight,
  children,
  ...where
}: { inline?: boolean; wrap?: boolean; comment?: ReactNode; /** Scroll inside this height (px). */ maxHeight?: number; children: ReactNode } & Place) {
  const className = cx("fd-code", inline && "fd-code-inline", wrap && "fd-code-wrap", maxHeight !== undefined && "fd-code-scroll");
  if (inline) return <code className={className}>{children}</code>;
  return (
    <pre className={className} style={maxHeight !== undefined ? { ...place(where), maxHeight } : place(where)}>
      {comment && <span className="fd-dim">{comment}{"\n"}</span>}
      {children}
    </pre>
  );
}

/** The boxes of the lines of the text inside `root`, in its coordinates (0 = the top edge of `root`). */
function lineBoxes(root: HTMLElement): { top: number; bottom: number }[] {
  const origin = root.getBoundingClientRect().top;
  const boxes: { top: number; bottom: number }[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects?.() ?? []) boxes.push({ top: r.top - origin, bottom: r.bottom - origin });
  }
  return boxes;
}

/** How far down from the top edge of a window nothing may show, so that no line is cut by that edge: the bottom of the
 *  lowest line that starts above the edge and reaches below it (lines in the window's coordinates, 0 = its top). */
export function tailSkip(lines: { top: number; bottom: number }[]): number {
  let skip = 0;
  for (const line of lines) if (line.top < -0.5 && line.bottom > 0.5) skip = Math.max(skip, line.bottom);
  return Math.ceil(skip);
}

/** A window of at most `lines` lines onto the end of what is in it (a text that is still being written): it
 *  grows with its content up to that height, then shows the newest part and cuts the older. It has no
 *  scrollbar and does not scroll by wheel or touch. Its bottom edge fades out; its top edge fades out too
 *  once the content reaches past it (a short content is not faded). No line shows cut: the part of the window that the
 *  edge of the content would slice through stays blank, and the fade starts under it. */
export function Tail({ lines, children }: { lines: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  // (after every render: the content changes with its children)
  useLayoutEffect(() => {
    const el = box.current;
    const body = el?.firstElementChild as HTMLElement | null | undefined;
    if (!el || !body) return;
    const over = body.offsetHeight > el.clientHeight;
    setCut(over);
    el.style.setProperty("--tail-skip", `${over ? tailSkip(lineBoxes(el)) : 0}px`);
  });
  return (
    <div ref={box} className={cx("fd-tail", cut && "fd-tail-cut")} style={{ "--tail-lines": lines } as CSSProperties}>
      <div className="fd-tail-body">{children}</div>
    </div>
  );
}

/** A shell command with its buttons (action: small IconButtons) in a column of their own at the frame's top right corner.
 *  The command keeps its lines and scrolls sideways where one is longer than the frame; its comment wraps; wrap: every
 *  line wraps (a command's output). */
export function Command({ comment, wrap, action, children, ...where }: { comment?: ReactNode; wrap?: boolean; action?: ReactNode; children: ReactNode } & Place) {
  return (
    <div className="fd-command" style={place(where)}>
      <pre className={cx("fd-code", wrap && "fd-code-wrap")}>
        {comment && <span className="fd-dim">{comment}{"\n"}</span>}
        {children}
      </pre>
      {action && <span className="fd-command-actions">{action}</span>}
    </div>
  );
}

// ---- the same parts as HTML text: for Markdown turned into HTML (Prose), where React draws nothing ----

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** An IconButton written as HTML. Prose puts in its icon and its hint once the HTML is on the page.
 *  data: its data-* attributes (what a click handler reads). */
export function iconButtonHtml({ icon, label, hint, warn, data }: { icon: IconName; label: string; hint?: string; warn?: boolean; data?: Record<string, string> }): string {
  const attributes = Object.entries(data ?? {})
    .map(([key, value]) => ` data-${key}="${escapeHtml(value)}"`)
    .join("");
  return (
    `<button type="button" class="${cx("fd-btn fd-btn-icon fd-btn-small", warn && "fd-btn-warn")}" aria-label="${escapeHtml(label)}"` +
    ` data-hint="${escapeHtml(hint ?? label)}"${attributes}><span class="fd-icon-slot" data-icon="${icon}"></span></button>`
  );
}

/** A Command written as HTML: the inside of its pre (already escaped) and its buttons (iconButtonHtml). */
export function commandHtml(code: string, actions: string): string {
  return `<div class="fd-command"><pre class="fd-code">${code}</pre><span class="fd-command-actions">${actions}</span></div>`;
}

const iconSvg = (icon: string) => `<svg class="fd-icon" width="16" height="16" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><use href="#fd-icon-${icon}"></use></svg>`;

/** Changes the icon and the name of a button written by iconButtonHtml (copy → copied, run → running…). */
export function setIconButton(button: HTMLElement, icon: IconName, label: string) {
  button.setAttribute("aria-label", label);
  const slot = button.querySelector<HTMLElement>(".fd-icon-slot");
  if (slot) slot.innerHTML = iconSvg(icon);
}

/** A section that opens. inline: a small one inside running text. Leave open undefined to let the reader toggle it.
 *  Its head is one line where it has the room: a long title is cut with an ellipsis; the meta is never cut, it breaks
 *  between its parts. peek: a quote of what the fold holds, shown while it is closed: after the meta, dim, cut with an
 *  ellipsis where its line ends. In a fold under 40rem the meta and the peek have lines of their own under the title,
 *  where the tag starts (the folds of a list keep one form).
 *  nested: stands in the body of another Fold, indented under its title (head and body both). keepMeta: the meta is a short fact
 *  ("3 attempts") that stays on the title's line at any width: the title gives way instead.
 *  wrap: the title is the row's main text (a scenario's name): a long one wraps onto more lines instead of being cut. */
export function Fold({
  title,
  meta,
  peek,
  tag,
  tagTone,
  open,
  onToggle,
  inline,
  nested,
  keepMeta,
  wrap,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  peek?: string;
  tag?: ReactNode;
  tagTone?: Exclude<Tone, "off">;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  inline?: boolean;
  nested?: boolean;
  keepMeta?: boolean;
  wrap?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      className={cx("fd-fold", inline && "fd-fold-inline", nested && "fd-fold-nested", keepMeta && "fd-fold-keep-meta", wrap && "fd-fold-wrap")}
      open={open}
      onToggle={onToggle && ((e) => onToggle(e.currentTarget.open))}
    >
      <summary>
        {tag && <Tag tone={tagTone}>{tag}</Tag>}
        <span className="fd-fold-title">{title}</span>
        {meta && <span className="fd-meta">{meta}</span>}
        {peek && <span className="fd-fold-peek">{peek}</span>}
      </summary>
      <div className="fd-fold-body">{children}</div>
    </details>
  );
}

/** A list that is one choice among several (the sections of Settings): wide, the list; on a phone, where the list
 *  would stand above everything else, one select that names the current item. Put the List in as the children. */
export function ListPicker({
  label,
  value,
  options,
  onChange,
  children,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <>
      <div className="fd-picker-select">
        <Field label={label}>
          <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
            {options.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="fd-picker-list">{children}</div>
    </>
  );
}

/** A list of ListItems. With a label it is a navigation landmark of that name. */
export function List({ label, children }: { label?: string; children: ReactNode }) {
  if (label)
    return (
      <nav className="fd-list" aria-label={label}>
        {children}
      </nav>
    );
  return <div className="fd-list">{children}</div>;
}

/** A row that can be chosen: a conversation, a settings section, a domain, a run.
 *  With href it is a link (onClick may take the click over); with onClick alone it is a button, and
 *  expanded says whether what it opens is open. children are marks inside the row (a Meter, a Count);
 *  action is a control of its own beside it (delete), shown while the row is pointed at, focused or selected. */
export function ListItem({
  title,
  meta,
  index,
  icon,
  trailing,
  selected,
  expanded,
  href,
  onClick,
  mono,
  action,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  /** A number in front of the row (the order of the rows). */
  index?: ReactNode;
  /** An icon in front of the row (what the row is: a settings section). */
  icon?: IconName;
  trailing?: ReactNode;
  selected?: boolean;
  expanded?: boolean;
  href?: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  /** Machine names (domains, sections) in mono. */
  mono?: boolean;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const body = (
    <>
      {index && <span className="fd-item-index">{index}</span>}
      {icon && <span className="fd-item-icon"><Icon name={icon} /></span>}
      <span className="fd-item-body">
        <span className="fd-item-title">{title}</span>
        {meta && <span className="fd-meta">{meta}</span>}
      </span>
      {trailing && <span className="fd-meta">{trailing}</span>}
      {children}
    </>
  );
  return (
    <div className={cx("fd-item", mono && "fd-item-mono", (selected || expanded) && "fd-item-on")}>
      {href !== undefined ? (
        <a className="fd-item-main" href={href} onClick={onClick} aria-current={selected ? "true" : undefined}>
          {body}
        </a>
      ) : (
        <button type="button" className="fd-item-main" onClick={onClick} aria-expanded={expanded} aria-current={selected ? "true" : undefined}>
          {body}
        </button>
      )}
      {action && <span className="fd-item-action">{action}</span>}
    </div>
  );
}

/** One finding of a run: severity and where it came from, its title, the detail (children), the evidence, its action. */
export function Finding({
  tone,
  source,
  title,
  evidence,
  action,
  children,
}: {
  tone: Exclude<Tone, "off" | "ok">;
  source?: ReactNode;
  title: ReactNode;
  evidence?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <article className="fd-finding">
      <div className="fd-finding-body">
        <Status tone={tone}>
          {TONE_WORD[tone]}
          {source ? <> · {source}</> : null}
        </Status>
        <h3 className="fd-finding-title">{title}</h3>
        {children && <div className="fd-dim">{children}</div>}
        {evidence && <Code>{evidence}</Code>}
      </div>
      {action}
    </article>
  );
}

/** One turn of a conversation. who "you" is the owner; anything else is the speaker's name.
 *  says replaces the name with what the speaker is doing ("you ran this command"); running: the speaker
 *  is still at it (the lamp blinks). typed: the body is text as it was typed and keeps its line breaks.
 *  wide: the owner's turn takes the whole width of a message (a command and its output). */
export function Message({
  who,
  says,
  running,
  meta,
  typed,
  wide,
  children,
}: {
  who: string;
  says?: ReactNode;
  running?: boolean;
  meta?: ReactNode;
  typed?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const you = who === "you";
  return (
    <div className={cx("fd-msg", you && "fd-msg-you", wide && "fd-msg-wide")}>
      <div className="fd-msg-who">
        {/* the owner's name is the same kind of chip as the assistant's, in its own colour */}
        <Status tone={running || you ? "info" : "ok"} blink={running}>
          {says ?? who}
        </Status>
        {meta && <span className="fd-meta">{meta}</span>}
      </div>
      <div className={cx("fd-msg-body", typed && "fd-keep")}>{children}</div>
    </div>
  );
}

/** Something that asks for the owner's yes: the hazard stripe while it waits, what will happen (title,
 *  command, note, and children for a list of items), then the buttons and the state (actions).
 *  decided: nothing waits any more, the stripe is gone. */
export function Approval({
  title,
  command,
  note,
  decided,
  inset,
  actions,
  children,
  ...where
}: {
  title: ReactNode;
  command?: ReactNode;
  note?: ReactNode;
  decided?: boolean;
  inset?: boolean;
  actions?: ReactNode;
  children?: ReactNode;
} & Place) {
  return (
    <section className={cx("fd-panel", inset && "fd-panel-inset")} style={place(where)}>
      {!decided && <Hazard />}
      <div className="fd-approval-body">
        <strong>{title}</strong>
        {command && <Code wrap>{command}</Code>}
        {note && <p className="fd-dim">{note}</p>}
        {children}
        {actions && <div className="fd-approval-actions">{actions}</div>}
      </div>
    </section>
  );
}

/** A column of a Table: its heading (head, when the heading is more than the label), and its width.
 *  wrap: a long heading may break into lines instead of widening its column.
 *  role: what the column holds, which gives it the one width that kind of column has on every table (README.md, "Records"):
 *  a time, a status, a source (a job, a model, a tool: it asks for that room), a number (it stands right; its cells take Td right).
 *  share: on a wide table the column keeps this share of the table's width (0.22: 22 %) where that is more than its room, so the
 *  text column that takes the rest does not leave it at its least width (a job's name, its maker and its checks a line each).
 *  line: in a stacked row the column's cell takes two tracks, where one track of 8rem would break what it holds into many
 *  short lines (a job's name with the lines under it; a schedule that names a summary): on a phone, two tracks are the whole
 *  line; where the row has more, the cells beside it keep their tracks. A row of one track stands every cell on its own line. */
export type TableColumn =
  | string
  | { label: string; head?: ReactNode; width?: string; minWidth?: string; room?: string; share?: number; wrap?: boolean; line?: boolean; role?: "time" | "status" | "source" | "number" };

/** The room each role asks for, in rem (a number's is its width), and the room counted for a column that names none: its
 *  values, a switch or buttons, or the text that takes the rest of the table. */
const ROLE_ROOM = { time: 8.5, status: 8, source: 14, number: 10 } as const;
const OTHER_ROOM = 8;
const remOf = (v: string | undefined) => (v?.endsWith("rem") ? parseFloat(v) : v?.endsWith("px") ? parseFloat(v) / 16 : undefined);

/** The width a table's place needs for every column to keep its room, in rem: each column's room, least width or role's
 *  room, `OTHER_ROOM` for the rest. kit.css gives the rooms where the place is at least this wide. */
export function roomsOf(head: TableColumn[]): number {
  return head.reduce<number>((sum, c) => {
    if (typeof c === "string") return sum + OTHER_ROOM;
    return sum + (remOf(c.room) ?? remOf(c.minWidth) ?? (c.role ? ROLE_ROOM[c.role] : OTHER_ROOM));
  }, 0);
}

/** The room a column's head asks for (kit.css reads it as --fd-th-room): its room, and with a share the larger of that room
 *  and its share of the table's width (100cqi is the table's place). Undefined: the column's role gives its room, or none. */
function roomOf(c: Exclude<TableColumn, string>): string | undefined {
  if (!c.share) return c.room;
  const least = c.room ?? `${c.role ? ROLE_ROOM[c.role] : OTHER_ROOM}rem`;
  return `max(${least}, ${Math.round(c.share * 100)}cqi)`;
}

/** A table. head names its columns; the body is tbody elements of Tr and Td.
 *  On a narrow screen it scrolls inside itself; with stack each row becomes a block there instead,
 *  every cell under the name of its column. minWidth keeps the scrolling kind from squeezing its columns; a column's `room`
 *  (and the width of a time or status) is a minimum width it keeps only where its container holds the rooms of all the
 *  columns (`roomsOf`); narrower, every column squeezes (a wrapping column name stays short there).
 *  fit: as wide as its columns, not its place: a comparison, whose columns are the things compared, keeps each name beside its
 *  values on a wide screen instead of a row's name at one end and its values at the other. */
export function Table({
  dense,
  fit,
  head,
  stack,
  stickyHead,
  minWidth,
  children,
}: {
  dense?: boolean;
  fit?: boolean;
  head?: TableColumn[];
  stack?: boolean;
  /** The column names stay at the top of the pane that scrolls while the rows go under them.
   *  The table then does not scroll sideways of its own: use it with stack, or where it is never wider than its place. */
  stickyHead?: boolean;
  minWidth?: string;
  children: ReactNode;
}) {
  const columns = (head ?? []).map((c) => (typeof c === "string" ? { label: c } : c));
  // the names of the columns for the stacked rows (kit.css reads --fd-l1 … --fd-l12)
  const labels = Object.fromEntries(columns.map((c, i) => [`--fd-l${i + 1}`, JSON.stringify(c.label)]));
  // the columns whose cells take two tracks in a stacked row (kit.css reads --fd-w1 … --fd-w12)
  const lines = Object.fromEntries(columns.flatMap((c, i) => ("line" in c && c.line ? [[`--fd-w${i + 1}`, "span 2"]] : [])));
  // a last column with no name holds the row's buttons: stacked, they stand at the end of the row
  const acts = columns.length > 1 && columns[columns.length - 1].label === "";
  return (
    <div className={cx("fd-table-wrap", stickyHead && "fd-table-wrap-sticky")}>
      <table className={cx("fd-table", dense && "fd-table-dense", fit && "fd-table-fit", stack && "fd-table-stack", acts && "fd-table-act")} style={{ minWidth, "--fd-rooms": `${roomsOf(head ?? [])}rem`, ...labels, ...lines } as CSSProperties}>
        {columns.length > 0 && (
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={i} scope="col" className={cx(c.wrap && "fd-th-wrap", c.role && `fd-th-${c.role}`) || undefined} style={c.width || c.minWidth || c.room || c.share ? ({ width: c.width, minWidth: c.minWidth, "--fd-th-room": roomOf(c) } as CSSProperties) : undefined}>
                  {c.head ?? c.label}
                </th>
              ))}
            </tr>
          </thead>
        )}
        {children}
      </table>
    </div>
  );
}

/** A row of a Table. off: what it stands for is switched off. group: a heading row over the rows after it. */
export function Tr({ off, selected, group, children }: { off?: boolean; selected?: boolean; group?: boolean; children: ReactNode }) {
  return (
    <tr className={cx(off && "fd-off", group && "fd-group") || undefined} aria-selected={selected ? "true" : undefined}>
      {children}
    </tr>
  );
}

/** A cell of a Table. fill: it takes the width the other columns leave (a line that is cut with an ellipsis).
 *  cut: one line cut with an ellipsis (the trim tooltip shows the whole text); stacked on a phone it wraps instead.
 *  wrap: long words break. right: its content stands at the right edge. */
export function Td({
  nowrap,
  wrap,
  right,
  fill,
  cut,
  tone,
  minWidth,
  colSpan,
  children,
}: {
  nowrap?: boolean;
  wrap?: boolean;
  right?: boolean;
  fill?: boolean;
  cut?: boolean;
  tone?: Tone;
  minWidth?: string;
  colSpan?: number;
  children?: ReactNode;
}) {
  return (
    <td
      className={cx(nowrap && "fd-nowrap", wrap && "fd-wrap", right && "fd-right", fill && "fd-fill", cut && "fd-cut", toneText(tone)) || undefined}
      style={minWidth ? { minWidth } : undefined}
      colSpan={colSpan}
    >
      {children}
    </td>
  );
}

/** A few lines under each other, close together (two lines in a table cell). */
export function Stack({ gap, children, ...where }: { gap?: 1 | 2; children: ReactNode } & Place) {
  return (
    <div className={cx("fd-stack", gapClass(gap))} style={place(where)}>
      {children}
    </div>
  );
}

/** When something happened, in a table's time column: its day over its time, so the column stays narrow; where the table
 *  stands as blocks (under 640px) the two share one line, each whole. day may be a link (the calls of that day). */
export function Stamp({ day, time }: { day: ReactNode; time: ReactNode }) {
  return (
    <span className="fd-stamp">
      <span className="fd-meta">{day}</span>
      <span className="fd-meta">{time}</span>
    </span>
  );
}

/** Facts as name and value pairs. The list sits in a box of its own that is its size container: a narrow list (under
 *  26rem) stands each name over its value, whatever the width of the page around it. */
export function KeyValue({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <div className="fd-kv-box">
      <dl className="fd-kv">
        {items.map(([k, v], i) => (
          <KeyValueRow key={i} name={k} value={v} />
        ))}
      </dl>
    </div>
  );
}
function KeyValueRow({ name, value }: { name: ReactNode; value: ReactNode }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </>
  );
}

/** The unsaved changes of a form, with its buttons. */
export function SaveBar({ children }: { children: ReactNode }) {
  return <div className="fd-savebar">{children}</div>;
}

/** One line of an outcome: ok or failed, and what was said. The mark is as wide as "failed" whatever it says, and stands on
 *  the words' first line, so the words of the lines one under another start at one x. running: the line shown while it is
 *  awaited (its children, or testing…), with `step`, what it is doing now, beside them where it fits and on a line of its own
 *  under them where it does not. */
export function TestLine({ ok, running, step, children }: { ok?: boolean; running?: boolean; step?: ReactNode; children?: ReactNode }) {
  if (running)
    return (
      <Row align="baseline">
        <Status tone="info" blink>
          {children ?? "testing…"}
        </Status>
        {step && <span className="fd-testline-step">{step}</span>}
      </Row>
    );
  return (
    <Row align="baseline">
      {/* a hidden twin of "failed" in the same cell gives the mark its width (its word is written by the style: no text of the page) */}
      <span className="fd-testline-mark">
        <Status tone={ok ? "ok" : "crit"}>{ok ? "ok" : "failed"}</Status>
        <span className="fd-testline-twin" aria-hidden="true">
          <Lamp tone="crit" />
          <span />
        </span>
      </span>
      <span className="fd-testline-text">{children}</span>
    </Row>
  );
}

/** Text written by a model or a person as Markdown, already turned into safe HTML by the caller.
 *  onClick hears clicks on what is inside (the run buttons of commands). */
export function Prose({ html, onClick }: { html: string; onClick?: (e: MouseEvent<HTMLDivElement>) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const prefix = useId();
  // Buttons written by iconButtonHtml get their icon (a use of the Shell's symbol: the sanitizer keeps no
  // svg use) and their hint (a popover the sanitizer would remove), the same as an IconButton.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>(".fd-icon-slot[data-icon]").forEach((slot) => {
      slot.innerHTML = iconSvg(slot.dataset.icon!);
    });
    root.querySelectorAll<HTMLButtonElement>("button[data-hint]").forEach((button, i) => {
      const id = `${prefix}hint${i}`;
      const text = button.dataset.hint!;
      const hint = document.createElement("div");
      hint.id = id;
      hint.className = "fd-hint";
      hint.setAttribute("popover", "hint");
      hint.textContent = text;
      if (text.toLowerCase() !== button.getAttribute("aria-label")?.toLowerCase()) {
        hint.setAttribute("role", "tooltip");
        button.setAttribute("aria-describedby", id);
      }
      button.setAttribute("interestfor", id);
      button.after(hint);
    });
  }, [html, prefix]);
  return <div ref={ref} className="fd-md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Sanitised HTML of inline markup (bold, code, emphasis) inside a line of words: it stands in a heading or a
 *  sentence, in the text style around it. For blocks of markdown use Prose. */
export function Rich({ html }: { html: string }) {
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Cards under each other, with room between them so each stands apart. */
/** Whether the head of a card (its first part) is wholly in view: inside every box that scrolls it, below the room its
 *  scroll margin keeps for a sticky head, and inside the window. A box with no size (not laid out) is not in view. */
function headInView(card: HTMLElement): boolean {
  const head = (card.firstElementChild as HTMLElement | null) ?? card;
  const box = head.getBoundingClientRect();
  if (box.height === 0) return false;
  const margin = parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
  for (let p = card.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const room = p.getBoundingClientRect();
    if (box.top - margin < room.top || box.bottom > room.bottom) return false;
  }
  return box.top - margin >= 0 && box.bottom <= window.innerHeight;
}

export function Cards({ children }: { children: ReactNode }) {
  return <div className="fd-cards">{children}</div>;
}

/** A box for one of several things of the same kind (an MCP server, a header, a domain): its head is always seen,
 *  its form opens and closes. Closed unless open is asked for: defaultOpen, or reveal (it has an error,
 *  it was just added; when reveal turns true the card opens). Searching the page for text inside opens it too.
 *  open (with onOpenChange): the page keeps the state itself (remembers it, forces it open); the card then follows it.
 *  status: on or off; meta: a line beside the name (cut with an ellipsis where it does not fit; keepMeta: wrapped on the line under
 *  the name instead, for counts and the like); aside: its buttons (always reachable), at the end of the title's line at
 *  every width. The status and meta stand beside the title where they fit whole, else on the line under it, where the
 *  title's text starts; in a card under 40rem (and with keepMeta) always under it, so the cards of a list have one form,
 *  and then that line takes the head's whole width, under the buttons too;
 *  below: under the head whether open or not (the outcome of a test). flush: the body has no padding of its own
 *  (a Table or ruled lines reach the card's edges; wrap prose in a Pad). */
export function Card({
  title,
  status,
  meta,
  aside,
  defaultOpen,
  open: openNow,
  onOpenChange,
  reveal,
  focus,
  flush,
  keepMeta,
  below,
  children,
}: {
  title: ReactNode;
  status?: ReactNode;
  meta?: ReactNode;
  /** The meta is facts that must be read whole (counts, who uses it): it goes on the line under the title at every width and wraps, never cut. */
  keepMeta?: boolean;
  aside?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  flush?: boolean;
  reveal?: boolean;
  /** The card a link points at: it opens and scrolls into view when it appears, its title below the page head that stays at the top. */
  focus?: boolean;
  below?: ReactNode;
  children: ReactNode;
}) {
  const [own, setOwn] = useState(Boolean(defaultOpen || reveal || focus));
  const open = openNow ?? own;
  const setOpen = (to: boolean) => {
    setOwn(to);
    onOpenChange?.(to);
  };
  const bodyId = useId();
  const body = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (reveal) setOpen(true);
  }, [reveal]);
  useEffect(() => {
    if (!focus) return;
    setOpen(true); // a card that was already on the page (shut) when the link came
    // a card whose head is in view stays where it is (the head of its list above it stays in view too)
    const el = card.current;
    if (el && !headInView(el)) el.scrollIntoView({ block: "start" });
  }, [focus]);
  // hidden="until-found": closed, yet the browser's find in page still reaches the fields and opens the card
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (open) el.removeAttribute("hidden");
    else el.setAttribute("hidden", "until-found");
  }, [open]);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const found = () => setOpen(true);
    el.addEventListener("beforematch", found);
    return () => el.removeEventListener("beforematch", found);
  }, []);
  return (
    <section ref={card} className={cx("fd-card", open && "fd-card-open", focus && "fd-card-focus", keepMeta && "fd-card-keep-meta")}>
      <div className="fd-card-head">
        {/* the title and its status line; the buttons beside them stay on the title's line */}
        <div className="fd-card-line">
          <h3 className="fd-card-title">
            <button type="button" className="fd-card-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
              <Icon name="chevron" />
              <span>{title}</span>
            </button>
          </h3>
          {(status || meta) && (
            <span className="fd-card-sub">
              {status}
              {meta && <span className="fd-meta fd-card-meta">{meta}</span>}
            </span>
          )}
        </div>
        {aside && <div className="fd-card-aside">{aside}</div>}
      </div>
      {below}
      <div id={bodyId} ref={body} className={cx("fd-card-body", flush && "fd-card-body-flush")}>
        {children}
      </div>
    </section>
  );
}

/** The box a message is written in: the text on its own top row, a toolbar row under it inside the same
 *  box (leading: secondary actions at its start; actions: the main ones at its end, send or stop last).
 *  The text grows with what is typed up to a height, then scrolls inside the box while the toolbar stays
 *  under it, fading out at its bottom edge while more follows. Once it scrolls, a button at the box's
 *  top right takes the box to the pane's height and back. The rest of the props are the textarea's
 *  (value, onChange, onKeyDown, placeholder, aria-label); Enter handling stays with the page.
 *  `above`: what stands over the text inside the box (attachment chips, a reason they are refused).
 *  An empty text (sent) is the one-line box again. It is a form. */
export function Composer({
  id,
  onSubmit,
  actions,
  leading,
  above,
  ...field
}: { actions: ReactNode; leading?: ReactNode; above?: ReactNode } & AsForm & NoLook<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  const text = useRef<HTMLTextAreaElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [more, setMore] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const measure = () => {
    const el = text.current;
    if (!el) return;
    setScrolls(el.scrollHeight > el.clientHeight + 1);
    setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  };
  // the text or the box changed: does the text scroll, and does more of it lie below?
  // (an empty text, as after sending, is the one-line box again)
  useLayoutEffect(() => {
    if (field.value === "") setExpanded(false);
    measure();
  }, [field.value, expanded]);
  useEffect(() => {
    const el = text.current;
    if (!el) return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <form id={id} className={cx("fd-composer", expanded && "fd-composer-expanded")} onSubmit={onSubmit}>
      <div className={cx("fd-composer-box", scrolls && "fd-composer-scrolls", scrolls && more && "fd-composer-more")}>
        {above && <div className="fd-composer-above">{above}</div>}
        <textarea {...field} ref={text} rows={1} className="fd-composer-text" onScroll={measure} />
        {(scrolls || expanded) && (
          <div className="fd-composer-expand">
            <IconButton
              small
              icon={expanded ? "minimize" : "maximize"}
              label={expanded ? "collapse" : "expand"}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            />
          </div>
        )}
        <div className="fd-composer-bar">
          <div className="fd-composer-lead">{leading}</div>
          <div className="fd-composer-actions">{actions}</div>
        </div>
      </div>
    </form>
  );
}

// ---- attachments ---------------------------------------------------------------

/** A file attached to a message, as a chip: its picture (an image) or a file icon, its name (one line, cut with
 *  the tooltip of cut text), and `detail` (size, lines) under it. href: a click opens it in a new tab (the thread).
 *  onRemove: a remove button (the composer). error: it is refused (the detail says why, in the red). hint: more for
 *  the tooltip of the chip. */
export function AttachmentChip({
  name,
  kind,
  thumb,
  detail,
  href,
  error,
  hint,
  onRemove,
}: {
  name: string;
  kind: "text" | "image";
  thumb?: string | null;
  detail?: ReactNode;
  href?: string;
  error?: boolean;
  hint?: string | null;
  onRemove?: () => void;
}) {
  const hintId = useId();
  const inside = (
    <>
      {thumb ? (
        <img className="fd-attach-thumb" src={thumb} alt="" />
      ) : (
        <span className="fd-attach-glyph">
          <Icon name={kind === "image" ? "picture" : "file"} />
        </span>
      )}
      <span className="fd-attach-text">
        <span className="fd-attach-name fd-truncate">{name}</span>
        {detail && <span className="fd-attach-meta">{detail}</span>}
      </span>
    </>
  );
  const invoker = hint ? ({ interestfor: hintId } as object) : {};
  return (
    <div className={cx("fd-attach", error && "fd-attach-error")}>
      {href ? (
        <a {...invoker} className="fd-attach-main" href={href} target="_blank" rel="noreferrer" aria-describedby={hint ? hintId : undefined}>
          {inside}
        </a>
      ) : (
        <span {...invoker} className="fd-attach-main" tabIndex={hint ? 0 : undefined} aria-describedby={hint ? hintId : undefined}>
          {inside}
        </span>
      )}
      {hint && (
        <div id={hintId} className="fd-hint" role="tooltip" {...({ popover: "hint" } as object)}>
          {hint}
        </div>
      )}
      {onRemove && <IconButton small icon="close" label={`remove ${name}`} onClick={onRemove} />}
    </div>
  );
}

/** An image attached to a message, shown as itself (a few lines high at most) with its name and `detail` under it;
 *  a click opens the whole image in a new tab. */
export function AttachmentImage({ name, src, href, detail, hint }: { name: string; src: string; href: string; detail?: ReactNode; hint?: string | null }) {
  const hintId = useId();
  return (
    <>
      <a {...(hint ? ({ interestfor: hintId } as object) : {})} className="fd-attach-image" href={href} target="_blank" rel="noreferrer" aria-describedby={hint ? hintId : undefined}>
        <img src={src} alt={name} />
        <span className="fd-attach-cap">
          <span className="fd-attach-name fd-truncate">{name}</span>
          {detail && <span className="fd-attach-meta">{detail}</span>}
        </span>
      </a>
      {hint && (
        <div id={hintId} className="fd-hint" role="tooltip" {...({ popover: "hint" } as object)}>
          {hint}
        </div>
      )}
    </>
  );
}

/** Attachments side by side on a wrapping line. */
export function AttachmentRow({ children }: { children: ReactNode }) {
  return <div className="fd-attach-row">{children}</div>;
}

/** Text that shows its first three lines until the reader asks for the rest; opened, it keeps its line breaks. */
export function Clamp({ children }: { children: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [children, open]);
  if (!children) return null;
  return (
    <>
      <p ref={ref} className={cx("fd-dim fd-wrap", open ? "fd-pre-line" : "fd-clamp")}>
        {children}
      </p>
      {(long || open) && (
        <Button variant="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "show less" : "show more"}
        </Button>
      )}
    </>
  );
}

/** Text helpers: the cases where words need a kit style without a component of their own. */

/** The small dim mono line: when, how many, where from. block: a line of its own. clamp: a text a machine wrote, shown in at
 *  most three lines and cut with an ellipsis after them (pointing at it shows the whole text); in a table's stacked rows,
 *  where it has a line of its own and no pointer may rest on it, it shows whole. */
export function Meta({ children, tone, title, block, clamp, ...where }: { children: ReactNode; tone?: Tone; title?: string; block?: boolean; clamp?: boolean } & Place) {
  const className = cx("fd-meta", clamp && "fd-meta-clamp", toneText(tone));
  if (block)
    return (
      <p className={className} title={title} style={place(where)}>
        {children}
      </p>
    );
  return (
    <span className={className} title={title} style={place(where)}>
      {children}
    </span>
  );
}

/** Words in a kit text style. kind: "data" is something a machine said (mono), "label" a name (mono, heavier).
 *  dim and tone colour it. block: a paragraph of its own. wrap: long words break; nowrap: it stays on one line;
 *  keep: it keeps the line breaks it was written with. whole: a name in a line of text that is never broken at its
 *  hyphens (a line breaks between names); one longer than its place still wraps inside itself.
 *  cut: a line of its own, cut with an ellipsis where it is longer than its place (the whole text shows as a tooltip);
 *  in a table's stacked rows it wraps instead. */
export function Text({
  kind,
  dim,
  tone,
  block,
  wrap,
  nowrap,
  keep,
  whole,
  cut,
  title,
  children,
  ...where
}: {
  kind?: "data" | "label";
  dim?: boolean;
  tone?: Tone;
  block?: boolean;
  wrap?: boolean;
  nowrap?: boolean;
  keep?: boolean;
  whole?: boolean;
  cut?: boolean;
  title?: string;
  children: ReactNode;
} & Place) {
  const className = cx(kind && `fd-${kind}`, dim && "fd-dim", toneText(tone), wrap && "fd-wrap", nowrap && "fd-nowrap", keep && "fd-keep", whole && "fd-whole", cut && "fd-text-cut") || undefined;
  if (block)
    return (
      <p className={className} title={title} style={place(where)}>
        {children}
      </p>
    );
  return (
    <span className={className} title={title} style={place(where)}>
      {children}
    </span>
  );
}

/** Parts of one line joined by dots ("ran 5m ago · next in 3h"). The line breaks only between parts and the dot ends the part
 *  before it, so no line starts with a dot or ends in a part's first word; a part longer than its place wraps inside itself.
 *  Empty parts (false, null, "") are left out. Put it inside a Meta or a Text for the style. */
export function Parts({ children }: { children: ReactNode }) {
  const parts = Children.toArray(children).filter((part) => part !== "");
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className={cx("fd-whole", i < parts.length - 1 && "fd-whole-more")}>
            {part}
            {i < parts.length - 1 && " ·"}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** The parts of one line joined with dots, as text, for a place that takes only text (an attribute, a label, code): the dot
 *  is glued to the part before it by a no-break space, so no line starts with a dot. Empty parts are left out. Where the
 *  place takes elements, `Parts` keeps each part whole as well. */
export function partsText(...parts: (string | null | undefined | false)[]): string {
  return parts.filter((part): part is string => Boolean(part)).join(`${String.fromCharCode(0xa0)}· `);
}

/** The title of a thing inside a panel (an approval, a card). */
export function Heading({ children }: { children: ReactNode }) {
  return <h3 className="fd-heading">{children}</h3>;
}

export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p className="fd-error" role="alert">
      {children}
    </p>
  );
}

/** A value with its unit of measure as the check printed it: "91%", "0.35 s", "512 MB". null: undetermined. */
export function metricText(value: number | null | undefined, uom = ""): string {
  if (value === null || value === undefined) return "—";
  const text = String(Number(value.toFixed(2)));
  if (!uom) return text;
  return uom === "%" ? `${text}%` : `${text} ${uom}`;
}

/** A stable id for wiring a label to a control that Field cannot wrap. */
export const useFieldId = useId;

// The script editor (CodeMirror) and the charts (recharts) are imported from "kit/editor" and "kit/metrics", not from
// here: every page imports this file, and only the pages that show a script or a chart should load those libraries.
