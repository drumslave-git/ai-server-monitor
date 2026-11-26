// The attachment parts of the kit: the chip, the image, the row, the drop overlay and the pane that shows it.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AttachmentChip, AttachmentImage, AttachmentRow, DropOverlay, Pane } from "../../../src/kit";

describe("AttachmentChip", () => {
  it("shows a file icon, the name and the detail; without href it is not a link", () => {
    render(<AttachmentChip name="notes.txt" kind="text" detail="1 KB · 3 lines" />);
    expect(screen.getByText("notes.txt")).toHaveClass("fd-truncate");
    expect(screen.getByText("1 KB · 3 lines")).toBeInTheDocument();
    expect(document.querySelector(".fd-attach-glyph svg")).not.toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the picture of an image when it has one, and the error state", () => {
    const { container } = render(<AttachmentChip name="a.png" kind="image" thumb="blob:x" error detail="refused" />);
    expect(container.querySelector("img.fd-attach-thumb")).toHaveAttribute("src", "blob:x");
    expect(container.firstElementChild).toHaveClass("fd-attach-error");
  });

  it("is a link to a new tab with href, and has a tooltip from hint", () => {
    render(<AttachmentChip name="big.log" kind="text" href="/f/1" hint="the path is /tmp/x" />);
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/f/1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(document.getElementById(link.getAttribute("aria-describedby")!)).toHaveTextContent("the path is /tmp/x");
  });

  it("a hint on a chip without href makes it focusable", () => {
    render(<AttachmentChip name="big.log" kind="text" hint="why" />);
    expect(document.querySelector(".fd-attach-main")).toHaveAttribute("tabindex", "0");
  });

  it("onRemove adds a remove button named for the file", async () => {
    const onRemove = vi.fn();
    render(<AttachmentChip name="notes.txt" kind="text" onRemove={onRemove} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "remove notes.txt" }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
});

describe("AttachmentImage and AttachmentRow", () => {
  it("is the image itself as a link with its name and detail under it, and a hint if given", () => {
    render(
      <AttachmentRow>
        <AttachmentImage name="g.png" src="/i.png" href="/i.png" detail="48 KB" hint="stored" />
        <AttachmentImage name="h.png" src="/h.png" href="/h.png" />
      </AttachmentRow>,
    );
    const link = screen.getByRole("link", { name: /g\.png/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByAltText("g.png")).toHaveAttribute("src", "/i.png");
    expect(screen.getByText("48 KB")).toBeInTheDocument();
    expect(document.getElementById(link.getAttribute("aria-describedby")!)).toHaveTextContent("stored");
    expect(document.querySelector(".fd-attach-row")).not.toBeNull();
  });
});

describe("DropOverlay and Pane's drop", () => {
  it("the overlay says what dropping does", () => {
    render(<DropOverlay label="Drop files here" />);
    expect(screen.getByRole("status")).toHaveTextContent("Drop files here");
  });

  it("a pane shows the overlay only while files are over it", () => {
    const root = { "data-drop": "yes" } as object;
    const { rerender } = render(
      <Pane label="Thread" drop={{ root, over: false, label: "Drop" }}>
        x
      </Pane>,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText("Thread")).toHaveAttribute("data-drop", "yes");
    rerender(
      <Pane label="Thread" drop={{ root, over: true, label: "Drop" }}>
        x
      </Pane>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Drop");
  });
});
