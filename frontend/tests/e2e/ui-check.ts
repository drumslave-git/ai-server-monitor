// The checks every page takes in its default state and in each of its open states (ui-states.spec.ts): nothing overlaps,
// no text is cut, nothing scrolls sideways, and colours and roles pass axe. What counts as an overlap or as cut text is
// written out at `layoutFaults`, one rule per finding kind; axe (@axe-core/playwright) judges contrast and accessibility.
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** What opens a part of the page: a disclosure (aria-expanded), a menu or a popover, a details' summary. */
export const OPENERS =
  '[aria-expanded="false"], [aria-haspopup]:not([aria-expanded]), [popovertarget], details:not([open]) > summary';

/** The open things on the page: their count tells that an opener opened something and that closing it shut it again. */
export const openCount = (page: Page) =>
  page.evaluate(
    () => document.querySelectorAll('[aria-expanded="true"], :popover-open, dialog[open], details[open]').length,
  );

/** The layer an opener opened, as a selector: a modal dialog or a popover sit over the page, and only what is in them is
 *  checked while they are open (the page under them is covered on purpose). Null when it opened in the page's flow. */
export const openLayer = (page: Page) =>
  page.evaluate(() => (document.querySelector("dialog[open]") ? "dialog[open]" : document.querySelector(":popover-open") ? ":popover-open" : null));

/** The opener's name for a test step and a picture: its label or its text, short. */
export const openerName = (opener: Locator) =>
  opener.evaluate((el) =>
    (el.getAttribute("aria-label") || el.textContent || el.tagName).replace(/\s+/g, " ").trim().slice(0, 40),
  );

/** Everything the layout rules find in `scope` (the whole page, or the open layer), one line each. The rules:
 *  - checked are the lines of text (each line box of a text node) and the controls (buttons, links, fields, summaries and
 *    the ARIA roles of controls) that are shown: not hidden, not transparent, not in a box of 1px or less (text for screen
 *    readers), not with pointer-events none, and in view, inside every box above them that scrolls or clips; of the page
 *    under what is pinned at the window's top (the sticky head) and foot (the phone's bottom bar), only what lies between
 *    them: the page scrolls under those on purpose;
 *  - "text over text": the middle halves of two lines of text of different elements cross (the outer quarters are left out:
 *    a font's line box is taller than its letters, so lines that sit close touch there without a letter touching); a line
 *    and a control count only by the part that is seen in the boxes above them (a long line of a scrolling `pre` runs on past
 *    the box that clips it, and what is clipped overlaps nothing);
 *  - "control over control": the boxes of two controls, neither inside the other, cross by 2px or more each way;
 *  - both overlap rules compare what is pinned with what is pinned and the page with the page, never the one with the
 *    other: the page scrolls under the pinned head and bar, and a line or control half under them is on its way out;
 *  - "covered": the topmost element at the middle of a line or a control is neither it, in it, nor around it (something else
 *    is painted over it); only where the page shows content: below what is pinned at the window's top (the sticky head) and
 *    above what is pinned at its foot (the phone's bottom bar);
 *  - "under the bottom bar": with the page scrolled to its end (`atEnd`), a line or control lies under what is pinned at the
 *    window's foot;
 *  - "narrow code": a block of code (`Code`) is narrower than the place it stands in (not a Command, whose buttons stand right
 *    after its text, nor the markdown prose's pre);
 *  - "cut": a line of text reaches by more than 1px past the nearest box above it that does not show what overflows it
 *    (on each axis on its own), that box clips (overflow hidden or clip; one that scrolls shows the rest by scrolling) and
 *    does not cut on purpose (text-overflow: ellipsis sideways, a line clamp at the foot, at the foot of a box a
 *    scroll-driven animation shrinks as the page scrolls, as the sticky head's under-row is); or a line stands across the
 *    window's edge, part in and part out, with nothing above it that clips or scrolls sideways (a line wholly outside the
 *    window was moved out of it, as a closed drawer is, and is not cut). */
export function layoutFaults(page: Page, scope: string | null, atEnd = false) {
  return page.evaluate(
    ({ scope, atEnd }) => {
      const CONTROL =
        'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"]';
      const root = scope ? document.querySelector(scope) : document.body;
      if (!root) return [`the open layer ${scope} is gone`];
      const W = window.innerWidth;
      const H = window.innerHeight;
      const name = (el: Element) => {
        const id = el.id ? `#${el.id}` : "";
        const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
        return `${el.tagName.toLowerCase()}${id}${cls}`;
      };
      const said = (s: string) => JSON.stringify(s.replace(/\s+/g, " ").trim().slice(0, 40));
      type Box = { left: number; top: number; right: number; bottom: number };
      const cross = (a: Box, b: Box) => ({
        w: Math.min(a.right, b.right) - Math.max(a.left, b.left),
        h: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
      });

      // what is pinned at the window's top and foot, and so where the page shows content
      let top = 0;
      let foot = H;
      const footBars: Element[] = [];
      const pinned: Element[] = [];
      for (const el of document.querySelectorAll("body *")) {
        const pos = getComputedStyle(el).position;
        if (pos !== "fixed" && pos !== "sticky") continue;
        if (scope && root.contains(el)) continue;
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = el.getBoundingClientRect();
        if (r.width < W / 2 || r.height === 0) continue;
        if (r.top <= 1 && r.bottom < H / 2) {
          top = Math.max(top, r.bottom);
          pinned.push(el);
        } else if (r.bottom >= H - 1 && r.top > H / 2) {
          foot = Math.min(foot, r.top);
          footBars.push(el);
          pinned.push(el);
        }
      }

      // the room an element is seen in: the window, cut by every box above it that scrolls or clips
      const seenIn = (el: Element) => {
        const room = { left: 0, top: 0, right: W, bottom: H };
        for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX === "visible" && s.overflowY === "visible") continue;
          const r = a.getBoundingClientRect();
          if (s.overflowX !== "visible") {
            room.left = Math.max(room.left, r.left);
            room.right = Math.min(room.right, r.right);
          }
          if (s.overflowY !== "visible") {
            room.top = Math.max(room.top, r.top);
            room.bottom = Math.min(room.bottom, r.bottom);
          }
        }
        return room;
      };
      const shown = (el: Element) => {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        if (getComputedStyle(el).pointerEvents === "none") return false;
        for (let a: Element | null = el; a; a = a.parentElement) {
          const r = a.getBoundingClientRect();
          if (getComputedStyle(a).overflow !== "visible" && (r.width <= 1 || r.height <= 1)) return false;
        }
        return true;
      };
      // the part of a box that is seen in its room: what a box above it clips or scrolls away is not there to overlap anything
      const seenPart = (b: Box, room: Box): Box => ({
        left: Math.max(b.left, room.left),
        top: Math.max(b.top, room.top),
        right: Math.min(b.right, room.right),
        bottom: Math.min(b.bottom, room.bottom),
      });
      const inside = (b: Box, room: Box) => {
        const x = (b.left + b.right) / 2;
        const y = (b.top + b.bottom) / 2;
        return x >= room.left && x <= room.right && y >= room.top && y <= room.bottom;
      };

      type Item = { el: Element; box: Box; what: string; pin?: boolean };
      const lines: Item[] = [];
      const faults: string[] = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const text = n.textContent ?? "";
        const el = n.parentElement;
        if (!el || !text.trim() || !shown(el)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const room = seenIn(el);
        for (const r of range.getClientRects()) {
          if (r.width < 1 || r.height < 1) continue;
          const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          // cut: past the nearest box above it that does not show what overflows, if that box clips and does not cut on
          // purpose; or across the window's edge with nothing above it that clips or scrolls sideways
          let doneX = false;
          let doneY = false;
          for (let a: Element | null = el; a && a !== document.documentElement && !(doneX && doneY); a = a.parentElement) {
            const s = getComputedStyle(a);
            const ar = a.getBoundingClientRect();
            // a box the page's scroll shrinks (the sticky head's under-row) cuts at its foot on purpose: what it holds is on its way out
            const shrinking = a.getAnimations().some((x) => x.timeline && !(x.timeline instanceof DocumentTimeline));
            const clips = (o: string) => o === "hidden" || o === "clip";
            if (!doneX && s.overflowX !== "visible") {
              doneX = true;
              const past = Math.max(box.right - ar.right, ar.left - box.left);
              if (clips(s.overflowX) && past > 1 && s.textOverflow !== "ellipsis")
                faults.push(`cut: ${said(text)} in ${name(el)} reaches ${Math.round(past)}px past the side of ${name(a)}`);
            }
            if (!doneY && s.overflowY !== "visible") {
              doneY = true;
              const past = Math.max(box.bottom - ar.bottom, ar.top - box.top);
              if (clips(s.overflowY) && !shrinking && past > 1 && s.webkitLineClamp === "none")
                faults.push(`cut: ${said(text)} in ${name(el)} reaches ${Math.round(past)}px past the ${box.top < ar.top ? "top" : "foot"} of ${name(a)}`);
            }
          }
          const across = (box.left < W && box.right > W + 1) || (box.right > 0 && box.left < -1);
          if (across && !doneX) faults.push(`cut: ${said(text)} in ${name(el)} reaches past the window's edge`);
          if (inside(box, room)) lines.push({ el, box: seenPart(box, room), what: `${said(text)} in ${name(el)}` });
        }
      }
      const controls: Item[] = [];
      for (const el of root.querySelectorAll(CONTROL)) {
        if (!shown(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        const room = seenIn(el);
        if (inside(box, room)) controls.push({ el, box: seenPart(box, room), what: `${name(el)} ${said(el.getAttribute("aria-label") || el.textContent || "")}` });
      }

      // of the page under what is pinned, only what lies between the pinned top and foot
      const between = (items: Item[]) =>
        items.filter((i) => {
          if ((i.pin = pinned.some((p) => p.contains(i.el)))) return true;
          // by more than 1px: the window hit-tests whole pixels, and a middle half a pixel off the edge reads as on it
          const y = (i.box.top + i.box.bottom) / 2;
          return y > top + 1 && y < foot - 1;
        });
      const seenLines = between(lines);
      const seenControls = between(controls);
      // text over text: the middle halves of two lines of different elements cross
      const mid = (b: Box) => {
        const q = (b.bottom - b.top) / 4;
        return { ...b, top: b.top + q, bottom: b.bottom - q };
      };
      for (let i = 0; i < seenLines.length; i++)
        for (let j = i + 1; j < seenLines.length; j++) {
          const a = seenLines[i];
          const b = seenLines[j];
          if (a.el === b.el || a.pin !== b.pin) continue;
          const c = cross(mid(a.box), mid(b.box));
          if (c.w > 0 && c.h > 0) faults.push(`text over text: ${a.what} and ${b.what}`);
        }
      // control over control: two boxes, neither inside the other, cross by 2px or more each way
      for (let i = 0; i < seenControls.length; i++)
        for (let j = i + 1; j < seenControls.length; j++) {
          const a = seenControls[i];
          const b = seenControls[j];
          if (a.el.contains(b.el) || b.el.contains(a.el) || a.pin !== b.pin) continue;
          const c = cross(a.box, b.box);
          if (c.w >= 2 && c.h >= 2) faults.push(`control over control: ${a.what} and ${b.what}`);
        }
      // covered: something else is painted over the middle of a line or a control, where the page shows content
      for (const item of [...seenLines, ...seenControls]) {
        const x = (item.box.left + item.box.right) / 2;
        const y = (item.box.top + item.box.bottom) / 2;
        if (x < 0 || x > W) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === item.el || item.el.contains(hit) || hit.contains(item.el))) continue;
        faults.push(`covered: ${item.what} under ${hit ? name(hit) : "nothing"}`);
      }
      // under the bottom bar: scrolled to the end, nothing of the page lies under what is pinned at the foot
      if (atEnd)
        for (const item of [...lines, ...controls]) {
          if (footBars.some((bar) => bar.contains(item.el))) continue;
          if (item.box.bottom > foot + 1 && item.box.top < H) faults.push(`under the bottom bar: ${item.what}`);
        }
      // narrow code: a block of code (Code) is as wide as its place; a Command with buttons beside it and the markdown prose's
      // pre are as wide as their longest line, and the box inside a Command is its flex item
      for (const pre of root.querySelectorAll<HTMLElement>("pre.fd-code")) {
        if (pre.closest(".fd-command, .fd-md") || !pre.checkVisibility()) continue;
        const parent = pre.parentElement;
        if (!parent) continue;
        const ps = getComputedStyle(parent);
        const room = parent.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight);
        const width = pre.getBoundingClientRect().width;
        if (room > 0 && width < room - 1) faults.push(`narrow code: ${name(pre)} is ${Math.round(width)}px of its place's ${Math.round(room)}px`);
      }
      return [...new Set(faults)];
    },
    { scope, atEnd },
  );
}

/** The page fills its place: no part of a row is left empty at the end of it, and no stretch of a row lies empty between
 *  one thing and the next. Two measurements, in `scope` or the whole page, one line each:
 *  - field grids (`.fd-form-cols`, `.fd-form`): every row of the grid's direct children (a field, a wide field, a part that is
 *    no field) ends at the grid's right edge, to the pixel (1px: the browser lays out in fractions of one), so a group of fewer
 *    fields than a row holds shares the row and no cells stand at the left with the rest of the row empty;
 *  - tables whose rows' names grow (`table[data-rooms]`, TableColumn grow): between the content of the growing cell (the name)
 *    and the content of the next one on the same line lies no more than a third of the table's width (1/3: the number to
 *    veto; the room is shared, so at 3440 the Models page has about a tenth of the table between its name and the first
 *    figure, where the name used to run on for six tenths before its figures; a short name in a column that a long one widens
 *    leaves its column's share, a quarter or so). */
export function fillFaults(page: Page, scope: string | null) {
  return page.evaluate((scope) => {
    const root = scope ? document.querySelector(scope) : document.body;
    if (!root) return [];
    const faults: string[] = [];
    const label = (el: Element) => el.closest("[aria-label]")?.getAttribute("aria-label") || el.closest("section")?.querySelector("h2, h3")?.textContent || el.className;
    for (const grid of root.querySelectorAll<HTMLElement>(".fd-form-cols, .fd-form")) {
      if (!grid.checkVisibility()) continue;
      const box = grid.getBoundingClientRect();
      const end = box.right - (parseFloat(getComputedStyle(grid).paddingRight) || 0);
      const rows: { top: number; right: number }[] = [];
      for (const child of grid.children) {
        if (!child.checkVisibility()) continue;
        const r = child.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const row = rows.find((x) => Math.abs(x.top - r.top) < r.height / 2);
        if (row) row.right = Math.max(row.right, r.right);
        else rows.push({ top: r.top, right: r.right });
      }
      for (const row of rows)
        if (end - row.right > 1) faults.push(`fill: a row of the fields of "${label(grid)}" ends ${Math.round(end - row.right)}px short of its right edge (${Math.round(box.width)}px wide)`);
    }
    // where the content of a cell lies: the box of its text and of what it holds
    const content = (cell: Element) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const boxes = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      for (const el of cell.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && /^(INPUT|SELECT|BUTTON|SVG|IMG)$/i.test(el.tagName)) boxes.push(r);
      }
      return boxes.length ? { left: Math.min(...boxes.map((r) => r.left)), right: Math.max(...boxes.map((r) => r.right)) } : null;
    };
    for (const table of root.querySelectorAll<HTMLTableElement>("table[data-rooms]")) {
      if (!table.checkVisibility()) continue;
      const width = table.getBoundingClientRect().width;
      const grow = [...(table.tHead?.rows[0]?.cells ?? [])].findIndex((th) => th.classList.contains("fd-th-grow"));
      if (grow < 0) continue;
      for (const tr of table.querySelectorAll("tbody > tr")) {
        const cell = tr.children[grow];
        const at = cell && cell.checkVisibility() ? content(cell) : null;
        if (!at) continue;
        // the next cell with content on the same line: the cells of a stacked row lie under each other, and that is no run
        const here = cell.getBoundingClientRect();
        for (const next of [...tr.children].slice(grow + 1)) {
          const to = next.checkVisibility() ? content(next) : null;
          if (!to) continue;
          if (next.getBoundingClientRect().top < here.bottom - 1 && to.left - at.right > width / 3)
            faults.push(`fill: a run of ${Math.round(to.left - at.right)}px lies empty between "${(cell.textContent ?? "").trim().slice(0, 20)}" and "${(next.textContent ?? "").trim().slice(0, 20)}" in a table ${Math.round(width)}px wide (${label(table)})`);
          break;
        }
      }
    }
    return [...new Set(faults)];
  }, scope);
}

/** What a scroll brings into view stops clear of what is pinned over the page: `target` scrolled to the window's top (as a
 *  link to it, a "scroll to" or a focus does) comes to rest below the sticky head, and scrolled to the window's foot above
 *  the phone's bottom bar. The page scrolls under both on purpose, but a thing it brought into view and left under them is
 *  one the owner cannot see or press. A target in the pinned parts themselves, or one the page cannot scroll that far (at
 *  the page's start or end), is left out. The pinned parts are found as `layoutFaults` finds them. */
export function scrolledClear(target: Locator) {
  return target.evaluate((el) => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    let top = 0;
    let foot = H;
    for (const p of document.querySelectorAll("body *")) {
      const pos = getComputedStyle(p).position;
      if ((pos !== "fixed" && pos !== "sticky") || p.contains(el) || el.contains(p)) continue;
      if (!p.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = p.getBoundingClientRect();
      if (r.width < W / 2 || r.height === 0) continue;
      if (r.top <= 1 && r.bottom < H / 2) top = Math.max(top, r.bottom);
      else if (r.bottom >= H - 1 && r.top > H / 2) foot = Math.min(foot, r.top);
    }
    const out: string[] = [];
    const label = `${el.tagName.toLowerCase()} ${JSON.stringify((el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30))}`;
    el.scrollIntoView({ block: "start" });
    const a = el.getBoundingClientRect();
    if (a.top < top - 1) out.push(`${label} scrolled to the top lies ${Math.round(top - a.top)}px under the sticky head`);
    el.scrollIntoView({ block: "end" });
    const b = el.getBoundingClientRect();
    if (b.bottom > foot + 1) out.push(`${label} scrolled to the foot lies ${Math.round(b.bottom - foot)}px under the bottom bar`);
    return out;
  });
}

/** The page never scrolls sideways, and no pane in it does (a table or a code block scrolls inside itself). A table scrolls
 *  inside itself only where it does not fit: one that reaches past its place by any part of a pixel while it fits at its
 *  narrowest shows a scroll bar for nothing (a run's Models and Verdict tables, three models with room to spare: ASM-67).
 *  Measured by its geometry, to the 64th of a pixel the browser lays out in (scrollWidth and clientWidth are whole pixels,
 *  and headless Chromium draws no scroll bar to look at). Its narrowest: the table at no width, its own least width kept,
 *  without the column widths the kit's measure set (`--fd-th-aligned`, `--fd-th-fit`: those come from the place and would
 *  only say it again). */
export function sideScroll(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) out.push(`the page scrolls sideways: ${doc.scrollWidth} > ${doc.clientWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>("main, .fd-pane-scroll"))
      if (el.scrollWidth > el.clientWidth + 1)
        out.push(`${el.tagName.toLowerCase()}.${el.className} scrolls sideways: ${el.scrollWidth} > ${el.clientWidth}`);
    for (const wrap of document.querySelectorAll<HTMLElement>(".fd-table-wrap")) {
      const table = wrap.querySelector<HTMLElement>(":scope > table");
      if (!table || wrap.clientWidth <= 0) continue;
      const s = getComputedStyle(wrap);
      const box = wrap.getBoundingClientRect();
      // its place as the kit measures it (placeOf): its box less its sides, from where its content starts
      const padding = [parseFloat(s.paddingLeft) || 0, parseFloat(s.paddingRight) || 0];
      const place = box.width - (wrap.offsetWidth - wrap.clientWidth) - padding[0] - padding[1];
      const start = box.left + wrap.clientLeft + padding[0];
      if (table.getBoundingClientRect().right <= start + place) continue;
      const heads = [...table.querySelectorAll<HTMLElement>(":scope > thead > tr > th")];
      const kept = heads.map((th) => [th.style.getPropertyValue("--fd-th-aligned"), th.style.getPropertyValue("--fd-th-fit")]);
      const width = table.style.width;
      heads.forEach((th) => (th.style.removeProperty("--fd-th-aligned"), th.style.removeProperty("--fd-th-fit")));
      table.style.width = "0px";
      const least = table.getBoundingClientRect().width;
      table.style.width = width;
      heads.forEach((th, i) => {
        if (kept[i][0]) th.style.setProperty("--fd-th-aligned", kept[i][0]);
        if (kept[i][1]) th.style.setProperty("--fd-th-fit", kept[i][1]);
      });
      if (least <= place)
        out.push(`a table scrolls sideways though it fits: ${table.getBoundingClientRect().width} > ${place} (at its narrowest ${least}), in "${wrap.closest(".fd-panel")?.querySelector("h2, h3")?.textContent ?? ""}"`);
    }
    return out;
  });
}

/** What axe finds against WCAG 2.1 A and AA (colour contrast among it), in `scope` or the whole page, one line each. */
export async function axeFaults(page: Page, scope: string | null) {
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  if (scope) builder = builder.include(scope);
  const { violations } = await builder.analyze();
  return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")} (${n.failureSummary?.split("\n")[1]?.trim() ?? v.help})`));
}

/** The options of the native selects in `scope`, whose list the browser draws outside the page (a headless browser shows
 *  none): each option's text colour against its background, the option's own, else the select's, else the canvas of the
 *  select's colour scheme, at least 4.5 : 1 as axe asks of text (axe's own colour maths, after axeFaults injected it). */
export function selectOptionFaults(page: Page, scope: string | null) {
  return page.evaluate((scope) => {
    type AxeColor = { alpha: number; parseString(s: string): AxeColor };
    const color = (window as unknown as { axe: { commons: { color: { Color: new () => AxeColor; getContrast(bg: AxeColor, fg: AxeColor): number } } } }).axe.commons.color;
    const parse = (s: string) => new color.Color().parseString(s);
    const root = scope ? document.querySelector(scope) : document.body;
    const out: string[] = [];
    for (const select of root?.querySelectorAll("select") ?? []) {
      if (!select.checkVisibility()) continue;
      const canvas = document.createElement("div");
      canvas.style.cssText = `background: Canvas; color-scheme: ${getComputedStyle(select).colorScheme}`;
      document.body.append(canvas);
      const canvasBg = getComputedStyle(canvas).backgroundColor;
      canvas.remove();
      for (const option of select.options) {
        const own = parse(getComputedStyle(option).backgroundColor);
        const ofSelect = parse(getComputedStyle(select).backgroundColor);
        const bg = own.alpha > 0 ? own : ofSelect.alpha > 0 ? ofSelect : parse(canvasBg);
        const ratio = color.getContrast(bg, parse(getComputedStyle(option).color));
        if (ratio < 4.5) out.push(`select option ${JSON.stringify(option.text)} in ${select.name || select.id || "a select"}: contrast ${ratio.toFixed(2)} < 4.5`);
      }
    }
    return out;
  }, scope);
}

export { expect };
