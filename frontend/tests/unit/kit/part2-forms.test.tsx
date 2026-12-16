import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  Checkbox,
  CheckboxBlank,
  Chip,
  Field,
  FieldError,
  FieldValue,
  FormGrid,
  FormGroup,
  FormGroups,
  FormWide,
  Input,
  Joined,
  ListPicker,
  List,
  ListItem,
  Meta,
  Parts,
  Segmented,
  Select,
  Switch,
  Tabs,
  Textarea,
  Toolbar,
} from "../../../src/kit";

describe("Switch", () => {
  it("is a switch named by label, with its state in aria-checked", () => {
    render(<Switch checked={false} onChange={() => {}} label="enabled" />);
    const sw = screen.getByRole("switch", { name: "enabled" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveAttribute("type", "button");
  });

  it("calls onChange with the opposite of the current value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Switch checked={false} onChange={onChange} label="enabled" />);
    await user.click(screen.getByRole("switch", { name: "enabled" }));
    expect(onChange).toHaveBeenLastCalledWith(true);
    rerender(<Switch checked={true} onChange={onChange} label="enabled" />);
    expect(screen.getByRole("switch", { name: "enabled" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("switch", { name: "enabled" }));
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it("is operated by the keyboard (Space and Enter)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="enabled" />);
    await user.tab();
    expect(screen.getByRole("switch")).toHaveFocus();
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("disabled does not call onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="enabled" disabled />);
    expect(screen.getByRole("switch", { name: "enabled" })).toBeDisabled();
    await user.click(screen.getByRole("switch", { name: "enabled" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows text beside the switch and keeps the label as its name", () => {
    render(<Switch checked label="enabled" text="Run on schedule" onChange={() => {}} title="Turn the schedule on or off" />);
    expect(screen.getByText("Run on schedule")).toBeInTheDocument();
    const sw = screen.getByRole("switch", { name: "enabled" });
    expect(sw).toHaveAttribute("title", "Turn the schedule on or off");
  });

  it("a controlled switch follows the state of its parent", async () => {
    const user = userEvent.setup();
    function Parent() {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onChange={setOn} label="enabled" />;
    }
    render(<Parent />);
    const sw = screen.getByRole("switch", { name: "enabled" });
    await user.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "true");
    await user.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "false");
  });
});

describe("Checkbox", () => {
  it("is a checkbox named by its label and calls onChange with the new value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Checkbox checked={false} onChange={onChange} label="select all" />);
    const box = screen.getByRole("checkbox", { name: "select all" });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("a click on the label ticks it too", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Checkbox checked={true} onChange={onChange} label="remember" />);
    await user.click(screen.getByText("remember"));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("some marks it as partly selected, but not when it is checked", () => {
    const { rerender } = render(<Checkbox checked={false} some onChange={() => {}} label="rows" />);
    expect(screen.getByRole("checkbox", { name: "rows" })).toBePartiallyChecked();
    rerender(<Checkbox checked={true} some onChange={() => {}} label="rows" />);
    expect(screen.getByRole("checkbox", { name: "rows" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "rows" })).not.toBePartiallyChecked();
    rerender(<Checkbox checked={false} onChange={() => {}} label="rows" />);
    expect(screen.getByRole("checkbox", { name: "rows" })).not.toBePartiallyChecked();
  });

  it("hideLabel keeps the label for assistive tech only", () => {
    render(<Checkbox checked={false} onChange={() => {}} label="select row 3" hideLabel />);
    expect(screen.getByRole("checkbox", { name: "select row 3" })).toBeInTheDocument();
    expect(screen.getByText("select row 3")).toHaveClass("fd-sr");
  });

  it("subject is read out after the label but not shown: boxes with the same label still have names of their own", () => {
    render(
      <>
        <Checkbox checked={false} onChange={() => {}} label="test-large" subject="run #1" />
        <Checkbox checked={false} onChange={() => {}} label="test-large" subject="run #2" />
      </>,
    );
    expect(screen.getByRole("checkbox", { name: "test-large run #2" })).toBeInTheDocument();
    expect(screen.getAllByText("test-large")).toHaveLength(2);
    expect(screen.getByText("run #1")).toHaveClass("fd-sr");
  });

  it("a checkbox that is a part of a line gives the line its label's baseline, so the words after it stand on its line", async () => {
    render(
      <Parts>
        <Checkbox checked={false} onChange={() => {}} label="test-large" />
        <Meta>1 older result</Meta>
      </Parts>,
    );
    expect(screen.getByRole("checkbox", { name: "test-large" }).closest(".fd-parts")).toContainElement(screen.getByText("1 older result"));
    // (happy-dom lays nothing out: the rules are pinned here, the baselines are measured in a browser by
    // benchmarks-layout.fixed.spec.ts; with the parts standing top to top the words stood 11px higher)
    const { readFileSync } = await import("node:fs");
    const kit = readFileSync(`${process.cwd()}/src/kit/kit.css`, "utf8");
    expect(kit).toContain(".fd-parts:has(> .fd-whole > .fd-check) > .fd-whole { vertical-align: baseline; }");
    expect(kit).toContain(".fd-parts > .fd-whole > .fd-check { align-items: baseline; min-height: 0; padding-block: calc((var(--control) - 1lh) / 2); }");
    expect(kit).toContain(".fd-parts > .fd-whole > .fd-check input { align-self: center; }");
    expect(readFileSync(`${process.cwd()}/src/kit/README.md`, "utf8")).toContain("`Checkbox` they stand on the baseline, the checkbox's label's");
  });

  it("disabled does not call onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Checkbox checked={false} onChange={onChange} label="locked" disabled />);
    await user.click(screen.getByRole("checkbox", { name: "locked" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("CheckboxBlank is hidden from assistive tech", () => {
    const { container } = render(<CheckboxBlank />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("Field", () => {
  it("names the input inside it by its label", () => {
    render(
      <Field label="name">
        <Input defaultValue="test-main" />
      </Field>,
    );
    expect(screen.getByLabelText("name")).toHaveValue("test-main");
  });

  it("shows help and an error line", () => {
    render(
      <Field label="port" help="Between 1 and 65535" error="Not a number">
        <Input defaultValue="x" invalid />
      </Field>,
    );
    expect(screen.getByText("Between 1 and 65535")).toHaveClass("fd-field-help");
    expect(screen.getByText("Not a number")).toHaveClass("fd-field-error");
  });

  it("marks a field that takes the whole row (span all) for the field grid, which gives it a row of its own", () => {
    const { container } = render(
      <FormGrid>
        <Field label="name">
          <Input defaultValue="x" />
        </Field>
        <Field label="notes" span="all">
          <Input defaultValue="y" />
        </Field>
      </FormGrid>,
    );
    const [name, notes] = [...container.querySelectorAll(".fd-field")];
    expect(name).not.toHaveClass("fd-field-all");
    expect(notes).toHaveClass("fd-field-all");
  });

  it("marks a required field with a star in the error colour, which its name is read without", () => {
    render(
      <Field label="name" required>
        <Input />
      </Field>,
    );
    expect(screen.getByRole("textbox", { name: "name" })).toBeInTheDocument();
    const mark = screen.getByTitle("required");
    expect(mark).toHaveClass("fd-field-required");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveTextContent("*");
  });

  it("has no mark when it is not required", () => {
    render(
      <Field label="note">
        <Input />
      </Field>,
    );
    expect(screen.queryByTitle("required")).not.toBeInTheDocument();
  });

  it("FieldError is the error line a field shows, also for a row that is not a Field", () => {
    render(<FieldError>Name already used</FieldError>);
    expect(screen.getByText("Name already used")).toHaveClass("fd-field-error");
  });

  it("shows no help or error element when none is given", () => {
    const { container } = render(
      <Field label="port">
        <Input />
      </Field>,
    );
    expect(container.querySelector(".fd-field-help")).toBeNull();
    expect(container.querySelector(".fd-field-error")).toBeNull();
  });

  it("group makes it a labelled group instead of a label", () => {
    render(
      <Field label="mode" group>
        <Segmented label="mode" value="a" onChange={() => {}} options={[{ value: "a", label: "a" }]} />
      </Field>,
    );
    expect(screen.getAllByRole("group", { name: "mode" })).toHaveLength(1);
  });

  it("htmlFor points the label at a control that is not the first input", () => {
    const { container } = render(
      <Field label="second" htmlFor="the-second">
        <span>
          <Input aria-label="unrelated" />
          <Input id="the-second" />
        </span>
      </Field>,
    );
    expect(container.querySelector("label")).toHaveAttribute("for", "the-second");
  });

  it("takes placement (width, span) as style", () => {
    const { container } = render(
      <Field label="wide" span="all" width="200px">
        <Input />
      </Field>,
    );
    const field = container.querySelector(".fd-field") as HTMLElement;
    expect(field.style.gridColumn).toBe("1 / -1");
    expect(field.style.width).toBe("200px");
  });
});

describe("Input, Textarea and Select", () => {
  it("a controlled Input calls onChange with what was typed", async () => {
    const user = userEvent.setup();
    function Parent() {
      const [value, setValue] = useState("");
      return (
        <>
          <Field label="name">
            <Input value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <output>{value}</output>
        </>
      );
    }
    render(<Parent />);
    await user.type(screen.getByLabelText("name"), "host-a");
    expect(screen.getByLabelText("name")).toHaveValue("host-a");
    expect(screen.getByRole("status")).toHaveTextContent("host-a");
  });

  it("invalid sets aria-invalid; valid has none", () => {
    render(
      <>
        <Input aria-label="bad" invalid />
        <Input aria-label="good" />
        <Textarea aria-label="bad text" invalid />
        <Select aria-label="bad select" invalid>
          <option>a</option>
        </Select>
        <Select aria-label="good select">
          <option>a</option>
        </Select>
      </>,
    );
    expect(screen.getByLabelText("bad")).toBeInvalid();
    expect(screen.getByLabelText("good")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("bad text")).toBeInvalid();
    expect(screen.getByLabelText("bad select")).toBeInvalid();
    expect(screen.getByLabelText("good select")).not.toHaveAttribute("aria-invalid");
  });

  it("Input passes type, placeholder, disabled and required through", () => {
    render(<Input aria-label="secret" type="password" placeholder="enter secret" disabled required />);
    const input = screen.getByLabelText("secret");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("placeholder", "enter secret");
    expect(input).toBeDisabled();
    expect(input).toBeRequired();
  });

  it("Input keeps room for its placeholder and takes flex and width", () => {
    render(<Input aria-label="named" placeholder="12345" flex="1" width="10rem" />);
    const input = screen.getByLabelText("named");
    expect(input.style.getPropertyValue("--fd-placeholder")).toBe("5ch");
    expect(input.style.flex).toContain("1");
    expect(input.style.width).toBe("10rem");
  });

  it("an Input without placeholder sets no placeholder room", () => {
    render(<Input aria-label="plain" />);
    expect(screen.getByLabelText("plain").style.getPropertyValue("--fd-placeholder")).toBe("");
  });

  it("a controlled Textarea calls onChange with its text, line breaks kept", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Textarea aria-label="notes" defaultValue="" onChange={(e) => onChange(e.target.value)} />);
    await user.type(screen.getByLabelText("notes"), "one{Enter}two");
    expect(onChange).toHaveBeenLastCalledWith("one\ntwo");
  });

  it("a Textarea with fill grows into its column of Cols as CodeEditor fill does, with no cap of lines (kit.css, README.md)", async () => {
    render(
      <>
        <Textarea aria-label="prompt" fill />
        <Textarea aria-label="note" />
      </>,
    );
    expect(screen.getByLabelText("prompt")).toHaveClass("fd-textarea", "fd-textarea-fill");
    expect(screen.getByLabelText("note").className).toBe("fd-textarea");
    const { readFileSync } = await import("node:fs");
    const kit = readFileSync(`${process.cwd()}/src/kit/kit.css`, "utf8");
    // the boxes from the column down to it grow with it, and only side by side (--fd-fill is 0 in a stacked column)
    expect(kit).toContain(".fd-cols > .fd-col :is(.fd-col, .fd-panel, .fd-panel-pad, .fd-field):has(.fd-editor-fill, .fd-textarea-fill),");
    expect(kit).toContain(".fd-textarea.fd-textarea-fill { flex: var(--fd-fill, 0) 0 auto; max-height: none; }");
    expect(readFileSync(`${process.cwd()}/src/kit/README.md`, "utf8")).toContain(
      "`fill`: a text being written that is the page's work, a summary's prompt, takes the height its column leaves in Cols side by side",
    );
  });

  it("a Select shows its options and calls onChange with the chosen value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Select aria-label="model" defaultValue="a" onChange={(e) => onChange(e.target.value)}>
        <option value="a">Model A</option>
        <option value="b">Model B</option>
      </Select>,
    );
    expect(screen.getByRole("combobox", { name: "model" })).toHaveValue("a");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Model A", "Model B"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "model" }), "b");
    expect(onChange).toHaveBeenCalledWith("b");
    expect(screen.getByRole("combobox", { name: "model" })).toHaveValue("b");
  });
});

describe("Joined, FieldValue, Chip", () => {
  it("Joined keeps an input and its button together", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Joined>
        <Input aria-label="secret" />
        <Button onClick={onClick}>clear</Button>
      </Joined>,
    );
    const group = screen.getByLabelText("secret").parentElement as HTMLElement;
    expect(group).toHaveClass("fd-joined");
    await user.click(within(group).getByRole("button", { name: "clear" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("FieldValue shows a value that has no control", () => {
    render(<FieldValue>v1.2.3</FieldValue>);
    const value = screen.getByText("v1.2.3").closest(".fd-field-value");
    expect(value).toHaveClass("fd-field-value");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("Chip shows its text and its remove button is named by label", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(
      <Chip label="remove host-a" onRemove={onRemove}>
        host-a
      </Chip>,
    );
    expect(screen.getByText("host-a")).toBeInTheDocument();
    // its remove is the Carbon close icon, not a word
    const remove = screen.getByRole("button", { name: "remove host-a" });
    expect(remove).toHaveTextContent("");
    expect(remove.querySelector("svg")).not.toBeNull();
    await user.click(remove);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("each of several Chips removes only itself", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(
      <>
        <Chip label="remove a" onRemove={() => onRemove("a")}>
          a
        </Chip>
        <Chip label="remove b" onRemove={() => onRemove("b")}>
          b
        </Chip>
      </>,
    );
    await user.click(screen.getByRole("button", { name: "remove b" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith("b");
  });
});

describe("Segmented", () => {
  // Segmented moves the focus in a requestAnimationFrame callback. Run those callbacks after the event
  // (as a browser does) and keep what they throw, so a failure in them is a test result, not an uncaught error.
  let frameErrors: unknown[] = [];
  beforeEach(() => {
    frameErrors = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => {
        try {
          callback(0);
        } catch (error) {
          frameErrors.push(error);
        }
      }, 0),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const options = [
    { value: "one", label: "One" },
    { value: "two", label: "Two" },
    { value: "three", label: "Three" },
  ] as const;

  it("is a radiogroup named by label; the chosen option is checked", () => {
    render(<Segmented label="size" options={[...options]} value="two" onChange={() => {}} />);
    expect(screen.getByRole("radiogroup", { name: "size" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Two" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "One" })).not.toBeChecked();
  });

  it("only the chosen option is in the tab order", () => {
    render(<Segmented label="size" options={[...options]} value="two" onChange={() => {}} />);
    expect(screen.getByRole("radio", { name: "Two" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "One" })).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("radio", { name: "Three" })).toHaveAttribute("tabindex", "-1");
  });

  it("a click calls onChange with the option's value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Segmented label="size" options={[...options]} value="one" onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Three" }));
    expect(onChange).toHaveBeenCalledWith("three");
  });

  it("the arrow keys move the choice, wrapping at the ends", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Segmented label="size" options={[...options]} value="two" onChange={onChange} />);
    screen.getByRole("radio", { name: "Two" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith("three");
    await user.keyboard("{ArrowDown}");
    expect(onChange).toHaveBeenLastCalledWith("three");
    await user.keyboard("{ArrowLeft}");
    expect(onChange).toHaveBeenLastCalledWith("one");
    await user.keyboard("{ArrowUp}");
    expect(onChange).toHaveBeenLastCalledWith("one");
    // wraps
    rerender(<Segmented label="size" options={[...options]} value="three" onChange={onChange} />);
    screen.getByRole("radio", { name: "Three" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(onChange).toHaveBeenLastCalledWith("one");
    rerender(<Segmented label="size" options={[...options]} value="one" onChange={onChange} />);
    screen.getByRole("radio", { name: "One" }).focus();
    await user.keyboard("{ArrowLeft}");
    expect(onChange).toHaveBeenLastCalledWith("three");
  });

  it("other keys do nothing", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Segmented label="size" options={[...options]} value="one" onChange={onChange} />);
    screen.getByRole("radio", { name: "One" }).focus();
    await user.keyboard("a");
    expect(onChange).not.toHaveBeenCalled();
  });

  // (the handler must not read e.currentTarget inside requestAnimationFrame: it is null once the event is dispatched)
  it("the chosen option keeps the focus after an arrow key", async () => {
    const user = userEvent.setup();
    function Parent() {
      const [v, setV] = useState<"one" | "two" | "three">("one");
      return <Segmented label="size" options={[...options]} value={v} onChange={setV} />;
    }
    render(<Parent />);
    screen.getByRole("radio", { name: "One" }).focus();
    await user.keyboard("{ArrowRight}");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frameErrors).toEqual([]);
    expect(screen.getByRole("radio", { name: "Two" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Two" })).toHaveFocus();
  });

  it("disabled ignores clicks and keys", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Segmented label="size" options={[...options]} value="one" onChange={onChange} disabled />);
    await user.click(screen.getByRole("radio", { name: "Two" }));
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Tabs", () => {
  it("is a tablist named by label with the current tab selected", () => {
    render(<Tabs label="views" value="b" tabs={[{ key: "a", label: "Alpha" }, { key: "b", label: "Beta" }]} onChange={() => {}} />);
    expect(screen.getByRole("tablist", { name: "views" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Beta" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "false");
  });

  it("a click calls onChange with the tab's key", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Tabs label="views" value="a" tabs={[{ key: "a", label: "Alpha" }, { key: "b", label: "Beta" }]} onChange={onChange} />);
    await user.click(screen.getByRole("tab", { name: "Beta" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("a tab with an href is a link to it and does not call onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Tabs
        label="views"
        value="a"
        tabs={[
          { key: "a", label: "Alpha", href: "#/logs/alpha" },
          { key: "b", label: "Beta", href: "#/logs/beta" },
        ]}
        onChange={onChange}
      />,
    );
    const beta = screen.getByRole("tab", { name: "Beta" });
    expect(beta.tagName).toBe("A");
    expect(beta).toHaveAttribute("href", "#/logs/beta");
    await user.click(beta);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("works without onChange", async () => {
    const user = userEvent.setup();
    render(<Tabs label="views" value="a" tabs={[{ key: "a", label: "Alpha" }, { key: "b", label: "Beta" }]} />);
    await user.click(screen.getByRole("tab", { name: "Beta" }));
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("form layout helpers", () => {
  it("FormGrid holds its fields", () => {
    const { container } = render(
      <FormGrid>
        <Field label="a">
          <Input />
        </Field>
        <Field label="b">
          <Input />
        </Field>
      </FormGrid>,
    );
    expect(container.querySelector(".fd-form")).toContainElement(screen.getByLabelText("a"));
    expect(container.querySelector(".fd-form")).toContainElement(screen.getByLabelText("b"));
  });

  it("FormGroup is a section named by its title, with a heading, its fields and its notes", () => {
    render(
      <FormGroups>
        <FormGroup title="Connection" notes={["Needs a restart.", "Not for production."]}>
          <Field label="host">
            <Input />
          </Field>
          <FormWide>
            <Field label="extra json">
              <Textarea />
            </Field>
          </FormWide>
        </FormGroup>
        <FormGroup title="Limits">
          <Field label="timeout">
            <Input />
          </Field>
        </FormGroup>
      </FormGroups>,
    );
    const group = screen.getByRole("region", { name: "Connection" });
    expect(within(group).getByRole("heading", { name: "Connection", level: 3 })).toBeInTheDocument();
    expect(within(group).getByLabelText("host")).toBeInTheDocument();
    expect(within(group).getByLabelText("extra json").closest(".fd-form-wide")).not.toBeNull();
    expect(within(group).getByText("Needs a restart.")).toBeInTheDocument();
    expect(within(group).getByText("Not for production.")).toBeInTheDocument();
    // the notes say what the group is and how to fill it: under the title, before the fields, never at the foot
    const order = [...group.children].map((el) => el.tagName === "H3" ? "title" : el.classList.contains("fd-form-cols") ? "fields" : el.textContent);
    expect(order).toEqual(["title", "Needs a restart.", "Not for production.", "fields"]);
    // a group does not take another group's fields or notes
    expect(within(screen.getByRole("region", { name: "Limits" })).queryByLabelText("host")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Limits" })).queryByText("Needs a restart.")).toBeNull();
  });

  it("FormGroup puts its log after the result, outside the part that is read out", () => {
    render(
      <FormGroup title="Connection" actions={<Button>test connection</Button>} result="ok" log={<pre>+0.0 s  sent</pre>}>
        <Field label="host">
          <Input />
        </Field>
      </FormGroup>,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("ok");
    expect(status).not.toHaveTextContent("sent");
    const log = screen.getByText("+0.0 s sent", { normalizer: (s) => s.replace(/\s+/g, " ") });
    expect(log.closest(".fd-form-actions")).not.toBeNull();
    expect(status.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Toolbar is one row of its parts, in the order the page gives them, with no side part", () => {
    const { container } = render(
      <Toolbar>
        <Input aria-label="search" />
        <Input aria-label="filter" />
      </Toolbar>,
    );
    const bar = container.firstElementChild as HTMLElement;
    expect(bar).toHaveClass("fd-toolbar");
    expect(bar.className).toBe("fd-toolbar");
    expect([...bar.children].map((c) => c.getAttribute("aria-label"))).toEqual(["search", "filter"]);
  });
});

describe("ListPicker", () => {
  const options = [
    { value: "general", label: "General" },
    { value: "model", label: "Model" },
  ];

  it("has a select naming the current item and the list as children", () => {
    render(
      <ListPicker label="section" value="model" options={options} onChange={() => {}}>
        <List label="sections">
          <ListItem title="General" href="#/settings/general" />
          <ListItem title="Model" href="#/settings/model" selected />
        </List>
      </ListPicker>,
    );
    expect(screen.getByRole("combobox", { name: "section" })).toHaveValue("model");
    expect(screen.getByRole("navigation", { name: "sections" })).toBeInTheDocument();
  });

  it("choosing in the select calls onChange with the value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ListPicker label="section" value="model" options={options} onChange={onChange}>
        <List>
          <ListItem title="General" href="#/settings/general" />
        </List>
      </ListPicker>,
    );
    await user.selectOptions(screen.getByRole("combobox", { name: "section" }), "general");
    expect(onChange).toHaveBeenCalledWith("general");
  });

  it("while the select names the item, the title of the section head beside it is left to a screen reader (GENERAL under \"section: general\"), its note stays", async () => {
    const { readFileSync } = await import("node:fs");
    const kit = readFileSync(`${process.cwd()}/src/kit/kit.css`, "utf8");
    const block = kit.slice(kit.indexOf(".fd-picker-select { display: none;"));
    const narrow = block.slice(block.indexOf("@container fd-main (width < 1024px) {"), block.indexOf("\n}\n"));
    expect(narrow).toContain(".fd-panes:has(> .fd-pane-side .fd-picker-select) > .fd-cols-led > .fd-section-head h2 { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);");
    expect(narrow).not.toContain(".fd-head-note { position: absolute");
    expect(readFileSync(`${process.cwd()}/src/kit/README.md`, "utf8")).toContain("the title of the `SectionHead` beside it (`Cols title`) is then left to a screen reader");
  });
});
