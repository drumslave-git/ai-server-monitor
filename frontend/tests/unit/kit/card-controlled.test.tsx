// Card controlled by its owner (open + onOpenChange), the flush body for a Table that runs edge to edge, and the line
// of its head that holds the status and the meta (a narrow card puts it under the title: kit.css).
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Card, Cards, IconButton, Status } from "../../../src/kit";

describe("Card, controlled", () => {
  it("shows what the owner says and reports the click without changing itself", async () => {
    const onOpenChange = vi.fn();
    render(
      <Cards>
        <Card title="storage" open={false} onOpenChange={onOpenChange}>
          <p>tools</p>
        </Card>
      </Cards>,
    );
    const toggle = screen.getByRole("button", { name: "storage" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.setup().click(toggle);
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("follows the owner when it opens and closes the card", () => {
    const view = (open: boolean) => (
      <Cards>
        <Card title="storage" open={open}>
          <p>tools</p>
        </Card>
      </Cards>
    );
    const { rerender } = render(view(false));
    const toggle = screen.getByRole("button", { name: "storage" });
    rerender(view(true));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("tools")).toBeVisible();
    rerender(view(false));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("reports a click also when it is not controlled, and keeps its own state", async () => {
    const onOpenChange = vi.fn();
    render(
      <Cards>
        <Card title="storage" onOpenChange={onOpenChange}>
          <p>tools</p>
        </Card>
      </Cards>,
    );
    const toggle = screen.getByRole("button", { name: "storage" });
    const user = userEvent.setup();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it("does not toggle from a button in its aside", async () => {
    const onOpenChange = vi.fn();
    render(
      <Cards>
        <Card title="storage" open={false} onOpenChange={onOpenChange} aside={<button type="button">select all</button>}>
          <p>tools</p>
        </Card>
      </Cards>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "select all" }));
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("flush: the body has no padding of its own", () => {
    render(
      <Cards>
        <Card title="a" flush>
          <p>x</p>
        </Card>
        <Card title="b">
          <p>y</p>
        </Card>
      </Cards>,
    );
    expect(screen.getByText("x").parentElement).toHaveClass("fd-card-body", "fd-card-body-flush");
    expect(screen.getByText("y").parentElement).not.toHaveClass("fd-card-body-flush");
  });
});

describe("Card head", () => {
  it("the title and its status line share one part of the head, the buttons another at its end", () => {
    render(
      <Cards>
        <Card title="server-a" status={<Status tone="ok">on</Status>} meta="http://a.test" aside={<IconButton small icon="remove" label="remove" />}>
          <p>x</p>
        </Card>
      </Cards>,
    );
    const head = screen.getByRole("button", { name: "server-a" }).closest(".fd-card-head")!;
    const parts = [...head.children].map((el) => el.className);
    expect(parts).toEqual(["fd-card-line", "fd-card-aside"]);
    // the status and the meta follow the title in its line, so they wrap under it and never push the buttons down
    const line = head.querySelector(".fd-card-line")!;
    expect([...line.children].map((el) => el.className)).toEqual(["fd-card-title", "fd-card-sub"]);
    const sub = head.querySelector(".fd-card-sub")!;
    expect(sub).toHaveTextContent("onhttp://a.test");
    expect(sub.querySelector(".fd-card-meta")).toHaveTextContent("http://a.test");
  });

  it("has no such part when there is neither a status nor a meta", () => {
    render(
      <Cards>
        <Card title="plain" status={false} meta={false}>
          <p>x</p>
        </Card>
      </Cards>,
    );
    const head = screen.getByRole("button", { name: "plain" }).closest(".fd-card-head")!;
    expect(head.querySelector(".fd-card-sub")).toBeNull();
  });
});
