// src/components/ServerModels.tsx: the model table of one LLM server. The models in use first, then the ones the server
// listed that are not used; typing a context size or ticking a box of a listed model adds it, remove takes one out, and a
// model the list does not have can be added by its name. A harness holds the server the way the Settings form does.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Json, JsonObject } from "../../../src/api";
import { listedModels, ServerModels } from "../../../src/components/ServerModels";
import { installDialogBehaviour } from "../kit/part1-support";
import { removeEntry } from "./support";

let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
});
afterEach(() => dialogs.remove());

type Rig = { value: JsonObject };

function Harness({ initial, listed, loading = false, onRefresh = () => {}, rig }: { initial: JsonObject; listed: string[] | null; loading?: boolean; onRefresh?: () => void; rig: Rig }) {
  const [value, setValue] = useState<JsonObject>(initial);
  return (
    <ServerModels
      value={value}
      listed={listed}
      loading={loading}
      onRefresh={onRefresh}
      onChange={(v: Json) => {
        rig.value = v as JsonObject;
        setValue(v as JsonObject);
      }}
    />
  );
}

const GPU: JsonObject = {
  name: "gpu",
  base_url: "http://gpu.test/v1",
  models: [
    { name: "big", context_size: 32768, reads_images: true, structured_output: "json_schema" },
    { name: "nosize", context_size: null, reads_images: false, structured_output: "tool_call" },
  ],
};

function setup(listed: string[] | null, initial: JsonObject = GPU, extra: { loading?: boolean; onRefresh?: () => void } = {}) {
  const rig: Rig = { value: initial };
  render(<Harness initial={initial} listed={listed} rig={rig} {...extra} />);
  return { rig, user: userEvent.setup() };
}

const rows = () => screen.getAllByRole("row").slice(1);
const modelsOf = (rig: Rig) => rig.value.models as JsonObject[];

describe("listedModels", () => {
  it("reads the model names of a connection test's details, and null before one ran", () => {
    expect(listedModels(null)).toBeNull();
    expect(listedModels({ ok: true, message: "ok", details: {} })).toBeNull();
    expect(listedModels({ ok: true, message: "ok", details: { models: ["a", 3, "b"] } })).toEqual(["a", "b"]);
  });
});

describe("ServerModels", () => {
  it("lists the models in use first, then the listed ones not used yet, each with its controls", () => {
    setup(["big", "other"]);
    expect(rows().map((r) => r.querySelector("td")!.textContent)).toEqual(["big", "nosizenot listedno context size", "other"]);
    expect(screen.getByLabelText("Context size of big")).toHaveValue(32768);
    expect(screen.getByRole("checkbox", { name: "big reads images" })).toBeChecked();
    expect(screen.getByLabelText("Structured output of nosize")).toHaveValue("tool_call");
    // a model in use that the server does not list says so; one listed but not used has no remove
    expect(within(rows()[1]).getByText("not listed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "remove big" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "remove other" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Context size of other")).toHaveAttribute("placeholder", "type to use");
    expect(screen.getByText("2 models in use")).toBeInTheDocument();
    expect(screen.getByText("2 listed by gpu.")).toBeInTheDocument();
  });

  it("says the list is not loaded before a test ran, and its button lists the models", async () => {
    const onRefresh = vi.fn();
    const { user } = setup(null, GPU, { onRefresh });
    expect(screen.getByText("The server's list is not loaded.")).toBeInTheDocument();
    expect(screen.queryByText("not listed")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "list models" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("is busy while the list is loading, and offers a refresh once it is loaded", () => {
    setup(["big"], GPU, { loading: true });
    expect(screen.getByRole("button", { name: "listing…" })).toBeDisabled();
  });

  it("offers a refresh of a loaded list", () => {
    setup(["big"]);
    expect(screen.getByRole("button", { name: "refresh list" })).toBeEnabled();
  });

  it("adds a listed model once its context size is typed", async () => {
    const { rig, user } = setup(["big", "other"]);
    await user.type(screen.getByLabelText("Context size of other"), "8192");
    expect(modelsOf(rig).at(-1)).toEqual({ name: "other", context_size: 8192, reads_images: false, structured_output: "json_schema" });
    expect(screen.getByRole("button", { name: "remove other" })).toBeInTheDocument();
  });

  it("changes what a model in use can do, and empties its context size", async () => {
    const { rig, user } = setup(["big"]);
    await user.click(screen.getByRole("checkbox", { name: "big reads images" }));
    expect(modelsOf(rig)[0].reads_images).toBe(false);
    await user.selectOptions(screen.getByLabelText("Structured output of big"), "tool_call");
    expect(modelsOf(rig)[0].structured_output).toBe("tool_call");
    await user.clear(screen.getByLabelText("Context size of big"));
    expect(modelsOf(rig)[0].context_size).toBeNull();
  });

  it("removes a model from the ones in use; a listed one stays offered", async () => {
    const { rig, user } = setup(["big"]);
    await removeEntry(user, screen.getByRole("button", { name: "remove big" }));
    expect(modelsOf(rig).map((m) => m.name)).toEqual(["nosize"]);
    expect(screen.queryByRole("button", { name: "remove big" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Context size of big")).toHaveValue(null);
  });

  it("asks before it removes a model, naming it; cancel keeps it", async () => {
    const { rig, user } = setup(["big"]);
    await user.click(screen.getByRole("button", { name: "remove big" }));
    const ask = await screen.findByRole("dialog");
    expect(ask).toHaveTextContent("Remove big?");
    expect(modelsOf(rig).map((m) => m.name)).toEqual(["big", "nosize"]);
    await user.click(within(ask).getByRole("button", { name: "cancel" }));
    expect(modelsOf(rig).map((m) => m.name)).toEqual(["big", "nosize"]);
    expect(screen.getByRole("button", { name: "remove big" })).toBeInTheDocument();
  });

  it("adds a model by its name, with the button or Enter, but not one already in use", async () => {
    const { rig, user } = setup(null, { name: "cloud", models: [] });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByText("0 models in use")).toBeInTheDocument();
    const name = screen.getByLabelText("Model name to add");
    // the kit's icon button is marked aria-disabled (it keeps its hint) and does nothing when pressed
    expect(screen.getByRole("button", { name: "add model" })).toHaveAttribute("aria-disabled", "true");
    await user.type(name, "claude-x");
    await user.click(screen.getByRole("button", { name: "add model" }));
    expect(modelsOf(rig).map((m) => m.name)).toEqual(["claude-x"]);
    expect(name).toHaveValue("");
    await user.type(name, "claude-y{Enter}");
    expect(modelsOf(rig).map((m) => m.name)).toEqual(["claude-x", "claude-y"]);
    await user.type(name, "claude-x");
    expect(screen.getByRole("button", { name: "add model" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "add model" }));
    expect(modelsOf(rig)).toHaveLength(2);
    await user.type(name, "{Enter}");
    expect(modelsOf(rig)).toHaveLength(2);
    expect(screen.getByText("2 models in use")).toBeInTheDocument();
  });
});
