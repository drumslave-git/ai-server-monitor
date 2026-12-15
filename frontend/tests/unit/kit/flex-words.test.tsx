// src/kit/index.tsx: a kit box that is a flex box (Tag, FieldValue, GroupHead's name) holds the caller's words in one
// inline box of their own. A flex box drops a space that stands alone between two of its children, so a score and its
// range ("80" and "(79.9–80)") read "80(79.9–80)" in a tag.
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FieldValue, GroupHead, Tag } from "../../../src/kit";

const words = (
  <>
    <span>80</span> <span>(79.9–80)</span>
  </>
);

/** The flex box's own children: one box, holding the words with their space. */
const expectOneBox = (box: Element) => {
  expect(box.children).toHaveLength(1);
  expect([...box.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE)).toHaveLength(0);
  expect(box.children[0].textContent).toBe("80 (79.9–80)");
};

describe("words in a kit flex box", () => {
  it("a tag, plain and as a link", () => {
    const { container } = render(
      <>
        <Tag tone="ok">{words}</Tag>
        <Tag href="#/x">{words}</Tag>
      </>,
    );
    const tags = container.querySelectorAll(".fd-tag");
    expect(tags).toHaveLength(2);
    tags.forEach(expectOneBox);
  });

  it("a field value", () => {
    const { container } = render(<FieldValue>{words}</FieldValue>);
    expectOneBox(container.querySelector(".fd-field-value")!);
  });

  it("a group's name, with and without a linked toggle", () => {
    const { container } = render(
      <>
        <GroupHead>{words}</GroupHead>
        <GroupHead linked open onToggle={() => {}}>
          {words}
        </GroupHead>
      </>,
    );
    const names = container.querySelectorAll(".fd-group-name");
    expect(names).toHaveLength(2);
    names.forEach(expectOneBox);
  });
});
