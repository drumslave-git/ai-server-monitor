// Flight Deck UI kit: every screen is built from these components and nothing else.
// The look lives in tokens.css and kit.css; a page never sets a colour, a font or a border itself.
// A part that is missing is added here first and then used (see README.md in this folder).
import "@fontsource/big-shoulders/800.css";
import "@fontsource/ibm-plex-sans/400.css";
// the real italic faces: a placeholder, a machine's comment and an answer's emphasis are italic, and a slant the browser
// makes of the upright face drew them thinner and blurred, dimmer than the text beside them
import "@fontsource/ibm-plex-sans/400-italic.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/400-italic.css";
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
  createContext,
  isValidElement,
  useCallback,
  useContext,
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
import { hintsOnHoverOnly } from "./hover";
import { TrimTips } from "./trimtips";
export type { IconName } from "./icons";

// Interest invokers (a hint shown on hover or long press) are native in Chromium 149+;
// elsewhere the interestfor polyfill adds them. It is loaded only where they are missing.
if (typeof HTMLButtonElement !== "undefined" && !("interestForElement" in HTMLButtonElement.prototype)) void import("interestfor");
// a hint shows only while the pointer is on its control, never for the focus (hover.ts)
if (typeof document !== "undefined") hintsOnHoverOnly(document);

/** ok = fine or on, warn = warning or waiting, crit = critical or failed, info = info or running, off = nothing to say. */
export type Tone = "ok" | "warn" | "crit" | "info" | "off";
/** What a cell of a strip can show: a tone, plain text colour, a scheduled run, the "now" mark, or empty. */
export type Cell = "ok" | "warn" | "crit" | "info" | "text" | "next" | "now" | "";

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");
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
/** stretch: the things of a line as tall as the tallest; a CodeEditor in a Field among them grows to its foot (an MCP
 *  call's arguments beside the input schema of its tool). */
type Align = "start" | "center" | "end" | "baseline" | "stretch";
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
  // would, but only the list moves, never the rail or the page). In a window shorter still the list scrolls with the rail,
  // under the brand that stays at its top: there the rail moves, and the view starts under the brand.
  useLayoutEffect(() => {
    const place = () => {
      const nav = list.current;
      const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      const rail = nav?.parentElement;
      if (!nav || !current || !rail) return;
      const scroller = nav.scrollHeight > nav.clientHeight ? nav : rail.scrollHeight > rail.clientHeight ? rail : null;
      if (!scroller) return;
      const n = scroller.getBoundingClientRect();
      const top = scroller === rail ? (rail.querySelector(".fd-brand")?.getBoundingClientRect().bottom ?? n.top) : n.top;
      const c = current.getBoundingClientRect();
      // the margin (scroll-padding-block of the list in the CSS) leaves the edge's fade on the gap and the start of the next page, not on the current one
      const margin = parseFloat(getComputedStyle(nav).scrollPaddingTop) || 0;
      const last = scroller.scrollHeight - scroller.clientHeight;
      let to = scroller.scrollTop;
      if (c.top < top + margin) to += c.top - (top + margin);
      else if (c.bottom > n.bottom - margin) to += c.bottom - (n.bottom - margin);
      scroller.scrollTop = Math.min(last, Math.max(0, to));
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
  // the pages do not all fit a narrow phone: the bar scrolls sideways. It stays where it is while the current page is whole
  // in view, so a tab tapped keeps its place under the finger; a page out of view (opened by a link, or the page the app
  // opens on) is brought in at the nearer side, on an item's edge where the strip comes to rest
  useLayoutEffect(() => {
    const place = () => {
      const nav = bar.current;
      const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!nav || !current) return;
      const pad = parseFloat(getComputedStyle(nav).scrollPaddingLeft) || 0;
      const left = current.offsetLeft;
      const right = left + current.offsetWidth;
      if (left - pad < nav.scrollLeft) nav.scrollLeft = left - pad;
      else if (right + pad > nav.scrollLeft + nav.clientWidth) {
        // the first item from which the current one is whole in view: the strip rests on its edge
        const from = [...nav.children].map((item) => (item as HTMLElement).offsetLeft).find((start) => right + pad - (start - pad) <= nav.clientWidth);
        nav.scrollLeft = (from ?? left) - pad;
      }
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
  // the line under the title (its meta and note) folds away with the space above it
  const under = head.querySelector(".fd-head-under");
  const notes = under ? under.getBoundingClientRect().height + px(getComputedStyle(under).marginTop) : 0;
  const toGive = notes + Math.max(0, px(style.paddingTop) - compactPad) + Math.max(0, px(style.paddingBottom) - compactPad);
  const rangeCompact = scroller.scrollHeight - scroller.clientHeight - toGive;
  return rangeCompact < px(style.getPropertyValue("--head-shrink")) + 2;
}

/** The head of a page. Write the title in normal case; actions go in as children.
 *  tools: a row under the title that belongs to the head (the filters of a list): it stays in view with it.
 *  fold: on a phone the tools fold behind one icon button with this name ("filters").
 *  back: the way back, its arrow and its word before the title on its line, at every width.
 *  meta and note: a line under the title.
 *  children: the buttons of the head. On a phone two or more of them are a menu behind one "more actions" button, each
 *  with its icon and word, so the title keeps the line (one stands beside the title as it is, and so does what is not a
 *  button, such as a status). Choosing one shuts the menu.
 *  status: what came of the head's action (a save's error as ErrorText, or a Status "saved"): on the title's line, at its
 *  end beside the buttons, where the whole title leaves it room, else under the line at its end (on a phone at its start,
 *  under the title), in the head, so it stays in sight with the button that was pressed while the page scrolls and when
 *  the head is compact, and the page under the head does not move. An error about one field stands under that field
 *  instead (Field error).
 *  The head stays at the top while the page scrolls and turns compact: no note, no meta, tighter padding (the title keeps its size).
 *  A page that would scroll less than the head's shrink once the head is compact keeps it full (headStays).
 *  still: the head starts full and still, and turns compactable only once its page first scrolls. */
export function PageHeader({
  title,
  subject,
  note,
  back,
  meta,
  tools,
  fold,
  active,
  status,
  still,
  children,
}: {
  title: string;
  /** What the title is about, read out after it but not shown: a form's title is one word ("Edit") so it fits a phone, the
   *  way back beside it names the thing, and a screen reader that lists the headings hears "Edit Example daily". */
  subject?: string;
  note?: ReactNode;
  status?: ReactNode;
  back?: { label: string; href: string };
  meta?: ReactNode;
  tools?: ReactNode;
  fold?: string;
  /** With fold: how many of the folded filters are set; shown on the button, so a list opened by a link does not look unfiltered. */
  active?: number;
  /** The head is held full till its page first scrolls (from then on each scroll settles it, as any head's). For a page taken
   *  to its end as it opens (Chat): the compaction runs at a scroll before its scroll event, so on the first scroll of such a
   *  page with little to scroll a head that started compactable turned compact for a frame, and the page lost its end. Read
   *  when the head mounts. */
  still?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const toolsId = useId();
  const actionsId = useId();
  const folds = Boolean(tools && fold);
  const heading = (
    <h1 title={title}>
      {title}
      {subject && <span className="fd-sr"> {subject}</span>}
    </h1>
  );
  const ref = useRef<HTMLElement>(null);
  // Each scroll of the page's scroller (the one the head's compaction follows, --fd-page) settles, before that frame is drawn,
  // whether the head may turn compact there. The class is set on the element itself: React never changes this className,
  // which is the one the head mounted with (with still, held full till its page first scrolls).
  const [look] = useState(() => cx("fd-head", "fd-head-sticky", still && "fd-head-still"));
  useEffect(() => {
    const head = ref.current;
    if (!head) return;
    const main = head.closest(".fd-main") ?? document.body;
    const onScroll = (event: Event) => {
      const scroller = event.target instanceof Element ? event.target : document.documentElement;
      if (!scroller.contains(head) && !main.contains(scroller)) return;
      if (getComputedStyle(scroller).scrollTimelineName !== "--fd-page") return;
      const still = headStays(head, scroller);
      head.classList.toggle("fd-head-still", still);
      // scrolled past the shrink, the head is compact by its class, not by a running compaction: at a scroller's end that
      // ends on a fraction of a pixel over a half (a chat thread 532.42px tall), the running compaction had the browser
      // set the scroll back every frame, a scroll event each, and a tooltip on the thread closed as it opened
      const shrink = parseFloat(getComputedStyle(head).getPropertyValue("--head-shrink")) || 0;
      head.classList.toggle("fd-head-done", !still && scroller.scrollTop >= shrink);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  return (
    <header ref={ref} className={look}>
      {/* one line on every page: the way back, the title and the buttons, so the title and the buttons stand at one height
          whether a page has a way back, a meta or a note or not */}
      <div className="fd-head-line">
        {back && (
          <a className="fd-head-back" href={back.href}>
            ← <span className="fd-head-back-label">{back.label}</span>
          </a>
        )}
        {/* the whole title, wrapping between its words in the room the buttons leave. With a status the two share the title's
            room, the title first: the status stands after it, at the end of the line beside the buttons, where the title
            leaves it room, else under it (kit.css .fd-head-title) */}
        {status ? (
          <div className="fd-head-title">
            {heading}
            <div className="fd-head-status">{status}</div>
          </div>
        ) : (
          heading
        )}
        {(children || folds) && (
          <div className="fd-head-actions">
            {/* the buttons stand in the head's row as they are (display: contents); on a phone two or more are the menu
                the "more actions" button opens (a popover: a tap outside or Escape shuts it, kit.css) */}
            {children && (
              <div
                id={actionsId}
                className="fd-head-acts"
                popover="auto"
                // a button chosen in the phone's menu shuts it, as a menu does (the focus goes back to "more actions")
                onClick={(e) => {
                  const menu = e.currentTarget;
                  if (menu.matches(":popover-open") && (e.target as Element).closest("button, a")) menu.hidePopover();
                }}
              >
                <InHead.Provider value={true}>{children}</InHead.Provider>
              </div>
            )}
            {children && (
              <div className="fd-head-more">
                <IconButton icon="more" label="more actions" popoverTarget={actionsId} />
              </div>
            )}
            {folds && (
              <div className="fd-head-fold">
                <IconButton icon="filter" label={fold!} count={active || undefined} aria-expanded={open} aria-controls={toolsId} onClick={() => setOpen(!open)} />
              </div>
            )}
          </div>
        )}
      </div>
      {(meta || note) && (
        <div className="fd-head-under">
          {meta && <span className="fd-meta">{meta}</span>}
          {note && <p className="fd-head-note">{note}</p>}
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
 *  On a phone they stand under each other and the page scrolls. */
export function Panes({ children }: { children: ReactNode }) {
  return <div className="fd-panes">{children}</div>;
}

/** The columns of a page (README.md, "Layout system"). From the width class `from` up ("m": main 61rem (976px) and wider,
 *  where the narrowest lead and an assist fit side by side, for a form, an editor or a reading pane and its assist; "l": 1024px,
 *  for a table and its detail; "xl": 1440; "xxl": 2240) they stand side by side and each scrolls on its own; narrower they stand under each other
 *  and scroll together. An assist column (Pane or Cols with `assist`) takes its share of the columns (30 %, 24rem at least)
 *  and the lead all the rest: no column stops at a width of its own. Columns without an assist share the row evenly.
 *  assist: this Cols is itself the assist column of the Cols it stands in.
 *  lead: a line over the columns (what a Settings section is), running the whole row: the columns start under it side by
 *  side, so a lead column and its assist start at one line whatever the length of the line.
 *  title: the columns' heading (a Settings section's name), a SectionHead with the lead as its note: the note stands beside
 *  the title on the title's line where both fit, so the name costs no line of its own over the columns. */
export function Cols({ from, assist, lead, title, children }: { from: "m" | "l" | "xl" | "xxl"; assist?: boolean; lead?: ReactNode; title?: ReactNode; children: ReactNode }) {
  const cols = (
    <div className={cx("fd-cols", `fd-cols-${from}`, assist && "fd-col-assist")}>
      {children}
    </div>
  );
  if (!lead && !title) return cols;
  return (
    <div className="fd-cols-led">
      {title ? <SectionHead title={title} note={lead} /> : <Text block>{lead}</Text>}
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
 *  the cards a column of a quarter of the place.
 *  fill: the items share their row whatever their count (charts): one chart takes the whole panel, two half of it each. */
export function Overview({ label, wide, fill, children }: { label?: string; wide?: ReactNode; fill?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const cols = useEvenColumns(box);
  const cards = (
    <div
      ref={box}
      className={cx("fd-overview", fill && "fd-overview-fill")}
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

/** The panel lanes (README.md, "Layout system"): results read one panel at a time (the comparisons of a benchmark run, of
 *  runs, of a model's levels) stand in columns as wide as the widest comparison among them needs to stand its cells on one
 *  line (40rem at least; Table measures it), as many as fit and never more than there are panels, read down the first and
 *  on in the next, the columns ending as evenly as the panels allow. A long panel (the scenarios, many rows) is one more
 *  panel of a column: no row of short panels stretched to its height, no half of the window empty beside it. */
export function PanelLanes({ children }: { children: ReactNode }) {
  return <div className="fd-lanes">{children}</div>;
}

/** A lane of the panel lanes whose panels the page sets (PanelLanes holding PanelLane, not panels): a model's comparisons in
 *  one, its lists of folds in the next. The lanes stand side by side where each gets 40rem (or what its widest comparison
 *  needs), else under each other in their order; a fold opened lengthens its own lane and moves no panel to another, as
 *  it did in lanes the browser fills (the panels after it went on to the next column). */
export function PanelLane({ children }: { children: ReactNode }) {
  return <div className="fd-lanes-lane">{children}</div>;
}


/** The panels of the panel grid (Pane flow) that a whole row's line follows, or that end the grid: one that ends its row
 *  short of the grid's last track takes the rest of that row (`grid-column-end`), so no track beside it stands empty (at
 *  3440 a model's Advanced stood alone under the first of four tracks, the three beside it empty). The tracks stay as they
 *  are: every panel before it keeps its track, and every section stands on the same tracks. */
export function fillRows(grid: HTMLElement) {
  const all = [...grid.children] as HTMLElement[];
  const panel = (el: Element | undefined) => Boolean(el?.matches(":is(.fd-panel, .fd-form-group):not(.fd-panel-cards, .fd-panel-table)"));
  for (const el of all) el.style.removeProperty("grid-column-end");
  // what is not shown holds no place in a row
  const items = all.filter((el) => el.getBoundingClientRect().width > 0);
  const style = getComputedStyle(grid);
  const tracks = style.gridTemplateColumns.split(" ").map(parseFloat).filter((w) => w > 0);
  if (tracks.length < 2) return;
  const gap = parseFloat(style.columnGap) || 0;
  const start = grid.getBoundingClientRect().left + grid.clientLeft + (parseFloat(style.paddingLeft) || 0);
  const starts = tracks.map((_, k) => start + tracks.slice(0, k).reduce((sum, w) => sum + w + gap, 0));
  const ends = items.filter((el, i) => panel(el) && !panel(items[i + 1]));
  for (const el of ends) {
    const x = el.getBoundingClientRect().left;
    const at = starts.reduce((best, s, k) => (Math.abs(s - x) < Math.abs(starts[best] - x) ? k : best), 0);
    if (at < tracks.length - 1) el.style.setProperty("grid-column-end", `span ${tracks.length - at}`);
  }
}

/** Runs `fillRows` on the panel grid when it mounts, when its width changes and when its panels change. */
function useFilledRows(grid: RefObject<HTMLDivElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    fillRows(el);
    if (typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return;
    let width = el.getBoundingClientRect().width;
    const resized = new ResizeObserver(() => {
      const now = el.getBoundingClientRect().width;
      if (Math.abs(now - width) < 0.5) return;
      width = now;
      fillRows(el);
    });
    const changed = new MutationObserver(() => fillRows(el));
    resized.observe(el);
    changed.observe(el, { childList: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [grid, on]);
}
/** One of the Panes, or a column of Cols. side: the narrow one at the left (a list of conversations, sections, domains);
 *  "wide" for a list whose rows carry more (the runs of a job). assist: the assist column of Cols (Write with AI,
 *  the detail of a row, a test), 30 % of the columns and 24rem at least. beside (with assist): it is drawn only where it
 *  stands beside its lead; where the columns stack it is not drawn, and the page offers what it holds in a Sheet (the Chat
 *  page's numbers, from the composer's context meter).
 *  bare: no box of its own, for panels under each other (a run, a record). flow (with bare): its panels stand in the panel
 *  grid, tracks of 40rem at least, as many as the pane's width holds whatever its number of panels, one panel to a track,
 *  along a row and on in the next, the panels of a row one height (the groups of a Settings section, each a
 *  `FormGroup panel`); a line takes the whole row, and a panel that holds a table as many tracks as its tables need to
 *  stand their cells on one line (Table measures them), the whole row where they need more. foot: stays at its foot (a
 *  composer, a save bar).
 *  resetOn: when it changes, the pane scrolls back to the top (another record), or a thread to its end (another
 *  conversation). thread: a conversation, which follows its end (see useFollowEnd): it opens there and stays there while
 *  what it holds grows; scrolled up it stays where the owner put it, and back at the end it follows again. live: an answer
 *  streams in; scrolled up then, "jump to latest" stands over the foot and takes the owner to the end. On a phone the page
 *  scrolls instead of the pane, and the page follows. With onSubmit it is a form. */
export function Pane({
  side,
  assist,
  beside,
  bare,
  flow,
  label,
  title,
  meta,
  aside,
  foot,
  resetOn,
  thread,
  id,
  onSubmit,
  drop,
  children,
}: {
  side?: boolean | "wide";
  assist?: boolean;
  beside?: boolean;
  bare?: boolean;
  flow?: boolean;
  /** Its name for assistive tech, when it has no title. */
  label?: string;
  title?: ReactNode;
  meta?: ReactNode;
  aside?: ReactNode;
  foot?: ReactNode;
  resetOn?: unknown;
  thread?: { live: boolean };
  /** Files can be dropped on the pane: `root` is what the drop handling (react-dropzone's getRootProps) puts on it,
   *  `over` is true while files are dragged over it (the overlay saying `label` shows). */
  drop?: { root: HTMLAttributes<HTMLElement>; over: boolean; label: string };
  children?: ReactNode;
} & AsForm) {
  const ref = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useFilledRows(grid, Boolean(flow));
  const foots = useRef<HTMLDivElement>(null);
  const follows = useFollowEnd(ref, Boolean(thread), resetOn, Boolean(thread?.live));
  useLayoutEffect(() => {
    if (!thread) ref.current?.scrollTo(0, 0);
  }, [resetOn]);
  // the button goes with its click: the focus goes to the composer's text box (else the foot's first field that takes typing,
  // not a file, a hidden input, a box to tick or a button), not to the page's body. Not after a finger's (or a pen's) tap: a
  // field focused then opens the phone's keyboard over the end it jumped to. What pressed it is the pointer that went down on
  // it (an older Safari's click tells none), forgotten once its click comes, the browser takes it for a scroll or a key is
  // pressed on it; Enter and Space have none.
  const pressedBy = useRef("");
  const jumpToEnd = () => {
    follows.jump();
    const by = pressedBy.current;
    pressedBy.current = "";
    if (by === "touch" || by === "pen") return;
    const field = foots.current?.querySelector<HTMLElement>("textarea") ?? foots.current?.querySelector<HTMLElement>(TYPED);
    field?.focus({ preventScroll: true });
  };
  const className = cx("fd-pane", side && "fd-pane-side", side === "wide" && "fd-pane-side-wide", assist && "fd-col-assist", assist && beside && "fd-pane-beside", bare && "fd-pane-bare", flow && "fd-pane-flow", thread && "fd-pane-thread");
  // a row of its own at the top of the foot, so it stands just above the composer and the thread's view ends above it (it
  // covers no line), also on a phone where the foot sticks to the screen's foot. Its icon and its word: an icon alone is easy
  // to miss on a wide screen.
  const jump = thread?.live && follows.away && (
    <div className="fd-pane-jump">
      <Button
        icon="latest"
        onPointerDown={(e) => (pressedBy.current = e.pointerType)}
        onPointerCancel={() => (pressedBy.current = "")}
        // a key presses it: no pointer does, also when a finger went down on it before and was lifted off it with no click
        onKeyDown={() => (pressedBy.current = "")}
        onClick={jumpToEnd}
      >
        jump to latest
      </Button>
    </div>
  );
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
        {/* a flow's panels stand in a box of their own, the panel grid (a flow whose tracks do not depend on how many parts
            it has): the scrolling body has the window's height and grows no rows */}
        {flow ? (
          <div ref={grid} className="fd-flow fd-flow-grid">
            {children}
          </div>
        ) : (
          children
        )}
      </div>
      {/* a thread with no foot has the jump's row alone at the pane's foot, only while it shows: no empty bar */}
      {foot ? (
        <div ref={foots} className="fd-pane-foot">
          {jump}
          {foot}
        </div>
      ) : (
        jump && <div className="fd-pane-jump-at">{jump}</div>
      )}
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

/** The fields of a pane's foot that take typing, for the focus after "jump to latest" where the foot has no text box: not a
 *  file, a hidden input, a box to tick or a button made of an input. */
const TYPED =
  "input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]), select";

/** How near its end a thread stands at its end: a scroll can stop a fraction of a pixel short of it. */
const AT_END = 2;

/** The keys that scroll up (Shift+Space too). */
const UP_KEYS = ["ArrowUp", "PageUp", "Home"];

/** Whether a scroll up that starts at `from` (under the wheel or the finger, or where the focus is) moves `scroller`: what
 *  it holds is taller than its view, and nothing between them can scroll up (a box inside that can scroll up takes the
 *  scroll first). Not where it stands: the browser has scrolled it before the page is told of the wheel or the finger, so
 *  one turn that takes it to its very top finds it there. */
function scrollsUp(from: Element, scroller: Element) {
  if (!scroller.contains(from)) return false;
  for (let el: Element | null = from; el && el !== scroller; el = el.parentElement)
    if (el.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return false;
  return scroller.scrollHeight > scroller.clientHeight;
}

/** A thread (Pane `thread`) follows its end. It goes to its end when it opens (`on`), when another conversation comes
 *  (`resetOn`) and when the next answer starts (`live` turns true: a question sent, a run that resumes), and again whenever
 *  what it holds changes size while it follows: a streamed chunk, a fold that opens, the composer or the page head that
 *  change height. When the owner scrolls up (the wheel or the touchpad, a finger, the keys, the scrollbar held) it stops
 *  following and stays where the owner put it; back at its end (by scrolling, or `jump`) it follows again. The browser moving it on its own does not count: when what it holds is shorter for a moment
 *  (a part that renders twice), the browser moves the view up to that end, and it grows back before the scroll is told.
 *  `away`: it does not follow now. `body` is the pane's scrolling body; on a phone the page scrolls instead (the head and
 *  the bottom bar stay on the screen), and the page follows. */
function useFollowEnd(body: RefObject<HTMLDivElement | null>, on: boolean, resetOn: unknown, live: boolean) {
  const follow = useRef(true);
  // where it stood after the last scroll it saw; whether the last pointer down was in it, and is held there yet (its
  // scrollbar, a selection)
  const top = useRef(0);
  const pressed = useRef(false);
  const held = useRef(false);
  const [away, setAway] = useState(false);
  const scroller = useCallback(() => {
    const el = body.current;
    if (!el) return null;
    return getComputedStyle(el).overflowY === "auto" ? el : document.scrollingElement;
  }, [body]);
  const toEnd = useCallback(() => {
    const s = scroller();
    if (!s) return;
    s.scrollTop = s.scrollHeight;
    top.current = s.scrollTop;
  }, [scroller]);
  // Scrolled down to its end, it follows again; scrolled up with a pointer held in it, it lets go.
  const settle = useCallback(() => {
    const s = scroller();
    if (!s) return;
    const up = s.scrollTop < top.current;
    if (!up && s.scrollHeight - s.clientHeight - s.scrollTop <= AT_END) follow.current = true;
    else if (up && held.current) follow.current = false;
    top.current = s.scrollTop;
    setAway(!follow.current);
  }, [scroller]);
  // to its end, and it follows from there
  const jump = useCallback(() => {
    follow.current = true;
    setAway(false);
    toEnd();
  }, [toEnd]);
  useLayoutEffect(() => {
    if (on) jump();
  }, [on, resetOn, jump]);
  // the next answer starts: it follows that answer from the end, wherever the owner had scrolled to (one that ends moves
  // nothing)
  const wasLive = useRef(live);
  useLayoutEffect(() => {
    const starts = live && !wasLive.current;
    wasLive.current = live;
    if (on && starts) jump();
  }, [on, live, jump]);
  useEffect(() => {
    const el = body.current;
    if (!on || !el) return;
    // the owner turns to scroll up: it lets go at once, before the scroll comes
    const leave = (from: EventTarget | null) => {
      const s = scroller();
      if (!s || !(from instanceof Element) || !scrollsUp(from, s)) return;
      follow.current = false;
      setAway(true);
    };
    // the wheel or the touchpad turned up
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0) leave(e.target);
    };
    // a finger that moves down drags what is under it down: the view moves up
    let finger = 0;
    const touch = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? finger;
      if (e.type === "touchmove" && y > finger) leave(e.target);
      finger = y;
    };
    // a key that scrolls up from where the focus is in the thread's pane, unless it is typed into a field or Space presses a
    // button. A key from elsewhere on the page (a menu, a tab), or from a dialog over it (a sheet opened from the composer,
    // the kit's dialogs are <dialog>s), moves in its own list or scrolls no thread, though on a phone the page that scrolls
    // holds it too. With nothing focused the browser scrolls what was last clicked in: the thread, if that was in it (the
    // page on a phone).
    const pane = el.parentElement;
    const key = (e: KeyboardEvent) => {
      const space = e.key === " " && e.shiftKey;
      if (!space && !UP_KEYS.includes(e.key)) return;
      const t = e.target;
      if (!(t instanceof HTMLElement) || t.matches("input, textarea, select")) return;
      if (space && t.matches("button, summary, [role=button]")) return;
      if (t !== document.body && t !== document.documentElement) {
        if (pane?.contains(t) && !t.closest("dialog")) leave(t);
        return;
      }
      const s = scroller();
      if (s === document.scrollingElement || pressed.current) leave(s);
    };
    const press = (e: PointerEvent) => {
      pressed.current = e.target instanceof Node && Boolean(scroller()?.contains(e.target));
      held.current = pressed.current;
    };
    const release = () => {
      held.current = false;
    };
    // the body's own scroll, and the page's on a phone (a scroll of the page is told to the document)
    el.addEventListener("scroll", settle, { passive: true });
    document.addEventListener("scroll", settle, { passive: true });
    document.addEventListener("wheel", wheel, { passive: true });
    document.addEventListener("touchstart", touch, { passive: true });
    document.addEventListener("touchmove", touch, { passive: true });
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", press);
    document.addEventListener("pointerup", release);
    document.addEventListener("pointercancel", release);
    const sizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (follow.current) toEnd();
          });
    // the body (its height: the composer, the head), the page (on a phone), and each of the body's parts (what it holds)
    const parts =
      sizes &&
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) if (node instanceof Element) sizes.observe(node);
          for (const node of change.removedNodes) if (node instanceof Element) sizes.unobserve(node);
        }
      });
    if (sizes && parts) {
      sizes.observe(el);
      sizes.observe(document.documentElement);
      for (const part of el.children) sizes.observe(part);
      parts.observe(el, { childList: true });
    }
    return () => {
      el.removeEventListener("scroll", settle);
      document.removeEventListener("scroll", settle);
      document.removeEventListener("wheel", wheel);
      document.removeEventListener("touchstart", touch);
      document.removeEventListener("touchmove", touch);
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", press);
      document.removeEventListener("pointerup", release);
      document.removeEventListener("pointercancel", release);
      sizes?.disconnect();
      parts?.disconnect();
    };
  }, [on, body, scroller, settle, toEnd]);
  return { away, jump };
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

/** A section of the page (note: what the section is, beside the title on its line where both fit, else under it; children: its buttons). */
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

/** A box on the page. Its body is ruled lines (Row, Table, Fold, List) and padded parts (Pad), in any order. */
export function Panel({
  title,
  meta,
  note,
  aside,
  hazard,
  pad,
  inset,
  id,
  focus,
  children,
  ...where
}: {
  /** An anchor to scroll to. */
  id?: string;
  /** The panel a link points at (a settings entry the address names): it comes to rest below the page head when it is
   *  scrolled into view, as a focused Card does. */
  focus?: boolean;
  title?: ReactNode;
  /** A mono line beside the title: data about the panel's content (a count, a time), never a sentence. */
  meta?: ReactNode;
  /** A sentence on how to read the panel ("the median of 3 attempts, the lowest and highest in brackets"): sans,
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
  // a panel whose body is a list of cards or a table (a form's list of entries) takes the whole width of a flow and is
  // no part of its columns
  const kids = Children.toArray(children);
  const cards = kids.some((child) => isValidElement(child) && child.type === Cards);
  const table = kids.some((child) => isValidElement(child) && child.type === Table);
  return (
    <section id={id} className={cx("fd-panel", inset && "fd-panel-inset", cards && "fd-panel-cards", table && "fd-panel-table", focus && "fd-panel-focus")} style={place(where)}>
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
 *  The headline is a second-level heading: the page's PageHeader is its first.
 *  compact: one of several side by side (a smaller word). */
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
          <h2 className="fd-hero-headline">{headline}</h2>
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
 *  label: its name for assistive tech (a region).
 *  fill: in an assist column beside its lead (Write with AI beside the script) the box takes all the height the column
 *  leaves, the column as tall as the view, so what follows it (a composer) stands at the column's foot; stacked under the
 *  lead the limit holds. */
export function Scroll({ max, endOn, label, fill, children }: { max: string; endOn?: unknown; label?: string; fill?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (endOn !== undefined && el) el.scrollTo(0, el.scrollHeight);
  }, [endOn]);
  return (
    <div
      ref={ref}
      className={cx("fd-scroll", fill && "fd-scroll-fill")}
      style={fill ? ({ "--fd-scroll-max": max } as CSSProperties) : { maxHeight: max }}
      role={label ? "region" : undefined}
      aria-label={label}
      tabIndex={0}
    >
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

/** What an assist column holds, over the page from the window's foot where the assist does not stand beside its lead (the
 *  Chat page's numbers below XL, opened from the composer's context meter): its title and a close button in its head, its
 *  body scrolling within 85 % of the window's height. It is open while it is rendered; onClose is called when it closes (the
 *  close button, Esc, or a press on the dimmed page around it). */
export function Sheet({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useModal();
  const titleId = useId();
  return (
    <dialog
      ref={ref}
      className="fd-dialog fd-sheet"
      aria-labelledby={titleId}
      onClose={onClose}
      // (a press on the backdrop lands on the dialog itself, never on its body)
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
    >
      <div className="fd-dialog-body">
        <h2>
          <span id={titleId}>{title}</span>
          <IconButton icon="close" label="close" toEnd onClick={() => ref.current?.close()} />
        </h2>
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
          {shown.map((g, i) => (
            <section key={g.label} className="fd-picker-group" aria-labelledby={`${filterId}-g${i}`}>
              <h3 id={`${filterId}-g${i}`} className="fd-picker-head">
                {g.label}
              </h3>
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
        aria-label={`${String(shown + 1).padStart(2, "0")}: Move ${entry.name}, ${shown + 1} of ${count}`}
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

/** The filter bar above a list, one pattern on every page: the search field first, then the selects, then the filters that
 *  are on (ActiveFilters) and the buttons. In a page head the kit sizes the fields (kit.css): a select as wide as its longest
 *  option, the search field takes the room left. Selects that belong together stand in an Inline: they go to the next row
 *  together, never one alone. */
export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="fd-toolbar">{children}</div>;
}

/** Fields in the field grid (the fields of one object of a list): as many cells to a row as fit. */
export function FormGrid({ children }: { children: ReactNode }) {
  return <div className="fd-form">{children}</div>;
}

/** A form of named groups: the title, an optional line or more (notes) under it, then the group's fields in the field
 *  grid; the groups flow in columns of 40rem at least, as many as fit and never more than there are groups (a flow: the
 *  groups of one panel fill its width; the panels of a Settings section stand in the panel grid instead, see Pane flow).
 *  Put FormGroup in FormGroups. */
export function FormGroups({ children }: { children: ReactNode }) {
  return <div className="fd-form-groups fd-flow">{children}</div>;
}
/** notes: what the group is and how to fill it, under its title, read before its fields; actions: buttons that act
 *  on the fields above (test the connection, load the tools), in a row under them; result: what they said
 *  (TestLines), under the row, read out as it appears; log: the steps they took, under the result and not read out
 *  (it changes too often). panel: the group is a panel of its own, its title on the band (the groups of a form that
 *  stands on the page, in a `Pane bare`, without FormGroups); without it the group is a section of the panel it stands
 *  in, its title over a hairline (never a frame in a frame). A group without fields (a form's Test connection) is its
 *  notes and its buttons. */
export function FormGroup({ title, notes, actions, result, log, panel, children }: { title: string; notes?: string[]; actions?: ReactNode; result?: ReactNode; log?: ReactNode; panel?: boolean; children?: ReactNode }) {
  const body = (
    <>
      {notes?.map((note) => (
        <Text key={note} block>
          {note}
        </Text>
      ))}
      {children && <div className="fd-form-cols">{children}</div>}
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
/** Fields in the field grid as a FormGroup lays them out, where a group title would repeat the panel's (the name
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

/** True inside the buttons of a page head (PageHeader's children). */
const InHead = createContext(false);

/** A button of a page head with an icon and a word shows its icon alone where the head is narrow, so the head's buttons stand
 *  beside the title on every page alike: one that is not the page's main action (gallery, compare runs) under 1024px, the
 *  main action (new check, save) on a phone, under 761px. Its word stays its name and, where it is not shown, its hint on
 *  hover or long press, as an IconButton's (kit.css). Anywhere else it keeps its word. */
function useHeadWord(icon: IconName | undefined, variant: ButtonLook["variant"], children: ReactNode) {
  const inHead = useContext(InHead);
  const hintId = useId();
  if (!inHead || !icon || typeof children !== "string") return null;
  const main = variant === "primary";
  return {
    invoker: { interestfor: hintId } as object,
    className: main ? "fd-btn-head-main" : "fd-btn-head",
    word: <span className="fd-btn-word">{children}</span>,
    // the hint shows the word from an attribute, so the page has its word once (the button's name)
    hint: <div id={hintId} className="fd-hint fd-hint-word" aria-hidden="true" data-word={children} data-main={main ? "" : undefined} {...({ popover: "hint" } as object)} />,
  };
}

/** Labels are lowercase verbs. Primary at most once per panel; warn is for something that changes the server;
 *  danger deletes something for good. */
/** icon: an icon before the word, for the one main action of a page (save, new conversation).
 *  cut: its word may be cut with an ellipsis where its line is shorter (a long name as a link; the trim tooltip shows it whole).
 *  busy: at work (save while it saves; its word says so, "saving…"): read out as busy and as not to be pressed, it looks so and
 *  its icon blinks, and pressing it does nothing (a form it submits is not sent again, by a click or by Enter in a field). It
 *  keeps the focus, which a disabled button would drop while a screen reader is on it. disabled stays for a button with
 *  nothing to do (save with no change). */
export function Button({
  variant,
  block,
  icon,
  cut,
  busy,
  type = "button",
  toEnd,
  onClick,
  children,
  ...rest
}: ButtonLook & { icon?: IconName; cut?: boolean; busy?: boolean } & Pick<Place, "toEnd"> & NoLook<ButtonHTMLAttributes<HTMLButtonElement>>) {
  const head = useHeadWord(icon, variant, cut ? undefined : children);
  return (
    <>
      <button
        {...rest}
        {...head?.invoker}
        {...(busy && { "aria-busy": true, "aria-disabled": true })}
        // busy: the click is cancelled, so a submit button sends nothing (Enter in a field clicks it too)
        onClick={busy ? (e) => e.preventDefault() : onClick}
        type={type}
        className={cx(buttonClass({ variant, block }), cut && "fd-btn-cut", head?.className)}
        style={place({ toEnd })}
      >
        {icon && <Icon name={icon} />}
        {head ? head.word : cut ? <span className="fd-btn-text">{children}</span> : children}
      </button>
      {head?.hint}
    </>
  );
}

/** A link that looks like a button. icon: as for Button. */
export function LinkButton({ variant, block, icon, children, ...rest }: ButtonLook & { icon?: IconName } & NoLook<AnchorHTMLAttributes<HTMLAnchorElement>>) {
  const head = useHeadWord(icon, variant, children);
  return (
    <>
      <a {...rest} {...head?.invoker} className={cx(buttonClass({ variant, block }), head?.className)}>
        {icon && <Icon name={icon} />}
        {head ? head.word : children}
      </a>
      {head?.hint}
    </>
  );
}

/** A button that shows only an icon: for actions repeated on every item or standing in a toolbar
 *  (run, copy, delete, test, select all). label is its name, read out and shown as a hint on hover
 *  or long press, never for the focus (hover.ts); hint, when given, is a longer hint shown instead (the name stays label).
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
  subject,
  some,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  /** Keep the label for assistive tech only (a checkbox in a table row). */
  hideLabel?: boolean;
  /** What the box is about, read out after the label but not shown: rows that show the same label (a model's older results
   *  under its name) each have a name of their own. */
  subject?: string;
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
      {subject && <span className="fd-sr"> {subject}</span>}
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

/** A labelled control with its help line: a cell of the field grid, its label over its control and the help under it
 *  (an error directly under the control, over the help).
 *  group: the control is a set of buttons, not one input.
 *  required: the field must be filled: an asterisk in the error colour after its label (the control's own `required`
 *  tells a screen reader, so the mark is hidden from it).
 *  aside: a button of the field's own at the end of its label's line (an entry's "remove" in a list of entries), so the
 *  control under it keeps the field's whole width. With group only: a button inside a label would join its control's name. */
export function Field({
  label,
  help,
  error,
  group,
  required,
  htmlFor,
  aside,
  children,
  ...where
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  group?: boolean;
  required?: boolean;
  /** Id of the control, when it is not the first input inside. */
  htmlFor?: string;
  aside?: ReactNode;
  children: ReactNode;
} & Place) {
  const cls = cx("fd-field", where.span === "all" && "fd-field-all");
  const name = (
    <span className="fd-field-label">
      {label}
      {required && (
        <span className="fd-field-required" aria-hidden="true" title="required">
          {" *"}
        </span>
      )}
    </span>
  );
  const body = (
    <>
      {aside && group ? (
        <span className="fd-field-head">
          {name}
          {aside}
        </span>
      ) : (
        name
      )}
      {children}
      {/* the error directly under the control it is about, then the help: under a help of a few lines (a host command's)
          it stood a paragraph away from its control */}
      {error && <FieldError>{error}</FieldError>}
      {help && <span className="fd-field-help">{help}</span>}
    </>
  );
  if (group)
    return (
      <div className={cls} role="group" aria-label={typeof label === "string" ? label : undefined} style={place(where)}>
        {body}
      </div>
    );
  return (
    <label className={cls} htmlFor={htmlFor} style={place(where)}>
      {body}
    </label>
  );
}

/** Two fields that are read together: a text and what it must follow (an MCP call's arguments and the tool's input schema).
 *  Side by side where each gets a control's measure (2 × --measure-control and the gap, by the pair's own width), and
 *  then as tall as the first: their labels on one line, their controls on one, as tall as the first control (the
 *  second's code editor scrolls inside that height, however long its text), their help and errors under them, so an
 *  error under one does not make its box shorter than the other's. Narrower they stand one under the other, each as tall
 *  as its text. */
export function FieldPair({ children, ...where }: { children: ReactNode } & Place) {
  return (
    <div className="fd-pair" style={place(where)}>
      <div className="fd-pair-in">{children}</div>
    </div>
  );
}

export function Input({ invalid, flex, width, ...rest }: { invalid?: boolean } & Pick<Place, "flex" | "width"> & Omit<NoLook<InputHTMLAttributes<HTMLInputElement>>, "width">) {
  // (--fd-placeholder: the room its placeholder needs, which a field in a compact head keeps)
  const look = { ...place({ flex, width }), ...(rest.placeholder ? { "--fd-placeholder": `${rest.placeholder.length}ch` } : {}) } as CSSProperties;
  return <input {...rest} className="fd-input" style={look} aria-invalid={invalid || undefined} />;
}

/** fill: the text being written is the page's work (a summary's prompt): in a column of Cols that stands beside another it
 *  also takes the height its column leaves, as CodeEditor's fill does, and a longer text makes its column scroll; stacked
 *  it is as tall as its text. */
export function Textarea({ invalid, fill, ...rest }: { invalid?: boolean; fill?: boolean } & NoLook<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  return <textarea {...rest} className={cx("fd-textarea", fill && "fd-textarea-fill")} aria-invalid={invalid || undefined} />;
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

/** The words of a flex box, in a box of their own: a flex box drops the spaces between its children ("80" and a range
 *  "(79.9–80)" read "80(79.9–80)"), the words keep them. Every kit box that holds a caller's words in a flex box takes it. */
const Words = ({ children }: { children: ReactNode }) => <span>{children}</span>;

/** A value shown where a control would stand: it cannot be changed here. */
export function FieldValue({ children }: { children: ReactNode }) {
  return (
    <span className="fd-field-value">
      <Words>{children}</Words>
    </span>
  );
}

/** One of several chosen things, with the button that takes it away. label names that button for assistive tech. */
export function Chip({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <span className="fd-chip">
      <span>{children}</span>
      <button type="button" aria-label={label} onClick={onRemove}>
        <Icon name="close" />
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
  /** text, next and ground are legend swatches: a fill in the text colour, a planned cell's outline, a bar's empty ground. */
  tone?: Tone | "text" | "next" | "ground";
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
  tone?: Tone | "text" | "next" | "ground";
  plain?: boolean;
  hollow?: boolean;
  blink?: boolean;
  /** Makes the word a link: it opens the list of what has this state. */
  href?: string;
  children: ReactNode;
}) {
  const word = !plain && tone && tone !== "text" && tone !== "next" && tone !== "ground" ? toneText(tone) : undefined;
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
  const words = <Words>{children}</Words>;
  return href === undefined ? <span className={className}>{words}</span> : <a className={cx(className, "fd-link")} href={href}>{words}</a>;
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
export type EntityKind = "chat" | "job" | "summary" | "run" | "rule" | "approval" | "proposal" | "call" | "server" | "model" | "worker";

const ENTITY_ICON: Record<EntityKind, IconName> = {
  chat: "chat",
  job: "jobs",
  summary: "jobs",
  run: "run",
  rule: "rules",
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
  // a name of several words ("approval #12", "chat 1a2b3c4d") is a span a word, so a squeezed table can wrap it between them
  const parts = Children.toArray(children);
  const text = parts.every((p) => typeof p === "string" || typeof p === "number") ? parts.join("") : null;
  const words = !name && text?.includes(" ") ? text.split(" ") : null;
  return (
    <a {...rest} className={cx("fd-entity-link", mono && "fd-mono", name && "fd-name")}>
      <Icon name={ENTITY_ICON[kind]} />
      <span className={cx("fd-entity-text", !name && "fd-truncate")}>
        {words
          ? words.map((w, i) => (
              <Fragment key={i}>
                {i > 0 && " "}
                <span className="fd-entity-word">{w}</span>
              </Fragment>
            ))
          : children}
      </span>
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

/** An EntityLink with plain text after it ("server · tool"), as one unit: on one line where its room holds both, else the
 *  text stands under the link, whole; a link wider than the whole room is cut (with the tooltip of cut text). */
export function EntityTail({ link, children }: { link: ReactNode; children: ReactNode }) {
  return (
    <span className="fd-entity-tail">
      {link}
      <span className="fd-entity-tail-text">{children}</span>
    </span>
  );
}

/** Children under each other with the panel gap, or the gap given.
 *  measure "prose": the column is at most a line of prose wide (a conversation inside a wider column).
 *  assist: the assist column of Cols when it holds more than one pane (Write with AI and a check's settings under it): it
 *  takes the assist's share and scrolls itself, its parts keep their heights, and a pane in it is at most the column's
 *  height (a conversation scrolls in it, its composer in view, and the parts under it follow). */
export function Column({
  gap,
  align,
  measure,
  assist,
  id,
  onSubmit,
  children,
  ...where
}: { gap?: Gap; align?: "start" | "end"; measure?: "prose"; assist?: boolean; children: ReactNode } & AsForm & Place) {
  const className = cx("fd-col", gapClass(gap), alignClass(align), measure && `fd-measure-${measure}`, assist && "fd-col-assist");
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

/** A small button that shows an amount out of a whole as cells and as text ("34 %"), and opens what it measures: the
 *  composer's context meter, which opens the conversation's numbers. Its name to assistive tech is label and the text.
 *  widest: its widest words ("ctx 100 %"), whose room it keeps, the words at its start, so it is one width before and after
 *  a number comes and the row it stands in stays the same. */
export function MeterButton({ label, value, max, text, widest, onClick }: { label: string; value: number; max: number; text: string; widest?: string; onClick: () => void }) {
  return (
    <button type="button" className={cx(buttonClass({}), "fd-btn-small", "fd-meter-btn")} aria-label={`${label}: ${text}`} onClick={onClick}>
      <Meter value={value} max={max} count={10} tone="text" />
      <span className="fd-meter-btn-text" data-widest={widest}>
        {text}
      </span>
    </button>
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
  children,
}: {
  name: ReactNode;
  tone?: Tone;
  href: string;
  line?: ReactNode;
  when?: ReactNode;
  blink?: boolean;
  /** The Schedule. */
  children: ReactNode;
}) {
  return (
    <div className="fd-lane">
      <a className="fd-lane-name" href={href}>
        <Lamp tone={tone} hollow={!tone || tone === "off"} blink={blink} />
        {name}
      </a>
      {children}
      <div className="fd-lane-note">
        <span className="fd-lane-result">{line}</span>
        <span className="fd-meta">{when}</span>
      </div>
    </div>
  );
}

/** The lanes of a clock (Lane), one under the other (README.md, "Layout system"). Where they have 40rem they share their
 *  columns, as a table's rows do: the names, the time axes and the notes each stand under each other. The note column is
 *  as wide as the widest note on one line where the room allows, the axis takes what is left and keeps 6px a cell; where a
 *  note's result and times do not fit its column on one line, its times go under the result. Narrower, a lane's name, its
 *  axis and its note each take a line. */
export function Clock({ children }: { children: ReactNode }) {
  return (
    <div className="fd-clock">
      <div className="fd-clock-lanes">{children}</div>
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

/** A part of a StackBar: its name, its amount, its colour; estimated: the amount is worked out, not reported ("≈" in the key). */
export type StackPart = { label: string; value: number; tone: Exclude<Cell, "next" | "now" | "">; estimated?: boolean };

/** Parts of a whole laid end to end on one bar, each in its colour, the rest of the whole (`rest`) the bar's empty ground:
 *  what fills a model's context (system prompt, tools, history, reply, and what is free). `mark` outlines a span over the
 *  bar's start (the part of the prompt the server took from its cache). The key under the bar names every part, the mark and
 *  the rest with their amounts (`format`), an estimated one with "≈", each beside a swatch drawn as it is on the bar: a part
 *  in its colour, the mark as its outline, the rest as the ground (edged on the bar and in the key, or it would hardly show
 *  on a dark panel). A figure to assistive tech: `label` names it, the key reads it out. */
export function StackBar({
  parts,
  total,
  mark,
  rest,
  label,
  format = (n) => n.toLocaleString(),
}: {
  parts: StackPart[];
  total: number;
  mark?: { label: string; value: number };
  rest?: string;
  label: string;
  format?: (n: number) => string;
}) {
  const span = total > 0 ? total : 1;
  const pct = (v: number) => `${(Math.max(0, Math.min(span, v)) / span) * 100}%`;
  const used = parts.reduce((sum, p) => sum + Math.max(0, p.value), 0);
  let at = 0;
  return (
    <figure className="fd-stackbar" aria-label={label}>
      <div className="fd-bar fd-stackbar-bar" aria-hidden="true">
        {parts.map((p) => {
          const left = at;
          at += Math.max(0, p.value);
          return p.value > 0 ? <span key={p.label} className={`fd-bar-fill fd-cell-${p.tone}`} style={{ left: pct(left), width: pct(p.value) }} /> : null;
        })}
        {mark && mark.value > 0 && <span className="fd-bar-fill fd-stackbar-mark" style={{ left: 0, width: pct(mark.value) }} />}
      </div>
      <figcaption className="fd-legend">
        {parts.map((p) => (
          <Status key={p.label} tone={p.tone}>
            {p.label} {p.estimated ? "≈" : ""}
            {format(p.value)}
          </Status>
        ))}
        {mark && (
          <Status tone="next">
            {mark.label} {format(mark.value)}
          </Status>
        )}
        {rest && (
          <Status tone="ground">
            {rest} {format(Math.max(0, total - used))}
          </Status>
        )}
      </figcaption>
    </figure>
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

/** Something a machine said, quoted exactly. comment is an italic line above it. */
export function Code({
  inline,
  wrap,
  comment,
  maxHeight,
  lines,
  children,
  ...where
}: {
  inline?: boolean;
  wrap?: boolean;
  comment?: ReactNode;
  /** Scroll inside this height (px). */
  maxHeight?: number;
  /** Scroll inside this many lines (the comment counts as one): the box is as tall as they are plus its padding, so a text
   *  of that many lines shows whole with the padding under it, and a longer one shows that many whole lines, the top of the next in the padding under them, and scrolls. */
  lines?: number;
  children: ReactNode;
} & Place) {
  const className = cx(
    "fd-code",
    inline && "fd-code-inline",
    wrap && "fd-code-wrap",
    (maxHeight !== undefined || lines !== undefined) && "fd-code-scroll",
    lines !== undefined && "fd-code-lines",
  );
  if (inline) return <code className={className}>{children}</code>;
  const style =
    lines !== undefined ? ({ ...place(where), "--code-lines": lines } as CSSProperties) : maxHeight !== undefined ? { ...place(where), maxHeight } : place(where);
  return (
    // tabIndex: the box scrolls, so the keyboard must reach it (axe scrollable-region-focusable)
    <pre className={className} style={style} tabIndex={0}>
      {comment &&<span className="fd-code-comment">{comment}{"\n"}</span>}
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
      <pre className={cx("fd-code", wrap && "fd-code-wrap")} tabIndex={0}>
        {comment && <span className="fd-code-comment">{comment}{"\n"}</span>}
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
 *  between its parts. peek: a quote of what the fold holds, shown while it is closed: after the meta, cut with an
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
        {note && <p>{note}</p>}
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
 *  line: in a stacked row (a record) the column's fact takes a line of its own, where beside another it would break into many
 *  short lines (a schedule that names a summary, an action with its target).
 *  name: the column names the row (a run, a param, a tool that is not a source): stacked, it heads the record with no column
 *  name, as the first source column does where no column has name.
 *  breaks: the column's facts are whole parts (`Parts`: a call's tokens and its two times, a role's categories) that break
 *  onto lines of their own where the row is tight, as its room has them, never inside one ("Chat domain" over "pick": the
 *  column is never narrower than its longest part, kit.css): a tight table with a text stays one line a row
 *  though this column does not keep its one line (it is two lines a row only for the other columns, or where the row does
 *  not hold the text's 20rem even so).
 *  grow: in a table with no text column (figures: a model's calls, tokens and speed by server and model), the table spans its
 *  place where the cells stand on one line, instead of the row ending in an empty cell, and the room is shared: this column
 *  and the figures' each take their share of what is spare, by what they hold, so a name never runs a window's width of
 *  empty before its figures. In a table whose texts stand on lines of their own under the facts
 *  (crowded, two lines a row: the rules at 1280) it takes the rest of the facts' line, and the other facts keep their rooms
 *  where the line holds them, so the facts span the row and stand at the same places in every list. The column that holds
 *  the row's words (its name) grows; never a number. */
export type TableColumn =
  | string
  | { label: string; head?: ReactNode; width?: string; minWidth?: string; room?: string; wrap?: boolean; line?: boolean; name?: boolean; breaks?: boolean; grow?: boolean; role?: "time" | "status" | "source" | "number" };

/** The room each role asks for, in rem (a number's is its width), and the room counted for a column that names none: its
 *  values, a switch or buttons, or the text that takes the rest of the table. */
const ROLE_ROOM = { time: 10.5, status: 8, source: 14, number: 10 } as const;
const OTHER_ROOM = 8;
const remOf = (v: string | undefined) => (v?.endsWith("rem") ? parseFloat(v) : v?.endsWith("px") ? parseFloat(v) / 16 : undefined);

/** A column's room, in rem: its room, least width or role's room, `OTHER_ROOM` for the rest. */
const roomOf = (c: TableColumn): number =>
  typeof c === "string" ? OTHER_ROOM : (remOf(c.room) ?? remOf(c.minWidth) ?? (c.role ? ROLE_ROOM[c.role] : OTHER_ROOM));

/** The width a table's place needs for every column to keep its room, in rem: the sum of their rooms (`roomOf`). kit.css
 *  gives the rooms where the place is at least this wide. */
export function roomsOf(head: TableColumn[]): number {
  return head.reduce<number>((sum, c) => sum + roomOf(c), 0);
}

/** A table Table measures: its wrap, the table, and the card a stickyHead table's wrap stands in (held to its place for a
 *  measure, see `fitTables`). */
type Fitted = { box: HTMLDivElement; table: Element; card: HTMLElement | null };

/** The tables that stand their columns under each other (Table `columnsWith`), by their key. */
const columnGroups = new Map<string, Set<Fitted>>();

/** The width a table's wrap gives its table, as laid out (to the 64th of a pixel): its box less its sides (a scroll bar, a
 *  border, its padding). clientWidth is rounded to a whole pixel, and a table only a fraction of a pixel wider than its place
 *  scrolls sideways: the Models and Verdict tables of a run with three models showed a scroll bar with room to spare (ASM-67).
 *  Every measure of a table's place is this one. */
function placeOf(box: HTMLElement): number {
  const s = getComputedStyle(box);
  return box.getBoundingClientRect().width - (box.offsetWidth - box.clientWidth) - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0);
}

/** How far a width printed by getComputedStyle (a grid's tracks: "294.328px" for 294.328125) may be off: less than the least
 *  step a browser lays out in (1/64 px in Chromium, 1/60 px in Firefox), so a sum of them past its place by one such step
 *  still counts. */
const PRINTED = 0.01;

/** Measures tables and sets what the measure says; all of them are one group (`columnsWith`) or one table alone.
 *  One line: in a place of 640px or more kit.css stands every cell of a table on one line. Each table is laid out at its
 *  content's width (`data-measure`) and every column is held at that width (--fd-th-fit), in a group at the widest of it in
 *  the group's tables, so the columns stand under each other; kit.css gives the rest of the row to the text (Td fill or cut),
 *  or leaves it empty after the last column of a table with no text; a comparison's things compared share what its row's
 *  name leaves of the row, equal shares at every width (`compareShares`). A table that is wider than its place so gets `data-tight` (a group's
 *  tables are tight together): its cells wrap,
 *  its text takes the rest of the row, and the columns that still fit on one line keep it (`keepOneLine`). A table with a
 *  text whose columns do not all keep their line beside the text's 20rem gets `data-crowded="line"`: two lines a row, the
 *  facts in their columns under their names and the text across the row under them (kit.css; --fd-facts, the number of
 *  the facts, and `data-text` on the text's column name are set for it here); a table of records (`stack`) whose facts are
 *  wider than its place even so gets "stack" (kit.css stands its rows as blocks, as under 640px). A table with no text
 *  whose columns' rooms are wider than its place gets "text", then "rooms" (the rooms go), then, for a table of records
 *  whose columns are wider than its place even at their least, "stack", so it never scrolls sideways; a group's columns
 *  but the text are then at least as wide as the widest of them (--fd-th-aligned), unless that makes a table wider than
 *  its place. Under 640px the cells wrap as the table shares
 *  its width, and a group's columns are aligned the same way; a comparison wider than its place so gets "names" (kit.css
 *  stands each row's name on a line over its values; "values" where its texts side by side do not fit, `stackValues`: the
 *  values stand under each other), a table of records that stacks only where it must (Table stack
 *  "over", which kit.css keeps a table under 640px) "stack".
 *  A stickyHead table's card grows with a wider table (kit.css: its border goes round the whole table), so its wrap is as
 *  wide as the table and never shows the overflow: for the measure the card is held to its place (min-width 0, put back at
 *  once). Each measure starts from the tables as they are without it, so it comes out the same for the same places. */
function fitTables(all: Fitted[]) {
  const held = all.map(({ box, card }) => {
    box.removeAttribute("data-tight");
    box.removeAttribute("data-crowded");
    box.removeAttribute("data-hug");
    const was = card?.style.minWidth ?? "";
    if (card) card.style.minWidth = "0px";
    return was;
  });
  const heads = all.map(({ table }) => [...table.querySelectorAll<HTMLElement>(":scope > thead > tr > th")]);
  const unset = (name: string) => heads.forEach((ths) => ths.forEach((th) => th.style.removeProperty(name)));
  // wider than its place: a table grows past it; a table of two lines a row (a grid, `data-crowded="line"`) keeps its width
  // and its facts' columns, each at least as wide as what it holds at its narrowest, add up to more than it
  const tracks = (table: Element) =>
    getComputedStyle(table).getPropertyValue("grid-template-columns").split(" ").reduce((sum, w) => sum + (parseFloat(w) || 0), 0);
  // (to the 64th of a pixel, as laid out: a fraction of a pixel past the place is a scroll bar)
  const over = () =>
    all.some(({ box, table }) => {
      const place = placeOf(box);
      return table.getBoundingClientRect().width > place || (box.getAttribute("data-crowded") === "line" && tracks(table) > place + PRINTED);
    });
  const count = heads[0]?.length ?? 0;
  const same = heads.every((ths) => ths.length === count);
  // the tables whose columns stand under each other: the group, or each table alone where their columns differ
  const sets = same ? [all.map((_, t) => t)] : all.map((_, t) => [t]);
  // the text columns (Td fill) take the rest of the row where the cells wrap: there they are not set
  const text = new Set(
    all.flatMap(({ table }) => {
      const row = table.querySelector(":scope > tbody > tr:not(.fd-group)");
      return row ? [...row.children].flatMap((td, i) => (td.classList.contains("fd-fill") ? [i] : [])) : [];
    }),
  );
  // where a row is two lines (`data-crowded="line"`) the text's column name is not shown and the facts make the columns
  heads.forEach((ths, t) => {
    ths.forEach((th, i) => th.toggleAttribute("data-text", text.has(i)));
    const table = all[t].table as HTMLElement;
    const facts = ths.flatMap((th, i) => (text.has(i) ? [] : [{ th, i }]));
    table.style.setProperty("--fd-facts", String(facts.length));
    // a column that grows (TableColumn grow) takes the rest of the facts' line, and the other facts keep their rooms
    // where the line holds them all (--fd-line-rooms, the facts' rooms that `data-rooms` lists), so a column stands where
    // it stands in every list, whatever its values (kit.css)
    const rooms = table.dataset.rooms?.split(" ").map(Number);
    const grows = rooms && facts.some(({ th }) => th.classList.contains("fd-th-grow"));
    if (grows) {
      table.style.setProperty("--fd-line-cols", `${facts.map(({ th }) => (th.classList.contains("fd-th-grow") ? "minmax(min-content, 1fr)" : "auto")).join(" ")} 0px`);
      table.style.setProperty("--fd-line-rooms", `${facts.reduce((sum, { i }) => sum + (rooms[i] ?? OTHER_ROOM), 0)}rem`);
    } else {
      table.style.removeProperty("--fd-line-cols");
      table.style.removeProperty("--fd-line-rooms");
    }
  });
  const align = () => {
    if (all.length < 2 || !same) return;
    const widths = heads.map((ths) => ths.map((th) => th.getBoundingClientRect().width));
    for (let i = 0; i < count; i++) {
      const most = Math.max(...widths.map((w) => w[i]));
      if (text.has(i) || most <= 0) continue;
      for (const ths of heads) ths[i].style.setProperty("--fd-th-aligned", `${most}px`);
    }
  };
  const alignOrFree = () => {
    unset("--fd-th-aligned");
    align();
    if (over()) unset("--fd-th-aligned");
  };
  unset("--fd-th-fit");
  unset("--fd-th-aligned");
  const oneLine = all.every(({ table }) => getComputedStyle(table).getPropertyValue("--fd-one-line").trim() === "1");
  // a comparison (Table fit): the things compared, every column but the row's name, are as wide as each other
  const compares = all.every(({ table }) => table.classList.contains("fd-table-fit"));
  // a table of records (Table stack): where it is wider than its place even so, its rows stack
  const stacks = all.every(({ table }) => table.classList.contains("fd-table-stack"));
  // one that stacks only where it is wider than its place (Table stack "over"): under 640px kit.css keeps it a table
  const stacksOver = all.every(({ box }) => box.hasAttribute("data-stack-over"));
  if (oneLine) {
    // each column's width with its cells on one line, the table at its content's width (a comparison's least width, which
    // keeps it from squeezing where it scrolls, would stretch its columns here: it is let go for the measure)
    const least = all.map(({ table }) => (table as HTMLElement).style.minWidth);
    for (const { box, table } of all) {
      box.setAttribute("data-measure", "");
      if (compares) (table as HTMLElement).style.minWidth = "0px";
    }
    const one = heads.map((ths) => ths.map((th) => th.getBoundingClientRect().width));
    // what a table adds round its columns (its sides)
    const rim = all.map(({ table }, t) => table.getBoundingClientRect().width - one[t].reduce((sum, w) => sum + w, 0));
    // the table with its text whole too (a finding's detail on one line): what an assist that holds it needs (`sizeAssists`);
    // the text's column is held at its measure without it
    const whole = all.map(({ box, table }) => {
      if (!table.querySelector(":scope > tbody > tr > td.fd-fill :is(p, pre)")) return 0;
      box.setAttribute("data-measure", "whole");
      return table.getBoundingClientRect().width;
    });
    all.forEach(({ box, table }, t) => {
      box.removeAttribute("data-measure");
      (table as HTMLElement).style.minWidth = least[t];
    });
    // the things compared at the widest of them, so the values of a row read across at one spacing
    if (compares) one.forEach((w, t) => (one[t] = w.map((width, i) => (i === 0 ? width : Math.max(...w.slice(1))))));
    const widths = all.map(() => 0);
    for (const set of sets)
      heads[set[0]].forEach((_, i) => {
        const most = Math.ceil(Math.max(...set.map((t) => one[t][i])));
        for (const t of set) {
          heads[t][i].style.setProperty("--fd-th-fit", `${most}px`);
          widths[t] += most;
        }
      });
    // what each table needs to stand its cells on one line (its columns as set, what the table adds round them, its text
    // whole, and a comparison's least width), never less than the 640px kit.css lays a table on one line in: the panel lanes
    // are as wide as their comparisons need so (`sizeLanes`), before the rest is measured in its width
    all.forEach(({ box, table }, t) => {
      const need = Math.max(rim[t] + widths[t], whole[t], parseFloat(getComputedStyle(table).minWidth) || 0, ONE_LINE);
      box.setAttribute("data-need", String(Math.ceil(need)));
    });
    sizeLanes(all);
    sizeAssists(all);
    stackAssists(all);
    if (compares) {
      // a comparison has no text to take the rest and no rooms: the things compared share the whole row, on one line where
      // the row holds them so; where it does not they wrap (tight), and it scrolls past its least
      const tight = over();
      unset("--fd-th-fit");
      if (tight) for (const { box } of all) box.setAttribute("data-tight", "");
      for (const set of sets) compareShares(all, heads, set);
      alignOrFree();
    } else if (over()) {
      unset("--fd-th-fit");
      for (const { box } of all) box.setAttribute("data-tight", "");
      // the columns whose facts break between their parts (TableColumn breaks): not keeping their line keeps the row one line
      const breaks = new Set(heads[0].flatMap((th, i) => (th.hasAttribute("data-breaks") ? [i] : [])));
      const held = keepOneLine(all, heads, one, sets, text, breaks);
      if (text.size > 0 && (!held || over())) {
        // a table with a text whose facts do not all keep their line beside the text's 20rem: two lines a row, the facts in
        // their columns and the text across the row under them (`data-crowded="line"`, kit.css). A table of records whose
        // facts are wider than its place even so, at their least, stacks its rows ("stack"); any other scrolls sideways
        unset("--fd-th-fit");
        for (const { box } of all) box.setAttribute("data-crowded", "line");
        if (stacks && over()) for (const { box } of all) box.setAttribute("data-crowded", "stack");
      } else {
        // a table with no text, its columns' rooms wider than the place: the rooms go (`data-crowded`, kit.css). A table of
        // records still wider than its place, its columns at their least, stacks its rows ("stack"); any other table scrolls
        // sideways
        for (const crowded of stacks ? ["text", "rooms", "stack"] : ["text", "rooms"]) {
          if (!over()) break;
          unset("--fd-th-fit");
          for (const { box } of all) box.setAttribute("data-crowded", crowded);
        }
      }
      alignOrFree();
    }
  } else {
    // a table not on one line (a place under 640px, or one not laid out, in a closed fold) asks for no width of the panel
    // lanes
    for (const { box } of all) box.removeAttribute("data-need");
    sizeLanes(all);
    sizeAssists(all);
    stackAssists(all);
    if (compares) {
      for (const set of sets) compareShares(all, heads, set);
      // a comparison wider than its place as a table even so, its values at their least beside the row's name: each row's
      // name takes a line over its values, which share the width (`data-crowded="names"`, kit.css); one that fits stays a
      // table. A comparison with a text among its values that do not fit side by side stands them under each other too
      // (`stackValues`)
      if (over()) {
        unset("--fd-th-fit");
        for (const { box } of all) box.setAttribute("data-crowded", "names");
        stackValues(all, heads);
      }
    } else if (stacksOver && text.size > 0) {
      // a table of records that stacks only where it must (Table stack "over"), with a text: a place under 640px holds no
      // text beside the facts (on one line a text keeps 20rem beside them), so it stands as a crowded row of 640px or more
      // does, two lines a row (`data-crowded="line"`, kit.css): the facts in their columns under their names, each text
      // across the row under them, as the Rules list shows a rule at 1280 (in a column of the chat at 1280 its four
      // columns shared 535px, and a command of two lines broke word by word in 117px); its facts wider than its place
      // even so, its rows stack ("stack"), as any table of records does under 640px
      for (const { box } of all) box.setAttribute("data-crowded", "line");
      if (over()) for (const { box } of all) box.setAttribute("data-crowded", "stack");
    } else if (stacksOver && over()) {
      // a table of records that stacks only where it must, with no text: a table while its place holds it, cells wrapping;
      // wider than its place even so, its rows stack ("stack")
      for (const { box } of all) box.setAttribute("data-crowded", "stack");
    }
    alignOrFree();
  }
  all.forEach(({ card }, i) => {
    if (card) card.style.minWidth = held[i];
  });
}

/** A comparison (Table fit) in "names" (its row's name over its values, sharing the width) whose values include a text (a
 *  `p` in a compared cell, a verdict's reason): the values stand under each other (`data-crowded="values"`, kit.css) where
 *  they do not fit side by side. Each such table's compared columns are measured with the texts on one line
 *  (`data-measure="text"`, kit.css), the table at its content's width; the share of a column is as wide as the widest of
 *  them, so the row needs that many times the widest column (its cells' padding is in it); where that is more than the
 *  table's place the table's rows stand their values under each other. A table of the same group with no text keeps "names". */
function stackValues(all: Fitted[], heads: HTMLElement[][]) {
  all.forEach(({ box, table }, t) => {
    const n = heads[t].length - 1;
    if (n < 1 || !table.querySelector(":scope > tbody > tr > td:not(:first-child) p")) return;
    const el = table as HTMLElement;
    const [width, minWidth] = [el.style.width, el.style.minWidth];
    const measuring = box.getAttribute("data-measure");
    const crowded = box.getAttribute("data-crowded");
    box.removeAttribute("data-crowded");
    el.style.minWidth = "0px";
    el.style.width = "max-content";
    box.setAttribute("data-measure", "text");
    const widest = Math.max(...heads[t].slice(1).map((th) => th.getBoundingClientRect().width));
    if (measuring === null) box.removeAttribute("data-measure");
    else box.setAttribute("data-measure", measuring);
    el.style.width = width;
    el.style.minWidth = minWidth;
    if (crowded !== null) box.setAttribute("data-crowded", crowded);
    if (n * widest > placeOf(box)) box.setAttribute("data-crowded", "values");
  });
}

/** The width of a table's place from which kit.css stands its cells on one line (`@container (width >= 640px)`). */
const ONE_LINE = 640;

/** The panel lanes (PanelLanes) are as many as each still hold what the widest comparison (Table fit) among their panels
 *  needs to stand its cells on one line (`data-need` on each table's wrap, which `fitTables` sets, and the panel's own sides
 *  round it): `laneWidth` gives the width kit.css stands that many lanes at, set as --fd-lane on the lanes. A table not
 *  measured on one line asks for nothing. */
function sizeLanes(all: Fitted[]) {
  const lanes = new Set<HTMLElement>();
  for (const { box } of all) {
    const set = box.closest(".fd-lanes > .fd-panel, .fd-lanes > .fd-lanes-lane > .fd-panel")?.closest<HTMLElement>(".fd-lanes");
    if (set) lanes.add(set);
  }
  for (const set of lanes) {
    const needs: number[] = [];
    // (the panels of the lanes, or of the lanes the page set)
    for (const panel of [...set.children].flatMap((c) => (c.matches(".fd-lanes-lane") ? [...c.children] : [c]))) {
      if (!(panel instanceof HTMLElement)) continue;
      const width = panel.getBoundingClientRect().width;
      // (a table hidden in a closed fold has no width and asks for nothing)
      for (const box of panel.querySelectorAll<HTMLElement>(".fd-table-wrap[data-need]"))
        if (box.clientWidth > 0 && box.querySelector(":scope > table.fd-table-fit")) needs.push((parseFloat(box.getAttribute("data-need") ?? "") || 0) + width - placeOf(box));
    }
    // (the lanes' room as laid out, to the 64th of a pixel: a whole-pixel room rounded up could make the lanes a fraction
    // wider than their room, and one fewer would stand; the gap between two; and how many they can be: as many as panels,
    // or the lanes the page set)
    const lane = laneWidth(needs, set.getBoundingClientRect().width, parseFloat(getComputedStyle(set).columnGap) || 0, set.children.length);
    if (set.style.getPropertyValue("--fd-lane") !== lane) {
      if (lane) set.style.setProperty("--fd-lane", lane);
      else set.style.removeProperty("--fd-lane");
    }
  }
}

/** An assist column that holds tables (Pane assist, Column assist) is as wide as its widest table needs to stand its cells
 *  on one line (`data-need`, which `fitTables` sets, and the sides round the table), set as --fd-assist-need on the column:
 *  kit.css gives it that where the lead keeps at least as much, else half the row. A table not measured on one line (a
 *  place under 640px, one in a closed fold) asks for nothing, and the column has the 40rem kit.css gives an assist with a
 *  table. At 1920 the rating beside a new benchmark run stood its roles two lines a row in 642px and scrolled beside a
 *  short form, where 818px hold both whole. */
function sizeAssists(all: Fitted[]) {
  const assists = new Set<HTMLElement>();
  for (const { box } of all) {
    const assist = box.closest<HTMLElement>(".fd-col-assist");
    if (assist) assists.add(assist);
  }
  for (const assist of assists) {
    const width = assist.getBoundingClientRect().width;
    const needs: number[] = [];
    for (const box of assist.querySelectorAll<HTMLElement>(".fd-table-wrap[data-need]")) {
      const place = box.getBoundingClientRect().width;
      if (place > 0) needs.push((parseFloat(box.getAttribute("data-need") ?? "") || 0) + width - place);
    }
    const need = needs.length > 0 ? `${Math.ceil(Math.max(...needs))}px` : "";
    if (assist.style.getPropertyValue("--fd-assist-need") !== need) {
      if (need) assist.style.setProperty("--fd-assist-need", need);
      else assist.style.removeProperty("--fd-assist-need");
    }
    if (assist.hasAttribute("data-need") !== !!need) assist.toggleAttribute("data-need", !!need);
  }
}

/** Where a lead holds comparisons (Table fit) and its assist a measured table (--fd-assist-need, `sizeAssists`), the columns
 *  stand under each other (`data-stacked` on the Cols, kit.css) where the lead's widest comparison, with the sides round it,
 *  is wider than what the assist leaves it (the row less the gap and the assist's need, at most half the row; an assist
 *  whose table is not measured, its place under 640px, the width it has): a list
 *  beside a comparison never narrows it to wrapping cells. At 1920 the runs beside a run of four models left its results
 *  910px, the models' columns 188px and their reasons on three lines; under it the run has 1652px. */
function stackAssists(all: Fitted[]) {
  const sets = new Set<HTMLElement>();
  for (const { box } of all) {
    const cols = box.closest(".fd-cols > *")?.parentElement;
    if (cols && cols.querySelector(":scope > .fd-col-assist")) sets.add(cols);
  }
  for (const cols of sets) {
    const assist = cols.querySelector<HTMLElement>(":scope > .fd-col-assist")!;
    // an assist whose table is not measured on one line (its place under 640px) leaves the lead what it does not take: at
    // 1440 the runs stood 384px beside a run, unmeasured, and its results wrapped in the 770px left
    const given = parseFloat(assist.style.getPropertyValue("--fd-assist-need")) || (assist.querySelector(".fd-table-wrap") ? assist.getBoundingClientRect().width : 0);
    const row = cols.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(cols).columnGap) || 0;
    let lead = 0;
    for (const column of cols.children) {
      if (column === assist || !(column instanceof HTMLElement)) continue;
      const width = column.getBoundingClientRect().width;
      for (const box of column.querySelectorAll<HTMLElement>(".fd-table-wrap[data-need]")) {
        if (box.clientWidth <= 0 || !box.querySelector(":scope > table.fd-table-fit")) continue;
        // the sides round the table: its panel's, and the column's round the panel or round the lanes it stands in
        const panel = box.closest<HTMLElement>(".fd-panel") ?? box;
        const lanes = panel.closest<HTMLElement>(".fd-lanes");
        const place = (lanes && column.contains(lanes) ? lanes : panel).getBoundingClientRect().width;
        lead = Math.max(lead, (parseFloat(box.getAttribute("data-need") ?? "") || 0) + panel.getBoundingClientRect().width - placeOf(box) + width - place);
      }
    }
    const stacked = given > 0 && lead > 0 && Math.ceil(lead) > row - gap - Math.min(given, (row - gap) / 2) + 0.5;
    if (cols.hasAttribute("data-stacked") !== stacked) cols.toggleAttribute("data-stacked", stacked);
  }
}

/** The width the panel lanes (`--fd-lane`, kit.css: 40rem at least, as many as fit in `room` with `gap` between them, never
 *  more than `most`) are laid out at, whose comparisons need `needs`, with their panels' sides, to stand their cells on one
 *  line: as many lanes as each still hold the widest need (and 40rem), one where none does, in whole pixels; "" (the lanes'
 *  own 40rem) where none was measured. Lanes nearest the need, narrower too, wrapped the values they compare: at 1920 two
 *  lanes of 818px stood a run's levels on three lines a cell, at 3440 three of 1046px did, where one of 1652px and two of
 *  1578px hold them on one line. */
export function laneWidth(needs: number[], room: number, gap: number, most: number): string {
  if (needs.length === 0) return "";
  const need = Math.max(...needs);
  const width = (count: number) => (room - (count - 1) * gap) / count;
  let count = 1;
  for (let n = 2; n <= most && width(n) >= LANE_LEAST && Math.floor(width(n)) >= Math.ceil(need); n++) count = n;
  // (one lane: the whole room, or the need where that is wider, as before; kit.css never stands two where one is that wide)
  return `${Math.floor(count === 1 ? Math.max(room, Math.ceil(need)) : width(count))}px`;
}

/** The least width of a panel lane, as kit.css has it (40rem). */
const LANE_LEAST = 640;

/** A comparison (Table fit), its cells on one line or wrapping (tight, or a place under 640px): the things compared, every
 *  column but the row's name, are as wide as each other (--fd-th-fit), so the values of a row read across at one spacing:
 *  an equal share of what the name leaves of the row, so a comparison spans its place at every width (kit.css draws a rule
 *  at the start of each thing compared, so each reads as a band of its own however wide). The name is
 *  on one line where the shares are still as wide as the widest compared column on one line (its longest value), else as
 *  wide as those shares leave it, never narrower than its own longest word; where the shares are narrower than that even
 *  so, each is that wide and the table scrolls sideways, its name standing still. The row is the table's place, or its least width (minWidth) where that is wider. `set`: the tables whose
 *  columns stand under each other get the same widths. */
function compareShares(all: Fitted[], heads: HTMLElement[][], set: number[]) {
  const n = heads[set[0]].length - 1;
  // (a table not laid out, hidden in a closed panel, has no row to share)
  if (n < 1 || set.some((t) => all[t].box.clientWidth <= 0)) return;
  const sizes = set.map((t) => {
    const el = all[t].table as HTMLElement;
    const [width, minWidth] = [el.style.width, el.style.minWidth];
    const row = Math.max(placeOf(all[t].box), parseFloat(getComputedStyle(el).minWidth) || 0);
    el.style.minWidth = "0px";
    el.style.width = "0px";
    const least = heads[t].map((th) => th.getBoundingClientRect().width);
    // each column at the width of what it holds, measured as the table's one-line width is (`data-measure`): the name's
    // width on one line, a figure's column at least the number measure (kit.css); and each compared column's values alone
    // on one line (`data-measure="values"`, kit.css: no column's own width, and a sentence in a cell, a verdict's reason,
    // and an address wrap in whatever the values leave them and do not count)
    const box = all[t].box;
    const measuring = box.getAttribute("data-measure");
    el.style.width = "max-content";
    box.setAttribute("data-measure", "");
    const most = heads[t].map((th) => th.getBoundingClientRect().width);
    box.setAttribute("data-measure", "values");
    const values = heads[t].map((th) => th.getBoundingClientRect().width);
    if (measuring === null) box.removeAttribute("data-measure");
    else box.setAttribute("data-measure", measuring);
    el.style.width = width;
    el.style.minWidth = minWidth;
    return { row, least, most, values };
  });
  const atLeast = Math.ceil(Math.max(...sizes.flatMap((s) => s.least.slice(1))));
  // the shares fill the row to the 64th of a pixel the browser lays out in (rounded down to whole pixels, the few left over would
  // be handed out by the table unevenly, to the column of the longest content first)
  const share = (name: number) => Math.floor(Math.min(...sizes.map((s) => (s.row - name) / n)) * 64) / 64;
  const oneLine = Math.ceil(Math.max(...sizes.map((s) => s.most[0])));
  // the widest compared column on one line (a figure's at least the number measure), and what its longest value (or its
  // head's longest line) takes alone, a sentence or an address left out
  const widest = Math.ceil(Math.max(...sizes.flatMap((s) => s.most.slice(1))));
  const longest = Math.ceil(Math.max(...sizes.flatMap((s) => s.values.slice(1))));
  // the name on one line where the shares still hold the longest value of every compared column on one line, else what
  // those leave of the row, never narrower than its longest word (kit.css: a comparison's row name breaks between its
  // words, never inside one; squeezed to its least it broke "GPU busy" into a letter or two a line). The values keep their
  // line before the name does: a scenario's long title on one line took 60 % of the row at 1280 and broke "does not fit"
  // and "42.5 (38.0–47.1) tok/s" over three lines in 110px columns. A figure's column width is no value: held at the
  // number measure, a check's numbers in the 1280 run page left "inodes used on /var/lib/docker" two lines beside 160px
  // columns of "41%"
  const left = Math.floor(Math.min(...sizes.map((s) => s.row)) - n * Math.max(longest, atLeast));
  const name = Math.max(Math.ceil(Math.max(...sizes.map((s) => s.least[0]))), Math.min(oneLine, left));
  // the things compared are figures (role number: a check's value and its limits): each column is as wide as a figure's
  // column in any table (kit.css: the number measure, or the widest figure where that is wider), never a share of a wide
  // row (at 3440 a check's five figures stood 360px apart, a band each); the rest of the row is left at its end, as any
  // table leaves it (`data-hug`, kit.css)
  const figures = set.every((t) => heads[t].slice(1).every((th) => th.classList.contains("fd-th-number")));
  const fill = share(name);
  const hug = figures && Math.max(widest, atLeast) < fill;
  const each = hug ? Math.max(widest, atLeast) : Math.max(fill, atLeast);
  for (const t of set) {
    all[t].box.toggleAttribute("data-hug", hug);
    heads[t].forEach((th, i) => th.style.setProperty("--fd-th-fit", `${i === 0 ? name : each}px`));
  }
}

/** A tight table keeps on one line the columns that still fit so: each table is laid out as narrow as its cells let it
 *  (the text at its 20rem), and what its place has beyond that goes to the columns, the one that needs least first, each
 *  at its width with its cells on one line (`one`, measured before; --fd-th-fit, which kit.css adds to the column's room)
 *  while every table of the set has that much left. `sets`: the tables whose columns stand under each other (a group) get
 *  the same columns, each at its widest in them; `text`: the text columns, which are not set. Says whether every column
 *  kept its line, but those of `breaks` (TableColumn breaks), whose parts break onto lines of their own where they do not. */
function keepOneLine(all: Fitted[], heads: HTMLElement[][], one: number[][], sets: number[][], text: Set<number>, breaks: Set<number> = new Set()): boolean {
  const least = all.map(({ box, table }, t) => {
    const el = table as HTMLElement;
    const was = el.style.width;
    el.style.width = "0px";
    const widths = heads[t].map((th) => th.getBoundingClientRect().width);
    const left = placeOf(box) - el.getBoundingClientRect().width;
    el.style.width = was;
    return { widths, left };
  });
  // whether every column that wants more than its least kept its one line
  let held = true;
  for (const set of sets) {
    const wants = heads[set[0]].flatMap((_, i) => {
      if (text.has(i)) return [];
      const want = Math.ceil(Math.max(...set.map((t) => one[t][i])));
      const costs = set.map((t) => want - least[t].widths[i]);
      return Math.max(...costs) > 0.5 ? [{ i, want, costs }] : [];
    });
    // the column that grows (TableColumn grow: the rows' names) keeps its line first, then the one that needs least: the
    // Models table at 1280 kept its figures' names whole and broke a model's name after "test-"
    const grows = (i: number) => heads[set[0]][i].classList.contains("fd-th-grow");
    wants.sort((a, b) => Number(grows(b.i)) - Number(grows(a.i)) || Math.max(...a.costs) - Math.max(...b.costs));
    for (const { i, want, costs } of wants) {
      if (costs.some((cost, k) => cost > least[set[k]].left)) {
        if (!breaks.has(i)) held = false;
        continue;
      }
      costs.forEach((cost, k) => {
        least[set[k]].left -= Math.max(cost, 0);
        heads[set[k]][i].style.setProperty("--fd-th-fit", `${want}px`);
      });
    }
  }
  return held;
}

/** Measures a table (`fitTables`) when it mounts and whenever it, its wrap or a stickyHead table's card's place changes size,
 *  or what its cells hold changes (a link that loads its name: "run #41" became "run #41 of daily" in a table that keeps its
 *  width, and the column kept the old measure, the name cut to "run…"), or the fonts finish loading (a measure taken in the
 *  fallback font held a rule's long name 40px short of its line in the real one), with the other tables of its group
 *  (`group`, Table `columnsWith`). The measure runs the frame after a change, so it never
 *  changes a size inside the observer's own callback (each change is measured once, and a measure that changes nothing
 *  ends it). */
function useOneLineFit(wrap: RefObject<HTMLDivElement | null>, group?: string) {
  useLayoutEffect(() => {
    const box = wrap.current;
    const table = box?.firstElementChild;
    if (!box || !table) return;
    const card = box.classList.contains("fd-table-wrap-sticky") && box.parentElement?.classList.contains("fd-panel")
      ? box.parentElement : null;
    const self: Fitted = { box, table, card };
    let members = group ? columnGroups.get(group) : undefined;
    if (group && !members) columnGroups.set(group, (members = new Set()));
    members?.add(self);
    const measure = () => fitTables(members ? [...members] : [self]);
    // gone: what its measure set goes, and the rest of its group is measured without it
    const leave = () => {
      box.removeAttribute("data-tight");
      box.removeAttribute("data-crowded");
      box.removeAttribute("data-need");
      sizeLanes([self]);
      sizeAssists([self]);
      stackAssists([self]);
      for (const th of table.querySelectorAll<HTMLElement>(":scope > thead > tr > th")) {
        th.style.removeProperty("--fd-th-aligned");
        th.style.removeProperty("--fd-th-fit");
      }
      if (!members || !group) return;
      members.delete(self);
      if (members.size) fitTables([...members]);
      else columnGroups.delete(group);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return leave;
    let frame = 0;
    const again = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const watch = new ResizeObserver(again);
    watch.observe(box);
    watch.observe(table);
    if (card?.parentElement) watch.observe(card.parentElement);
    // the measure sets attributes and styles only, which this does not watch: it never wakes itself
    const changed = typeof MutationObserver === "undefined" ? null : new MutationObserver(again);
    changed?.observe(table, { childList: true, subtree: true, characterData: true });
    // a font that loads after the measure widens its text without changing a size the observers watch where the row stays as
    // tall (a rule's name wrapping beside its seven conditions): the measure is taken again with the fonts loaded
    const fonts = document.fonts as FontFaceSet | undefined;
    fonts?.addEventListener("loadingdone", again);
    return () => {
      watch.disconnect();
      changed?.disconnect();
      fonts?.removeEventListener("loadingdone", again);
      cancelAnimationFrame(frame);
      leave();
    };
  }, [wrap, group]);
}

/** A table. head names its columns; the body is tbody elements of Tr and Td.
 *  On a narrow screen it scrolls inside itself; with stack each row becomes a record of a few lines there instead: its name
 *  (the source column) heading it with the cells before it and its buttons, its facts side by side under that, each after
 *  the name of its column, its text on a line of its own. minWidth keeps the scrolling kind from squeezing its columns; a column's `room`
 *  (and the width of a time or status) is a minimum width it keeps only where its container holds the rooms of all the
 *  columns (`roomsOf`); narrower, every column squeezes (a wrapping column name stays short there).
 *  stack "over": records only where the table, its cells wrapping, is wider than its place; in a place under 640px that holds
 *  it (a rule the chat drafted, in the chat's column) it stays a table with its column names (`fitTables`, kit.css).
 *  From 640px every cell stands on one line, each column as wide as what it holds, and the rest of the row stays empty after
 *  the last column (or goes to a column with grow); where that does not fit the cells wrap and the text (Td fill) takes the rest (`fitTables`).
 *  fit: a comparison, whose columns are the things compared: a table at every width (never stacked), measured as any table,
 *  scrolling sideways where it is wider than its place even so (minWidth) with its first column (the row's name) standing still;
 *  in a place under 640px where it is wider than its place as a table, the row's name takes a line over its values, which
 *  share the whole width (no sideways scroll).
 *  columnsWith: tables of a page with the same columns and the same key (the checks and the summaries of Jobs, the tables of
 *  a comparison) stand their columns under each other: each column is as wide as the widest of it in them. */
export function Table({
  dense,
  fit,
  columnsWith,
  head,
  stack,
  stickyHead,
  minWidth,
  children,
}: {
  dense?: boolean;
  fit?: boolean;
  columnsWith?: string;
  head?: TableColumn[];
  stack?: boolean | "over";
  /** The column names stay at the top of the pane that scrolls while the rows go under them.
   *  The table then does not scroll sideways of its own: use it with stack, or where it is never wider than its place. */
  stickyHead?: boolean;
  minWidth?: string;
  children: ReactNode;
}) {
  const columns = (head ?? []).map((c) => (typeof c === "string" ? { label: c } : c));
  // the names of the columns for the stacked rows and for the text under the facts in line mode (kit.css reads --fd-l1 …
  // --fd-l12); a column with no name has none, so no empty box stands before its cell
  const labels = Object.fromEntries(columns.map((c, i) => [`--fd-l${i + 1}`, c.label ? JSON.stringify(c.label) : "none"]));
  // a stacked row (kit.css): its name (the column with name, or else the first source column) heads it with the cells before
  // it (data-name, its place among the first six columns) and the row's buttons (a column with no name after it, --fd-oN) on
  // one line; a fact of a column with line takes a line of its own under that (--fd-wN, a flex basis)
  const named0 = columns.findIndex((c) => "name" in c && c.name);
  const nameAt = !stack ? -1 : named0 >= 0 ? named0 : columns.findIndex((c) => "role" in c && c.role === "source");
  const named = nameAt >= 0 && nameAt < 6;
  const lines = Object.fromEntries(
    columns.flatMap((c, i) => {
      if (named && i <= nameAt) return [];
      if (named && c.label === "") return [[`--fd-o${i + 1}`, "2"]];
      return "line" in c && c.line ? [[`--fd-w${i + 1}`, "100%"]] : [];
    }),
  );
  // a last column with no name holds the row's buttons: stacked, they stand at the end of the row
  const acts = columns.length > 1 && columns[columns.length - 1].label === "";
  // a comparison under 640px: how many things it compares, the columns its values share under the row's name (kit.css)
  const compared: Record<string, number> = fit ? { "--fd-compared": Math.max(columns.length - 1, 1) } : {};
  // the columns of whole parts (breaks), counted from 1: kit.css never breaks one of their parts inside itself
  const breaksAt = columns.flatMap((c, i) => ("breaks" in c && c.breaks ? [i + 1] : [])).join(" ");
  // the rooms of the columns, for a table with a column that grows: on the facts' line of a crowded table (Table measures
  // it) the other facts keep them where the line holds them
  const rooms = columns.some((c) => c.grow) ? (head ?? []).map(roomOf).join(" ") : undefined;
  const wrap = useRef<HTMLDivElement>(null);
  useOneLineFit(wrap, columnsWith);
  return (
    <div ref={wrap} tabIndex={0} className={cx("fd-table-wrap", stickyHead && "fd-table-wrap-sticky")} data-aligned={columnsWith ? "" : undefined} data-stack-over={stack === "over" ? "" : undefined}>
      <table className={cx("fd-table", dense && "fd-table-dense", fit && "fd-table-fit", stack && "fd-table-stack", acts && "fd-table-act")} data-name={named ? nameAt + 1 : undefined} data-breaks={breaksAt || undefined} data-rooms={rooms} style={{ minWidth, "--fd-table-min": minWidth, "--fd-rooms": `${roomsOf(head ?? [])}rem`, ...labels, ...lines, ...compared } as CSSProperties}>
        {columns.length > 0 && (
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={i} scope="col" className={cx(c.wrap && "fd-th-wrap", c.role && `fd-th-${c.role}`, c.grow && "fd-th-grow") || undefined} data-breaks={c.breaks ? "" : undefined} style={c.width || c.minWidth || c.room ? ({ width: c.width, minWidth: c.minWidth, "--fd-th-room": c.room } as CSSProperties) : undefined}>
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

/** A row of a Table. off: what it stands for is switched off. group: a heading row over the rows after it (an MCP domain
 *  over its tools): its cells stand in the table's columns, on the raised ground. facts: the group row's cells after its name
 *  (its first cell, the GroupHead) are the group's own facts in the table's columns (a model's totals over a row per
 *  purpose), not buttons and a description: stacked, it stands as a record does, on the band, its name on a line of its own
 *  and each fact under its column's name. */
export function Tr({ off, selected, group, facts, children }: { off?: boolean; selected?: boolean; group?: boolean; facts?: boolean; children: ReactNode }) {
  const folded = useContext(Folded);
  return (
    <tr
      className={cx(off && "fd-off", group && "fd-group", group && facts && "fd-group-facts", folded && "fd-folded") || undefined}
      aria-selected={selected ? "true" : undefined}
      aria-hidden={folded || undefined}
      inert={folded || undefined}
    >
      {children}
    </tr>
  );
}

const Folded = createContext(false);
/** The rows of a group under its heading row (Tr group, GroupHead with onToggle). Closed, they stay in the table out of
 *  sight: they take no room and no reader or key reaches them, but the table still counts them in its columns' widths, so
 *  the columns stand where they stand while the group is open and nothing moves when it opens or closes. */
export function GroupRows({ open, children }: { open: boolean; children: ReactNode }) {
  return <Folded.Provider value={!open}>{children}</Folded.Provider>;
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

/** The name of a group row (Tr group: an MCP domain over its tools), a heading as a card's title is. With onToggle it is the
 *  button that opens and closes the group's rows, a chevron before the name; the page keeps whether it is open.
 *  linked: the name holds links (a model's server and model on the Models page, each opening its calls); a link cannot
 *  stand in a button, so the button is the chevron alone, named by the name, and the name stands after it. */
export function GroupHead({ open, onToggle, linked, children }: { open?: boolean; onToggle?: (open: boolean) => void; linked?: boolean; children: ReactNode }) {
  const nameId = useId();
  return (
    <h3 className="fd-group-head">
      {onToggle && linked ? (
        <span className="fd-group-linked">
          <button type="button" className="fd-card-toggle fd-group-toggle" aria-expanded={Boolean(open)} aria-labelledby={nameId} onClick={() => onToggle(!open)}>
            <Icon name="chevron" />
          </button>
          <span id={nameId} className="fd-group-name">
            <Words>{children}</Words>
          </span>
        </span>
      ) : onToggle ? (
        <button type="button" className="fd-card-toggle fd-group-toggle" aria-expanded={Boolean(open)} onClick={() => onToggle(!open)}>
          <Icon name="chevron" />
          <span>{children}</span>
        </button>
      ) : (
        <span className="fd-group-name">
          <Words>{children}</Words>
        </span>
      )}
    </h3>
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

/** When something happened, in a table's time column: its day and its time on one line where the table's rows are one line
 *  (640px or more), the time under the day where its column squeezes, on one line again where the table stands as blocks
 *  (under 640px). day may be a link (the calls of that day). */
export function Stamp({ day, time }: { day: ReactNode; time: ReactNode }) {
  return (
    <span className="fd-stamp">
      <span className="fd-meta">{day}</span>
      <span className="fd-meta">{time}</span>
    </span>
  );
}

/** Facts as name and value pairs, each pair as wide as it is, the pairs following each other on the line. The list sits in
 *  a box of its own that is its size container: a narrow list (under 26rem) stands each name over its value, whatever the
 *  width of the page around it. */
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
    <div className="fd-kv-pair">
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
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
    // a code block of the text scrolls sideways: the keyboard must reach it (the sanitizer keeps no tabindex)
    root.querySelectorAll<HTMLElement>("pre").forEach((pre) => pre.setAttribute("tabindex", "0"));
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
/** Whether the head of a card (its first part) is wholly in view: inside every box that scrolls it, below the room that
 *  box's scroll padding keeps for a sticky head, and inside the window below the page's own (the root's). A box with no
 *  size (not laid out) is not in view. */
function headInView(card: HTMLElement): boolean {
  const head = (card.firstElementChild as HTMLElement | null) ?? card;
  const box = head.getBoundingClientRect();
  if (box.height === 0) return false;
  const padding = (el: Element) => parseFloat(getComputedStyle(el).scrollPaddingTop) || 0;
  for (let p = card.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const room = p.getBoundingClientRect();
    if (box.top < room.top + padding(p) || box.bottom > room.bottom) return false;
  }
  return box.top >= padding(document.documentElement) && box.bottom <= window.innerHeight;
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
      <p ref={ref} className={cx("fd-wrap", open ? "fd-pre-line" : "fd-clamp")}>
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

/** The small mono line: when, how many, where from. block: a line of its own. clamp: a text a machine wrote, shown in at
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
 *  tone colours it. block: a paragraph of its own. wrap: long words break; nowrap: it stays on one line;
 *  keep: it keeps the line breaks it was written with. whole: a name in a line of text that is never broken at its
 *  hyphens (a line breaks between names); one longer than its place still wraps inside itself.
 *  cut: a line of its own, cut with an ellipsis where it is longer than its place (the whole text shows as a tooltip);
 *  in a table's stacked rows it wraps instead. */
export function Text({
  kind,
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
  const className = cx(kind && `fd-${kind}`, toneText(tone), wrap && "fd-wrap", nowrap && "fd-nowrap", keep && "fd-keep", whole && "fd-whole", cut && "fd-text-cut") || undefined;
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

/** An address (a URL) as text: where its line ends it breaks after one of its separators (: / . ? & =, not inside "://"),
 *  not inside a name or a number, and not at a hyphen (each piece is a box of its own, which the browser does not break at "-") ("http://host-a:" over "11434/v1" in a phone's facts, not "http://host-a:11" over
 *  "434/v1"); only a part longer than the whole line breaks inside itself. */
export function Address({ children }: { children: string }) {
  const parts = children.split(/(?<=[:/.?&=])(?!\/)/);
  return (
    <span className="fd-address">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          <span>{part}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** Parts of one line joined by dots ("ran 5m ago · next in 3h"). The line breaks only between parts, and a dot shows only
 *  between two parts on one line: a wrapped line neither ends nor starts with a dot (the dot before a part that starts a line
 *  is hidden, kit.css); a part longer than its place wraps inside itself. Empty parts (false, null, "") are left out. Put it
 *  inside a Meta or a Text for the style. */
export function Parts({ children }: { children: ReactNode }) {
  const parts = Children.toArray(children).filter((part) => part !== "");
  return (
    <span className="fd-parts">
      {parts.map((part, i) => (
        <span key={i} className="fd-whole">
          {i > 0 && <span className="fd-parts-sep"> · </span>}
          {part}
        </span>
      ))}
    </span>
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
