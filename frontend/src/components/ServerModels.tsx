import { useState } from "react";
import { type ConnectionTestResult, type Json, type JsonObject } from "../api";
import { RemoveEntry } from "./RemoveEntry";
import { Actions, Button, Checkbox, IconButton, Inline, Input, Pad, Panel, Select, Status, Table, Td, Text, Tr } from "../kit";

/* The models of one LLM server (Settings → LLM servers): the ones the app uses, each with the context size the owner typed
   and what it can do, and under them the ones the server's GET /models listed that are not used yet. Typing a context size
   (or ticking a box) of a listed model adds it; remove takes a model out of the app's list. The server's list comes from its
   connection test (refresh runs it); a model it does not list (a provider whose list is paged) can be added by its name. */

const STRUCTURED = ["json_schema", "tool_call"];
/* A select as wide as its longest option in this mono type, plus its padding, border and arrow (as the MCP tool picker's). */
const STRUCTURED_WIDTH = `calc(${Math.max(...STRUCTURED.map((s) => s.length))}ch + 50px)`;

/** The model names the server listed in the last connection test, or null before one ran (or when it could not list them). */
export function listedModels(result: ConnectionTestResult | null): string[] | null {
  const models = result?.details?.models;
  return Array.isArray(models) ? models.filter((m): m is string => typeof m === "string") : null;
}

export function ServerModels({ value, listed, loading, onRefresh, onChange }: {
  value: JsonObject;
  listed: string[] | null;
  loading: boolean;
  onRefresh: () => void;
  onChange: (v: Json) => void;
}) {
  const [typed, setTyped] = useState("");
  const used = ((value.models as JsonObject[] | undefined) ?? []).filter((m) => m && typeof m === "object");
  const names = used.map((m) => String(m.name ?? ""));
  const unused = (listed ?? []).filter((n) => !names.includes(n));
  const server = String(value.name ?? "") || "this server";

  const set = (name: string, patch: JsonObject) => {
    const at = names.indexOf(name);
    const models = at >= 0
      ? used.map((m, i) => (i === at ? { ...m, ...patch } : m))
      : [...used, { name, context_size: null, reads_images: false, structured_output: "json_schema", ...patch }];
    onChange({ ...value, models });
  };
  const remove = (name: string) => onChange({ ...value, models: used.filter((m) => m.name !== name) });
  const add = () => {
    const name = typed.trim();
    if (!name || names.includes(name)) return;
    set(name, {});
    setTyped("");
  };

  const row = (name: string, model: JsonObject | undefined) => {
    const size = model?.context_size;
    const sized = typeof size === "number";
    return (
      <Tr key={name} off={!model}>
        <Td>
          <Inline gap={2}>
            <Text kind="data">{name}</Text>
            {model && listed && !listed.includes(name) && <Status tone="warn">not listed</Status>}
            {model && !sized && <Status tone="warn">no context size</Status>}
          </Inline>
        </Td>
        <Td>
          <Input
            type="number"
            min={1}
            step={1}
            width="var(--measure-number)"
            aria-label={`Context size of ${name}`}
            invalid={sized && size < 1}
            placeholder={model ? "required" : "type to use"}
            value={sized ? String(size) : ""}
            onChange={(e) => set(name, { context_size: e.target.value === "" ? null : Number(e.target.value) })}
          />
        </Td>
        <Td>
          <Checkbox hideLabel label={`${name} reads images`} checked={model?.reads_images === true} onChange={(v) => set(name, { reads_images: v })} />
        </Td>
        <Td>
          <Select width={STRUCTURED_WIDTH} aria-label={`Structured output of ${name}`} value={String(model?.structured_output ?? "json_schema")} onChange={(e) => set(name, { structured_output: e.target.value })}>
            {STRUCTURED.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </Td>
        <Td>
          {model && (
            <Actions>
              <RemoveEntry small name={name} label={`remove ${name}`} onRemove={() => remove(name)} />
            </Actions>
          )}
        </Td>
      </Tr>
    );
  };

  return (
    <Panel inset>
      <Pad gap={2}>
        <Inline between gap={2}>
          <Inline gap={2}>
            <Status tone={used.length ? "ok" : "off"} hollow={!used.length}>
              {used.length} {used.length === 1 ? "model" : "models"} in use
            </Status>
            <Text>{listed ? `${listed.length} listed by ${server}.` : "The server's list is not loaded."}</Text>
          </Inline>
          <Button icon="refresh" disabled={loading} onClick={onRefresh}>
            {loading ? "listing…" : listed ? "refresh list" : "list models"}
          </Button>
        </Inline>
        <Text block>Type a model's context size, as configured on the server, to use it: a model without one cannot be picked for the main or the worker model.</Text>
      </Pad>
      {(used.length > 0 || unused.length > 0) && (
        <Table dense stack head={[{ label: "model", role: "source", grow: true }, "context size", "reads images", "structured output", ""]}>
          <tbody>
            {/* one keyed list: a listed model that gets a context size moves up into the ones in use, and its row (with
                the field being typed in) is moved, not made anew */}
            {[...used.map((m, i) => row(names[i], m)), ...unused.map((n) => row(n, undefined))]}
          </tbody>
        </Table>
      )}
      <Pad>
        <Inline gap={2}>
          <Input aria-label="Model name to add" placeholder="add a model by name" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <IconButton icon="add" label="add model" disabled={!typed.trim() || names.includes(typed.trim())} onClick={add} />
        </Inline>
      </Pad>
    </Panel>
  );
}
