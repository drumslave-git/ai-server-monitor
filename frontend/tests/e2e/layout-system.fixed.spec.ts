// The layout system (src/kit/README.md, "Layout system") on real pages at six window widths, in both colour schemes:
// where the columns of each template stand, and what holds on every page (no sideways scroll, one page timeline, the type floor).
// With SHOT_DIR set it also takes a picture of every state at every width.
import { expect, test } from "./fixtures";
import { STATES } from "./checks-support";
import {
  atLeast,
  besideFromM,
  box,
  flowGroups,
  load,
  mainWidth,
  noSideScroll,
  onePageTimeline,
  panel,
  typeFloor,
  widthClass,
  WINDOWS,
} from "./layout-support";

const DIR = process.env.SHOT_DIR;
const CHECK_SHOTS = ["check", "check-ai-chat", "check-ai-editor", "check-new"];

for (const { width, height } of WINDOWS) {
  const at = widthClass(width);
  test.describe(`at ${width} (${at})`, () => {
    test.use({ viewport: { width, height } });

    test("Workbench: Write with AI beside the check from 61rem of main, its settings under it in the assist column; stacked, Write with AI between the script and the settings", async ({
      page,
    }) => {
      await load(page, "#/jobs/script:disk");
      const script = await box(panel(page, "Script"));
      const settings = await box(panel(page, "Settings"));
      const assist = await box(
        page.getByRole("region", { name: "Write with AI" }),
      );
      if (besideFromM(width)) {
        expect(assist.x).toBeGreaterThanOrEqual(script.x + script.width);
        expect(assist.y).toBeLessThan(script.y + script.height);
        // the assist column: its share of the row it stands in (--assist-share, 30 %), never under 24rem (--assist-min)
        const row = await page
          .getByRole("region", { name: "Write with AI" })
          .evaluate(
            (el) => el.closest(".fd-cols")!.getBoundingClientRect().width,
          );
        expect(
          Math.abs(assist.width - Math.max(384, row * 0.3)),
          `the assist is ${assist.width}px of a row of ${row}px`,
        ).toBeLessThanOrEqual(1);
        // the settings under Write with AI in the assist column, as wide as it (jobs-check-layout.fixed.spec.ts: under the
        // script they ran below the window beside an idle Write with AI)
        expect(settings.y).toBeGreaterThanOrEqual(assist.y + assist.height);
        expect(Math.abs(settings.x - assist.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(settings.width - assist.width)).toBeLessThanOrEqual(1);
      } else {
        expect(assist.y).toBeGreaterThanOrEqual(script.y + script.height);
        expect(assist.y + assist.height).toBeLessThanOrEqual(settings.y);
        expect(Math.abs(assist.x - script.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(assist.width - script.width)).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
      if (width > 760) await onePageTimeline(page);
      await typeFloor(page);
    });

    test("Dashboard: the findings beside the cards and the clock from L, under them below; the clock beside the cards from a lead of 85rem, under them below, a card taking its row's room", async ({
      page,
    }) => {
      await load(page, "#/dashboard");
      const lead = page.locator(".fd-main > .fd-cols > .fd-col").first();
      const card = await box(page.locator(".fd-overview > *").first());
      const cards = await box(page.locator(".fd-overview").first());
      const clock = await box(panel(page, "Checks and summaries on the clock"));
      const findings = await box(
        page.getByRole("region", { name: "Findings" }),
      );
      const column = await box(lead);
      if (atLeast(at, "L")) {
        expect(
          findings.x,
          "the findings beside the lead",
        ).toBeGreaterThanOrEqual(column.x + column.width);
        expect(findings.y).toBeLessThan(clock.y + clock.height);
      } else {
        expect(
          findings.y,
          "the findings under the clock",
        ).toBeGreaterThanOrEqual(clock.y + clock.height);
      }
      if (column.width >= 85 * 16) {
        expect(clock.x, "the clock beside the cards").toBeGreaterThanOrEqual(
          card.x + card.width,
        );
        expect(Math.abs(clock.y - card.y)).toBeLessThanOrEqual(1);
        // one height with the cards beside it, the bottoms level too (at 2560 the clock ended 36px above the card)
        expect(Math.abs(clock.y + clock.height - (cards.y + cards.height)), "the clock ends where the cards end").toBeLessThanOrEqual(1);
        // the cards a third of the lead, 22rem at least, the clock its 62rem at least: a quarter left a warning's headline
        // wrapped in a narrow block beside a clock with room to spare
        const third = (column.width - 16) / 3;
        expect(cards.width).toBeGreaterThanOrEqual(Math.min(22 * 16, third) - 1);
        expect(cards.width).toBeLessThanOrEqual(Math.max(22 * 16, third) + 1);
        expect(clock.width).toBeGreaterThanOrEqual(62 * 16 - 1);
      } else {
        expect(clock.y, "the clock under the cards").toBeGreaterThanOrEqual(
          card.y + card.height,
        );
        // one summary on: its card takes the row, no empty tracks beside it
        expect(card.width).toBeGreaterThanOrEqual(cards.width - 1);
        expect(Math.abs(clock.width - column.width)).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
      await typeFloor(page);
    });

    test("Dashboard clock: from 40rem the lanes share their columns, a note's times under its result only where the two do not fit; narrower, a lane's name, axis and note each a line", async ({
      page,
    }) => {
      await load(page, "#/dashboard");
      const clock = page.locator(".fd-clock");
      await expect(clock.locator(".fd-lane").first()).toBeVisible();
      const { width: room } = await box(clock);
      const lanes = await clock.locator(".fd-lane").evaluateAll((els) =>
        els.map((lane) => {
          const r = (sel: string) => {
            const b = (sel ? lane.querySelector(sel)! : lane).getBoundingClientRect();
            return { x: b.x, y: b.y, width: b.width, height: b.height };
          };
          // the lines of the result's text: the bottoms of its fragments, a new line where one is lower by more than 8px
          const range = document.createRange();
          range.selectNodeContents(lane.querySelector(".fd-lane-result")!);
          const bottoms = [...range.getClientRects()].filter((b) => b.width > 0).map((b) => b.bottom).sort((a, b) => a - b);
          return {
            name: lane.querySelector(".fd-lane-name")!.textContent,
            lane: r(""),
            title: r(".fd-lane-name"),
            cells: r(".fd-cells"),
            cell: Math.min(...[...lane.querySelectorAll(".fd-cell:not(.fd-cell-now)")].map((c) => c.getBoundingClientRect().width)),
            note: r(".fd-lane-note"),
            result: r(".fd-lane-result"),
            times: r(".fd-lane-note > .fd-meta"),
            resultLines: bottoms.reduce((n, b, i) => (i > 0 && b - bottoms[i - 1] > 8 ? n + 1 : n), 1),
          };
        }),
      );
      expect(lanes.length).toBeGreaterThan(1);
      for (const l of lanes) {
        // a cell keeps its 6px, a result its line (the fixtures' results are short)
        expect(l.cell, `${l.name}: a cell of ${l.cell}px`).toBeGreaterThanOrEqual(6 - 0.5);
        expect(l.resultLines, `${l.name}: the result on one line`).toBe(1);
        // the times beside the result, at the note's end, or under it where the two do not fit the note's line
        if (l.times.y < l.result.y + l.result.height - 1) {
          expect(Math.abs(l.times.x + l.times.width - (l.note.x + l.note.width)), `${l.name}: the times at the note's end`).toBeLessThanOrEqual(1);
        } else {
          expect(l.result.width + 12 + l.times.width, `${l.name}: the times under the result though the two fit its line`).toBeGreaterThan(l.note.width - 1);
        }
      }
      if (room >= 40 * 16) {
        // a table's rows: every lane on one line of name, axis and note, each column at one place and width
        for (const key of ["title", "cells", "note"] as const) {
          const at = new Set(lanes.map((l) => `${Math.round(l[key].x)}:${Math.round(l[key].width)}`));
          expect(at.size, `every lane's ${key} at one place and width`).toBe(1);
        }
        const [l] = lanes;
        expect(l.cells.x, "the axis after the name").toBeGreaterThanOrEqual(l.title.x + l.title.width);
        expect(l.note.x, "the note after the axis").toBeGreaterThanOrEqual(l.cells.x + l.cells.width);
        for (const k of lanes) expect(Math.abs(k.cells.y + k.cells.height / 2 - (k.title.y + k.title.height / 2)), `${k.name}: name and axis on one line`).toBeLessThanOrEqual(2);
      } else {
        for (const k of lanes) {
          expect(k.cells.y, `${k.name}: the axis under the name`).toBeGreaterThanOrEqual(k.title.y + k.title.height);
          expect(k.note.y, `${k.name}: the note under the axis`).toBeGreaterThanOrEqual(k.cells.y + k.cells.height);
          // the axis across the lane, inside its padding
          expect(Math.abs(k.cells.width - (k.lane.width - 40)), `${k.name}: the axis across the lane`).toBeLessThanOrEqual(1);
        }
      }
      await noSideScroll(page);
    });

    test("Approvals: the audit log stays inside its column, its source column keeping its room only where the column has it", async ({
      page,
    }) => {
      await load(page, "#/approvals");
      const log = page.locator("#audit-log");
      await expect(log.locator("tbody tr").first()).toBeVisible();
      const [panelBox, columnBox, sideways] = await log.evaluate((el) => {
        // while the columns stack, the Column lends its parts (display: contents, no box): then the columns are its place
        let col = el.closest(".fd-col") ?? el.parentElement!;
        while (getComputedStyle(col).display === "contents")
          col = col.parentElement!;
        const r = (x: Element) => x.getBoundingClientRect();
        return [
          { x: r(el).x, width: r(el).width },
          { x: r(col).x, width: r(col).width },
          col.scrollWidth - col.clientWidth,
        ] as const;
      });
      expect(
        panelBox.x + panelBox.width,
        "the audit log ends inside its column",
      ).toBeLessThanOrEqual(columnBox.x + columnBox.width + 1);
      expect(
        sideways,
        "its column does not scroll sideways",
      ).toBeLessThanOrEqual(0);
      await noSideScroll(page);
    });

    test("Records: no records page scrolls sideways, its tables inside their pane", async ({
      page,
    }) => {
      for (const hash of [
        "#/jobs",
        "#/proposals",
        "#/approvals",
        "#/benchmarks",
        "#/logs/llm",
        "#/logs/app",
      ]) {
        await load(page, hash);
        await noSideScroll(page);
      }
    });

    // One table of the domains and their tools: the summary, the notices and the table share one edge at main's right, and the
    // head's button stands over them.
    test("MCP tools: the summary, the notices and the tools table fill main and share one edge", async ({
      page,
    }) => {
      await load(page, "#/mcp");
      await expect(page.locator("main tr.fd-group").first()).toBeVisible();
      const parts = await page
        .locator(".fd-pane-bare > .fd-pane-scroll > *")
        .evaluateAll((els) =>
          els
            .filter((el) => el.getBoundingClientRect().width > 0)
            .map((el) => ({
              what: el.className,
              right: el.getBoundingClientRect().right,
            })),
        );
      const block = await box(page.getByRole("region", { name: "Tools" }));
      // main's content box: its inner width (no scrollbar) less its padding
      const main = await page.locator("main").evaluate((el) => {
        const cs = getComputedStyle(el);
        return (
          el.clientWidth -
          parseFloat(cs.paddingLeft) -
          parseFloat(cs.paddingRight)
        );
      });
      expect(
        Math.abs(block.width - main),
        `the tools are ${block.width}px of main's ${main}px`,
      ).toBeLessThanOrEqual(2);
      expect(parts.length).toBeGreaterThan(1);
      for (const p of parts)
        expect(
          Math.abs(p.right - (block.x + block.width)),
          `${p.what} ends at the block's edge`,
        ).toBeLessThanOrEqual(1);
      const sort = await box(
        page
          .locator("header.fd-head")
          .getByRole("button", { name: "sort into domains…" }),
      );
      if (at !== "S")
        expect(
          sort.x + sort.width,
          "the head's button ends at the block's edge, or before",
        ).toBeLessThanOrEqual(block.x + block.width + 1);
      await noSideScroll(page);
    });

    test("Facts: a list of names and values stands its pairs side by side where its line holds them, each name on its value's line", async ({
      page,
    }) => {
      await load(page, "#/benchmarks/1");
      const kv = page.locator("main .fd-kv").first();
      await expect(kv).toBeVisible();
      const m = await kv.evaluate((dl) => {
        const box = dl.getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(dl).columnGap) || 0;
        const pairs = [...dl.querySelectorAll(":scope > .fd-kv-pair")].map(
          (p) => ({
            box: p.getBoundingClientRect(),
            dt: p.querySelector("dt")!.getBoundingClientRect(),
            dd: p.querySelector("dd")!.getBoundingClientRect(),
          }),
        );
        return {
          pairs: pairs.length,
          // the pairs follow each other on a line: one that fits beside the one before it stands there (one that would end
          // within half a pixel of the edge may fall either way: the browser lays out in fractions the boxes round)
          wrapped: pairs.slice(1).filter((p, i) => {
            const before = pairs[i].box;
            const fits = before.right + gap + p.box.width <= box.right - 0.5;
            return fits && Math.abs(p.box.top - before.top) > 1;
          }).length,
          apart: pairs.filter((p) => Math.abs(p.dt.top - p.dd.top) > 1).length,
          right: Math.max(...pairs.map((p) => p.dd.right)) - box.right,
          sameLine:
            pairs.length > 1 &&
            pairs[0].box.width + gap + pairs[1].box.width <= box.width
              ? Math.abs(pairs[0].box.top - pairs[1].box.top) <= 1
              : null,
        };
      });
      expect(m.pairs, "the run has facts").toBeGreaterThan(1);
      expect(m.right, "every value inside the list").toBeLessThanOrEqual(1);
      expect(
        m.wrapped,
        "a pair that fits beside the one before it stands on its line",
      ).toBe(0);
      if (m.sameLine !== null)
        expect(
          m.sameLine,
          "the first two pairs share a line where it holds them",
        ).toBe(true);
      expect(m.apart, "each name on its value's line").toBe(0);
      await noSideScroll(page);
    });

    test("Memory: the list is the narrow side and the note the main column, its body wider than a strip", async ({
      page,
    }) => {
      await load(page, "#/memory/1");
      if (at === "S") {
        // a phone shows the open note alone, under a way back to the list
        await expect(
          page.getByRole("region", { name: "Note", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Notes", exact: true }),
        ).toHaveCount(0);
        await expect(page.locator(".fd-head-back")).toBeVisible();
        return;
      }
      const list = await box(
        page.getByRole("region", { name: "Notes", exact: true }),
      );
      const note = await box(
        page.getByRole("region", { name: "Note", exact: true }),
      );
      if (at === "M") return;
      expect(note.x, "the note stands right of the list").toBeGreaterThan(
        list.x + list.width - 1,
      );
      expect(note.width, "the note is the wider of the two").toBeGreaterThan(
        list.width,
      );
      const body = await box(
        page
          .getByRole("region", { name: "Note", exact: true })
          .locator(".fd-md")
          .first(),
      );
      expect(
        body.width,
        "the note's body is not a narrow strip",
      ).toBeGreaterThan(note.width / 2);
    });

    test("Memory: the note pane beside the list is as tall as its note, not a frame of the whole height; with no note one line", async ({
      page,
    }) => {
      test.skip(
        at === "S" || at === "M",
        "the note stands alone (S) or under the list (M)",
      );
      for (const hash of ["#/memory/1", "#/memory"]) {
        await load(page, hash);
        const pane = page.getByRole("region", { name: "Note", exact: true });
        const m = await pane.evaluate((el) => {
          const content = [...el.children].reduce(
            (sum, c) => sum + c.getBoundingClientRect().height,
            0,
          );
          return {
            height: el.getBoundingClientRect().height,
            content,
            row: el.parentElement!.getBoundingClientRect().height,
          };
        });
        // the pane's frame (its border, 2px) round what it holds; it reaches the row's foot only when its note is that long
        expect(
          m.height - m.content,
          `${hash}: a pane ${Math.round(m.height)}px round ${Math.round(m.content)}px of content`,
        ).toBeLessThanOrEqual(4);
        if (hash === "#/memory")
          expect(
            m.height,
            "one line under the head, far from the whole height",
          ).toBeLessThan(m.row / 2);
      }
      await noSideScroll(page);
    });

    test("Memory: a note's head keeps its title's line the band's height, its icon buttons on it, level with the Notes head", async ({
      page,
    }) => {
      await load(page, "#/memory/1");
      const head = page
        .locator(".fd-panel-head")
        .filter({
          has: page.getByRole("button", { name: "edit", exact: true }),
        });
      const band = await box(head);
      const title = await box(head.locator("h2"));
      const edit = await box(
        head.getByRole("button", { name: "edit", exact: true }),
      );
      // the title's line: the band inside its 2px padding, whatever wraps under it (the meta, where it does not fit beside)
      expect(
        Math.abs(title.y - band.y - 2),
        "the title's line starts at the band's padding",
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(title.height - 44),
        "the title's line is the band's height",
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(edit.y + edit.height / 2 - (title.y + title.height / 2)),
        "the icon buttons on the title's line",
      ).toBeLessThanOrEqual(1);
      const notes = page
        .locator(".fd-panel-head")
        .filter({
          has: page.getByRole("heading", { name: "Notes", exact: true }),
        });
      if (await notes.isVisible()) {
        const other = await box(notes.locator("h2"));
        const otherBand = await box(notes);
        expect(
          Math.abs(other.y - otherBand.y - (title.y - band.y)),
          "both titles stand alike in their bands",
        ).toBeLessThanOrEqual(1);
        if (Math.abs(otherBand.y - band.y) <= 1)
          expect(
            Math.abs(other.y - title.y),
            "heads side by side: their titles level",
          ).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
    });

    test("Section form: the sections a select above the form below L, a list beside it from L; the groups in columns as many as fit at 40rem, as wide as the form together; the section's name heads the form with what it is beside it", async ({
      page,
    }) => {
      await load(page, "#/settings/general");
      const nav = page.getByRole("navigation", { name: "Settings sections" });
      const select = page.getByRole("combobox", { name: "section" });
      const form = await box(page.getByRole("form", { name: "General" }));
      if (atLeast(at, "L")) {
        await expect(select).toBeHidden();
        const list = await box(nav);
        expect(
          list.x + list.width,
          "the list beside the form",
        ).toBeLessThanOrEqual(form.x);
      } else {
        await expect(nav).toBeHidden();
        const picker = await box(select);
        expect(
          picker.y + picker.height,
          "the select above the form",
        ).toBeLessThanOrEqual(form.y);
      }
      // the groups in columns as many as fit at 40rem each, from the form's left edge to its right; under two columns' room
      // under each other, each the form's whole width (README.md, "Layout system": Pane flow)
      const columns = await flowGroups(
        page.getByRole("form", { name: "General" }),
        "general",
      );
      const service = await box(panel(page, "Service"));
      const language = await box(panel(page, "Language and display"));
      if (form.width >= 2 * 40 * 16 + 16)
        expect(
          columns.length,
          `${form.width}px hold two columns of groups`,
        ).toBeGreaterThan(1);
      else
        expect(
          language.y,
          "the groups under each other",
        ).toBeGreaterThanOrEqual(service.y + service.height);
      // the section's name heads the form, what the section is beside it on the name's line where 20rem are left for it (Cols
      // title): the name costs no line of its own; the head runs the whole row (no measure: at 3440 one wrapped at a quarter
      // of the row), and the first group starts at one distance under it in every section
      const starts: number[] = [];
      for (const [section, title] of [
        ["general", "General"],
        ["chat", "Chat"],
        ["storage", "Data retention"],
        ["mcp", "MCP servers"],
        ["jobs", "Jobs"],
      ]) {
        await load(page, `#/settings/${section}`);
        const head = page.locator(".fd-cols-led > .fd-section-head").first();
        const note = head.locator(".fd-head-note");
        await expect(note, `${title} has its intro line`).toBeVisible();
        const h = await box(head);
        const row = await box(page.locator(".fd-cols-led").first());
        expect(
          Math.abs(h.width - row.width),
          `${title}: the head is ${h.width}px of a ${row.width}px row`,
        ).toBeLessThanOrEqual(1);
        const name = head.getByRole("heading", { level: 2, name: title });
        if (atLeast(at, "L")) {
          // beside the list the name is shown, the note on its line
          const [n, t] = [await box(name), await box(note)];
          expect(t.x, `${title}: the note beside the name`).toBeGreaterThanOrEqual(n.x + n.width);
          expect(t.y, `${title}: the note on the name's line`).toBeLessThan(n.y + n.height);
        } else {
          // the select says the section: the name is left to a screen reader, the note stays
          expect((await box(name)).width, `${title}: the name is not shown twice`).toBeLessThanOrEqual(1);
        }
        starts.push(
          Math.round(
            (await box(page.getByRole("form", { name: title }))).y -
              (h.y + h.height),
          ),
        );
      }
      expect(
        new Set(starts).size,
        `the form starts under the intro line at: ${starts.join(", ")}`,
      ).toBe(1);
      await noSideScroll(page);
      await typeFloor(page);
    });

    test("Section form: the section list is as tall as its rows, a list of entries is as wide as the form, and a model's test is a part of the form's columns right after the group it tests", async ({
      page,
    }) => {
      await load(page, "#/settings/mcp");
      if (atLeast(at, "L")) {
        // no tall empty frame under a short list: the pane is its head and its rows
        const side = page.locator(".fd-panes > .fd-pane-side").first();
        const empty = await side.evaluate(
          (el) =>
            el.getBoundingClientRect().height -
            [...el.children].reduce(
              (h, c) => h + c.getBoundingClientRect().height,
              0,
            ),
        );
        expect(
          empty,
          "the side pane has no room under its rows",
        ).toBeLessThanOrEqual(2);
      }
      // the servers (a panel of a table) are as wide as the form: no measure of their own, nothing beside them
      const form = page.getByRole("form", { name: "MCP servers" });
      const list = form.locator(".fd-panel:has(> .fd-table-wrap)").first();
      await expect(list).toBeVisible();
      const [area, listBox] = await Promise.all([box(form), box(list)]);
      expect(
        Math.abs(listBox.width - area.width),
        `the list is ${listBox.width}px of the form's ${area.width}px`,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(listBox.x - area.x)).toBeLessThanOrEqual(1);
      // the table rule: from 64rem of the form every column stands on one line; the address is the row's text (Td fill): it
      // takes the rest of the row, so the table spans its panel as every table of records does; remove stands right before
      // it, by the server's words, never a wide window's width away at the row's far end (README.md, "Tables"); narrower
      // than 640px rows stack
      const table = list.locator("table.fd-table");
      const cells = table.locator("tbody tr").first().locator("td");
      const count = await cells.count();
      expect(count, "switch, name, transport, auth, buttons, address").toBe(6);
      if (area.width >= 64 * 16) {
        const tds = await cells.evaluateAll((all) =>
          all.map((td) => ({
            fill: td.classList.contains("fd-fill"),
            height: td.getBoundingClientRect().height,
            left: td.getBoundingClientRect().left,
            right: td.getBoundingClientRect().right,
            button: td.querySelector("button")?.getBoundingClientRect().right ?? null,
          })),
        );
        const line = tds[0].height;
        for (const [i, td] of tds.entries())
          expect(td.height, `column ${i} stays on one line`).toBeLessThanOrEqual(line + 2);
        expect(tds.map((td) => td.fill)).toEqual([false, false, false, false, false, true]);
        const tableBox = await box(table);
        expect(tableBox.width, "the table spans its panel").toBeGreaterThanOrEqual(listBox.width - 4);
        expect(Math.abs(tds[5].right - (tableBox.x + tableBox.width)), "the address runs to the row's end").toBeLessThanOrEqual(1);
        expect(tds[4].button, "remove stands in the column before the address").not.toBeNull();
        expect(tds[5].left - (tds[4].button ?? 0), "remove stands right before the address").toBeLessThanOrEqual(40);
        if (tableBox.width >= 1400)
          expect(tds[4].right - tableBox.x, "remove stands in the row's first half").toBeLessThan(tableBox.width / 2);
      }
      await expect(
        page.getByRole("button", { name: "remove test-server" }),
      ).toBeVisible();
      await noSideScroll(page);

      // the groups of every form are the flow's columns, the last ending at the form's right edge
      for (const [section, title] of [
        ["general", "General"],
        ["storage", "Data retention"],
      ]) {
        await load(page, `#/settings/${section}`);
        await flowGroups(page.getByRole("form", { name: title }), section);
      }

      // the fields of a group stand next to each other from the grid's start, one gap apart: the first row's fields are
      // one column wide each, the first at the grid's left edge; a grid of as many fields as its row holds, or more, fills
      // that row to its right edge, and a shorter one leaves the rest of the row at its end, never between two fields
      for (const hash of [
        "#/settings/general",
        "#/settings/llm",
        "#/settings/storage",
        "#/jobs/daily/edit",
      ]) {
        await load(page, hash);
        const rows = await page
          .locator(".fd-form-cols, .fd-form")
          .evaluateAll((grids) =>
            grids
              .filter((g) => g.getBoundingClientRect().width > 0)
              .map((g) => {
                const cells = [...g.children]
                  .filter((c) => c.classList.contains("fd-field"))
                  .map((c) => c.getBoundingClientRect());
                const top = cells.length
                  ? Math.min(...cells.map((c) => c.top))
                  : 0;
                const first = cells.filter((c) => Math.abs(c.top - top) < 1);
                const columns = getComputedStyle(g)
                  .gridTemplateColumns.split(" ")
                  .filter(Boolean);
                const gap = parseFloat(getComputedStyle(g).columnGap);
                const row = first.slice().sort((a, b) => a.left - b.left);
                return {
                  label:
                    g.closest("[aria-label]")?.getAttribute("aria-label") ?? "",
                  left: g.getBoundingClientRect().left,
                  right: g.getBoundingClientRect().right,
                  start: row.length ? row[0].left : null,
                  // the room between two fields of the first row beyond the grid's gap
                  apart: row.slice(1).map((c, i) => c.left - row[i].right - gap),
                  last: first.length
                    ? Math.max(...first.map((c) => c.right))
                    : null,
                  fields: cells.length,
                  columns: columns.length,
                  column: parseFloat(columns[0] ?? "0"),
                  // a field of FormWide takes the whole row by the rule: it is no column's width
                  widths: first
                    .map((c) => c.width)
                    .filter((w) => w < g.getBoundingClientRect().width - 1),
                };
              }),
          );
        expect(rows.length, `${hash} has field grids`).toBeGreaterThan(0);
        for (const r of rows) {
          if (r.last === null) continue;
          expect(
            Math.abs((r.start ?? r.left) - r.left),
            `${hash} ${r.label}: the first field stands at the grid's start`,
          ).toBeLessThanOrEqual(1);
          for (const room of r.apart)
            expect(
              Math.abs(room),
              `${hash} ${r.label}: two fields of a row are one gap apart`,
            ).toBeLessThanOrEqual(1);
          if (r.fields >= r.columns)
            expect(
              Math.abs(r.right - r.last),
              `${hash} ${r.label}: the first row ends at ${r.last}, the grid at ${r.right}`,
            ).toBeLessThanOrEqual(1);
          for (const w of r.widths)
            expect(
              Math.abs(w - r.column),
              `${hash} ${r.label}: a field is one column wide`,
            ).toBeLessThanOrEqual(1);
        }
      }

      await load(page, "#/settings/llm");
      // the test is a part of the form's columns as its groups are, never an assist column beside the form (at 1920 that
      // column held the test alone over an empty column while the groups stood in one long column)
      const llm = page.getByRole("form", { name: "Main model" });
      const columns = await flowGroups(llm, "llm");
      await expect(page.locator(".fd-col-assist")).toHaveCount(0);
      // a control fills its cell in the form's field grid, as its label and help do (a number keeps its 10rem measure); a
      // text box fills its cell
      const controls = await llm.evaluate((form) => {
        const rem = parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        const visible = (e: Element) => e.getBoundingClientRect().width > 0;
        const width = (e: Element) => e.getBoundingClientRect().width;
        return {
          rem,
          // the room a field leaves beside its input or select: none (a secret's input shares its line with its button)
          inputs: [
            ...form.querySelectorAll(
              '.fd-field > :is(.fd-input:not([type="number"]), .fd-select)',
            ),
          ]
            .filter(visible)
            .map((c) => width(c.closest(".fd-field")!) - width(c)),
          numbers: [...form.querySelectorAll('.fd-input[type="number"]')]
            .filter(visible)
            .map(width),
          boxes: [...form.querySelectorAll(".fd-field:has(> .fd-textarea)")]
            .filter(visible)
            .map((f) => width(f) - width(f.querySelector(".fd-textarea")!)),
        };
      });
      expect(controls.inputs.length, "the form has inputs").toBeGreaterThan(0);
      expect(controls.numbers.length, "the form has numbers").toBeGreaterThan(0);
      for (const room of controls.inputs)
        expect(room, "an input fills its field").toBeLessThanOrEqual(1);
      for (const w of controls.numbers)
        expect(w, "a number stops at the number measure").toBeLessThanOrEqual(
          10 * controls.rem + 1,
        );
      for (const room of controls.boxes)
        expect(room, "a text box fills its field").toBeLessThanOrEqual(1);
      const connection = await box(panel(page, "Connection"));
      const test = await box(
        page.getByRole("region", { name: "Test connection" }),
      );
      const output = await box(panel(page, "Output"));
      const llmArea = await box(llm);
      expect(test.x, "the test inside the form").toBeGreaterThanOrEqual(
        llmArea.x - 1,
      );
      expect(test.x + test.width).toBeLessThanOrEqual(llmArea.x + llmArea.width + 1);
      expect(
        Math.abs(test.width - connection.width),
        `the test is ${test.width}px wide, the Connection group ${connection.width}px`,
      ).toBeLessThanOrEqual(1);
      if (Math.abs(test.x - connection.x) <= 1) {
        // under the group it tests, before the next one in its column, one gap above it and one below it
        expect(test.y).toBeGreaterThanOrEqual(connection.y + connection.height);
        const above = test.y - (connection.y + connection.height);
        expect(above, "one gap above the test").toBeLessThanOrEqual(32);
        if (Math.abs(output.x - test.x) <= 1) {
          const below = output.y - (test.y + test.height);
          expect(below, "the test comes before the next group").toBeGreaterThanOrEqual(0);
          expect(
            Math.abs(above - below),
            `${above}px above the test, ${below}px below it`,
          ).toBeLessThanOrEqual(1);
        }
      } else {
        // at the head of the next column
        expect(test.x).toBeGreaterThan(connection.x);
        expect(Math.abs(test.y - connection.y)).toBeLessThanOrEqual(1);
      }
      // the panels stand on the grid's tracks (flowGroups checked the rows: one height a row, the next row one gap under it)
      expect(columns.length, "as many tracks as the form holds").toBeGreaterThan(0);
      // the tallest group of a row is as tall as its fields: no empty room framed at its foot (the panel's padding and the
      // last help's margin); the others of its row are as tall as it is
      const feet = await page.locator("main .fd-panel").evaluateAll((panels) =>
        panels
          .filter((p) => p.getBoundingClientRect().height > 0)
          .map((p) => {
            const leaves = [...p.querySelectorAll("*")].filter(
              (e) =>
                e.children.length === 0 && e.getBoundingClientRect().height > 0,
            );
            return {
              title: p.querySelector("h2, h3")?.textContent ?? "",
              top: Math.round(p.getBoundingClientRect().top),
              empty:
                p.getBoundingClientRect().bottom -
                Math.max(
                  ...leaves.map((e) => e.getBoundingClientRect().bottom),
                ),
            };
          }),
      );
      expect(feet.length).toBeGreaterThan(1);
      const rows = new Map<number, typeof feet>();
      for (const f of feet) rows.set(f.top, [...(rows.get(f.top) ?? []), f]);
      for (const row of rows.values()) {
        const least = Math.min(...row.map((f) => f.empty));
        expect(
          least,
          `${row.map((f) => `${f.title} ${Math.round(f.empty)}px`).join(", ")}: the tallest of the row has empty room at its foot`,
        ).toBeLessThanOrEqual(24);
      }
      await noSideScroll(page);
    });

    test("Page head: the way back before the title on its line, the meta under the title; the title and the buttons at the same height on every page", async ({
      page,
    }) => {
      await load(page, "#/jobs/daily");
      const back = await box(page.locator(".fd-head-back"));
      // its word beside its arrow at every width: a bare arrow says nothing of where it goes
      const word = await box(page.locator(".fd-head-back-label"));
      expect(word.width, "the way back shows its word").toBeGreaterThan(20);
      expect(word.y + word.height, "the word on the arrow's line").toBeLessThanOrEqual(back.y + back.height + 1);
      const h1 = await box(page.locator(".fd-head h1"));
      const meta = await box(page.locator(".fd-head-under .fd-meta"));
      expect(
        back.x + back.width,
        "the link stands before the title",
      ).toBeLessThanOrEqual(h1.x + 1);
      expect(back.y, "the link stands on the title's line").toBeLessThan(
        h1.y + h1.height,
      );
      expect(
        meta.y,
        `the meta starts at ${meta.y}, the title ends at ${h1.y + h1.height}`,
      ).toBeGreaterThanOrEqual(h1.y + h1.height - 1);
      // the head's share of the window stays small: a quarter at most on a phone
      const head = await box(page.locator("header.fd-head").first());
      expect(
        head.height / height,
        `the head is ${head.height}px of ${height}`,
      ).toBeLessThanOrEqual(0.25);
      if (width < 640)
        // on every page: the title at 1.125rem and the head's buttons (the menu "more actions" opens, where they are two or
        // more) stand beside each other
        for (const hash of [
          "#/dashboard",
          "#/jobs",
          "#/jobs/daily/edit",
          "#/jobs/new",
          "#/jobs?view=gallery",
          "#/approvals",
          "#/proposals",
          "#/proposals/2",
          "#/memory",
          "#/memory/1",
          "#/mcp",
          "#/benchmarks",
          "#/benchmarks/6",
          "#/benchmarks/new",
          "#/benchmarks/compare/11,71",
          "#/logs/app",
          "#/logs/llm",
          "#/logs/llm/3",
          "#/settings/llm",
          "#/chat",
        ]) {
          await load(page, hash);
          const at = await box(page.locator("header.fd-head").first());
          expect(
            at.height / height,
            `${hash}: the head is ${at.height}px of ${height}`,
          ).toBeLessThanOrEqual(0.25);
        }
      if (width <= 760) {
        // a phone: new check, the list of jobs' main action, stands beside the title, its icon alone; its two other buttons
        // are the menu its "more actions" button opens beside it, each with its icon and word there, under the button and
        // inside the window; Escape shuts it
        await load(page, "#/jobs");
        const title = await box(page.locator(".fd-head h1"));
        const more = page.getByRole("button", { name: "more actions" });
        const button = await box(more);
        expect(button.y, "the menu button beside the title").toBeLessThan(title.y + title.height);
        expect(button.width, "the menu button is its icon").toBeLessThanOrEqual(44.5);
        const newCheck = page.locator(".fd-head-actions").getByRole("link", { name: "new check", exact: true });
        await expect(newCheck).toBeVisible();
        const main = await box(newCheck);
        expect(main.y, "new check beside the title").toBeLessThan(title.y + title.height);
        expect(main.width, "new check is its icon").toBeLessThanOrEqual(44.5);
        await expect(page.locator(".fd-head-actions").getByRole("link", { name: "gallery", exact: true })).toBeHidden();
        await more.click();
        const menu = page.locator(".fd-head-acts:popover-open");
        await expect(menu).toBeVisible();
        const list = await box(menu);
        expect(list.y, "the menu under its button").toBeGreaterThanOrEqual(button.y + button.height - 1);
        expect(list.x, "the menu inside the window").toBeGreaterThanOrEqual(0);
        expect(list.x + list.width, "the menu inside the window").toBeLessThanOrEqual(width);
        await expect(newCheck, "new check stays beside the title").toBeVisible();
        for (const name of ["gallery", "new summary"]) {
          const link = menu.getByRole("link", { name, exact: true });
          await expect(link.locator(".fd-btn-word")).toHaveText(name);
          await expect(link.locator(".fd-btn-word")).toBeVisible();
          expect((await box(link)).width, `${name} says its word`).toBeGreaterThan(88);
        }
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
      } else if (mainWidth(width) < 1024) {
        // a main part narrower than L (a tablet, a window up to 1291px): the list of jobs: its title and its three buttons on one line, gallery and new summary their icons alone, named by
        // their words, which are their hints; new check, the main action, keeps its word
        await load(page, "#/jobs");
        const title = await box(page.locator(".fd-head h1"));
        const actions = await box(page.locator(".fd-head-actions"));
        expect(actions.y, "the buttons beside the title").toBeLessThan(
          title.y + title.height,
        );
        for (const name of ["gallery", "new summary"]) {
          const link = page
            .locator(".fd-head-actions")
            .getByRole("link", { name, exact: true });
          expect(
            (await box(link)).width,
            `${name} is its icon alone`,
          ).toBeLessThanOrEqual(44.5);
          await expect(link.locator(".fd-btn-word")).toHaveText(name);
          // the button's own hint (the one before it may still be closing)
          const hint = page.locator(
            `[id="${await link.getAttribute("interestfor")}"]:popover-open`,
          );
          await expect(async () => {
            await page.mouse.move(0, 0);
            await link.hover();
            await expect(hint).toBeVisible({ timeout: 1500 });
          }).toPass({ timeout: 10000 });
          expect(
            await hint.evaluate(
              (el) => getComputedStyle(el, "::before").content,
            ),
            "the hint says its word",
          ).toBe(`"${name}"`);
          const tip = await box(hint);
          expect(tip.x).toBeGreaterThanOrEqual(0);
          expect(tip.x + tip.width).toBeLessThanOrEqual(width);
          await page.mouse.move(0, 0);
        }
        const main = page
          .locator(".fd-head-actions")
          .getByRole("link", { name: "new check", exact: true });
        await expect(main).toHaveText(/new check/);
        expect(
          (await box(main)).width,
          "the main action keeps its word on a tablet",
        ).toBeGreaterThan(88);
      } else {
        // wider, every button says its word and shows no hint of it
        await load(page, "#/jobs");
        const gallery = page
          .locator(".fd-head-actions")
          .getByRole("link", { name: "gallery", exact: true });
        await expect(gallery).toHaveText(/gallery/);
        expect((await box(gallery)).width).toBeGreaterThan(88);
        await gallery.hover();
        await page.waitForTimeout(800);
        await expect(page.locator(".fd-hint-word:visible")).toHaveCount(0);
      }
      await load(page, "#/jobs/daily");
      // the title's top and the buttons' top stand at one height whether a page has a way back or not
      const tops: { hash: string; title: number; actions: number | null }[] =
        [];
      for (const hash of [
        "#/jobs",
        "#/jobs/daily",
        "#/settings/llm",
        "#/benchmarks",
      ]) {
        await load(page, hash);
        tops.push(
          await page
            .locator("header.fd-head")
            .first()
            .evaluate((el, hash) => {
              const top = el.getBoundingClientRect().top;
              const actions = el.querySelector(".fd-head-actions");
              return {
                hash,
                title:
                  el.querySelector("h1")!.getBoundingClientRect().top - top,
                actions: actions
                  ? actions.getBoundingClientRect().top - top
                  : null,
              };
            }, hash),
        );
      }
      for (const t of tops) {
        expect(
          Math.abs(t.title - tops[0].title),
          `${t.hash}: the title at ${t.title}, on ${tops[0].hash} at ${tops[0].title}`,
        ).toBeLessThanOrEqual(1);
        if (width > 760 && t.actions !== null)
          expect(
            Math.abs(t.actions - t.title),
            `${t.hash}: the buttons at ${t.actions}, the title at ${t.title}`,
          ).toBeLessThanOrEqual(1);
      }
    });

    if (DIR)
      for (const state of STATES.filter((s) => CHECK_SHOTS.includes(s.name)))
        test(`picture: ${state.name}`, async ({ page }, info) => {
          await state.run(page);
          const scheme = info.project.name.endsWith("light") ? "light" : "dark";
          await page.screenshot({
            path: `${DIR}/${state.name}-${width}-${scheme}.png`,
            animations: "disabled",
          });
          expect(true).toBe(true);
        });
  });
}

test("the width classes of main follow the window", () => {
  expect(WINDOWS.map(({ width }) => widthClass(width))).toEqual([
    "S",
    "M",
    "M",
    "L",
    "XL",
    "XXL",
    "XXL",
  ]);
});
