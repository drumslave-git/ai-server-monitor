// Two rules of accessibility that every part of the kit keeps (axe: label-content-name-mismatch, scrollable-region-focusable):
//  - a control that shows text has a name that starts with that text (WCAG 2.5.3, label in name);
//  - a box that scrolls can be reached by the keyboard (tabindex 0).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Code, Command, Prose, Scroll, SortableList, Table, Td, Tr } from "../../../src/kit";
import { RunButton } from "../../../src/pages/jobs/shared";
import type { Job } from "../../../src/jobs";

/** Every button and link of the page that shows text has a name that starts with that text, case aside. */
function expectNamesStartWithText(root: HTMLElement) {
  const named = [...root.querySelectorAll<HTMLElement>("button[aria-label], a[aria-label]")].filter((el) => el.textContent?.trim());
  expect(named.length).toBeGreaterThan(0);
  for (const el of named) {
    const text = el.textContent!.trim().replace(/\s+/g, " ").toLowerCase();
    expect(el.getAttribute("aria-label")!.toLowerCase().startsWith(text), `"${el.getAttribute("aria-label")}" starts with "${text}"`).toBe(true);
  }
}

const job = (over: Partial<Job>) => ({ slug: "disk", name: "Disk usage", kind: "check", summaries: [], members: [], ...over }) as unknown as Job;

describe("label in name", () => {
  it("a job's run button names itself from the word it shows, for a plain check, a check in a summary and a summary", () => {
    const names = { daily: "Example daily" };
    const { container } = render(
      <>
        <RunButton main job={job({})} names={names} disabled={false} onRun={() => {}} />
        <RunButton main job={job({ summaries: ["daily"] })} names={names} disabled={false} onRun={() => {}} />
        <RunButton main job={job({ kind: "summary", members: ["a", "b"] as never })} names={names} disabled={false} onRun={() => {}} />
      </>,
    );
    expectNamesStartWithText(container);
    expect(screen.getByRole("button", { name: "run now: Disk usage" })).toHaveTextContent("run now");
    expect(screen.getByRole("button", { name: "run alone: Disk usage, without Example daily" })).toHaveTextContent("run alone");
    expect(screen.getByRole("button", { name: "run now: Disk usage, sums up its 2 checks" })).toHaveTextContent("run now");
  });

  it("the move handle of a sortable row names itself from the number it shows", () => {
    const { container } = render(
      <SortableList label="Order" items={[{ id: "a", name: "job a", title: "job a" }, { id: "b", name: "job b", title: "job b" }]} onMove={() => {}} />,
    );
    expectNamesStartWithText(container);
    expect(screen.getByRole("button", { name: "02: Move job b, 2 of 2" })).toHaveTextContent("02");
  });
});

describe("scrollable regions can be focused", () => {
  it("a code block, a command and a scrolling box take the keyboard", () => {
    render(
      <>
        <Code lines={3}>text</Code>
        <Command>ls</Command>
        <Scroll max="5rem" label="Conversation">
          text
        </Scroll>
      </>,
    );
    for (const pre of document.querySelectorAll("pre")) expect(pre).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("region", { name: "Conversation" })).toHaveAttribute("tabindex", "0");
  });

  it("a code block inside a text of Markdown takes the keyboard", () => {
    const { container } = render(<Prose html="<p>a</p><pre><code>long line</code></pre>" />);
    expect(container.querySelector("pre")).toHaveAttribute("tabindex", "0");
  });

  it("a table that scrolls sideways takes the keyboard", () => {
    const { container } = render(
      <Table head={["name"]}>
        <tbody>
          <Tr>
            <Td>a</Td>
          </Tr>
        </tbody>
      </Table>,
    );
    expect(container.querySelector(".fd-table-wrap")).toHaveAttribute("tabindex", "0");
  });
});
