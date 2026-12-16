import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMcpSignIn } from "./McpSignIn";
import { McpToolPicker, McpToolSummary, mcpTools } from "./McpTools";
import { listedModels, ServerModels } from "./ServerModels";
import { TestLog, TestRunning, useTestSteps } from "./TestSteps";
import { api, type ConnectionTestResult, type Json, type JsonObject, type JsonSchema } from "../api";
import { Actions, Address, Button, Card, Cards, Column, Confirm, ErrorText, Field as KitField, FieldError, FormGrid, FormGroup, FormGroups, FormWide, IconButton, Inline, Input, Joined, Pad, Panel, Segmented, Select, Status, Switch, Table, TestLine, Td, Text, Textarea } from "../kit";

/* Renders a form from the backend's pydantic JSON schema, so every setting the backend
   defines shows up here without UI changes. Field help comes from `description`.

   Which kit control a field gets is decided in one place: `kindOf` names the kind of a schema
   node and `Field` draws it.

     group (an object with properties)     Panel, inset when it sits inside another panel
     optional group (the same, or null)    that Panel with "configure" / "remove"
     list of objects                       a Card per entry (closed until opened, added or in error),
                                           under a heading with "add"
     boolean                               Switch
     boolean or "auto"                     Segmented: auto / on / off
     enum                                  Segmented up to SEGMENTED_MAX values, Select above
     number, number or "auto"              Input (number)
     secret                                Input (password) with "clear"
     duration, text                        Input
     multi-line text                       Textarea, the whole width
     list of texts or numbers              Input, comma-separated
     names with a text each                two Inputs per row
     any other object                      Textarea (JSON)

   Fields stand in the columns of a FormGrid; a group, an optional group and a list of objects
   are blocks of their own between those grids. */

export const SECRET_MASK = "********";
const ACRONYMS: Record<string, string> = {
  url: "URL", llm: "LLM", api: "API", id: "ID", ids: "IDs", gpu: "GPU", ttl: "TTL",
  df: "disk usage", n: "N", mcp: "MCP",
};
/** The most values an enum shows side by side (Segmented); one with more is a Select. */
const SEGMENTED_MAX = 5;
/** The height of a multi-line text box in lines: a few paragraphs without scrolling. */
const MULTILINE_ROWS = 10;

/** The title of a group and the name a control has for assistive tech. */
export function humanize(key: string): string {
  const words = key.split("_").map((w) => ACRONYMS[w] ?? w);
  const text = words.join(" ");
  // A word with its own capitalisation keeps it at the start too.
  const first = words[0];
  const mixedCase = first !== first.toLowerCase() && first[0] === first[0].toLowerCase();
  return mixedCase ? text : text.charAt(0).toUpperCase() + text.slice(1);
}

/** A field's visible label: lowercase like every label, with the case the schema gives a name. */
function fieldLabel(key: string): string {
  return key.split("_").map((w) => ACRONYMS[w]?.toLowerCase() ?? w).join(" ");
}

export type FormContext = {
  defs: Record<string, JsonSchema>;
  errors: Record<string, string>;
  /** The settings as saved (the form may be edited since): the sign-in of an MCP server belongs to its saved URL. */
  saved?: JsonObject;
  /** A line shown above the row at this path (e.g. what the model says about itself). */
  notes?: Record<string, string>;
  /** What stands right under the control at this path (e.g. a link to the server the field picks). */
  after?: Record<string, ReactNode>;
  /** What an empty text field shows, by its path (e.g. whose value an empty field takes). */
  placeholders?: Record<string, string>;
  /** The label of a field, by its path, where the name the schema gives it is not the one to show (e.g. one with the backend's own parameter in brackets). */
  labels?: Record<string, string>;
  /** Paths of rows that do not apply and are left out. */
  hidden?: string[];
  /** A row that does not apply, decided from the values of the object that holds it (e.g. the token of a server that signs in with OAuth). */
  hide?: (path: string, holder: JsonObject) => boolean;
  /** How an object's fields (by its path) are put into named rows. The fields of the object that no
   *  group names follow in a plain grid. An entry of a list is found by the path with `*` for its place (`mcp.servers.*`). */
  groups?: Record<string, FieldGroup[]>;
  /** The entry of a list of objects a link points at, by its name: its card opens and scrolls into view. */
  focusEntry?: string;
  /** A list of objects (by its path) that is a table on the page instead of cards: `columns` are the fields that stand in
   *  a column each, in this order (a boolean as on / off; `name` opens the entry's form under the table); `text` is the one
   *  of them that takes the rest of the row (Td fill), so the table spans its panel as every table of records does and the
   *  buttons stand last, at the row's end. `oneOpen`: at most one entry's form is open; opening one closes the one that was
   *  (its edits stay in the form until it is saved or discarded, as with close). */
  tables?: Record<string, { columns: string[]; text?: string; oneOpen?: boolean }>;
  /** A text field (by its path) whose value is one of these options, picked in a select: a role's server and model, which
   *  name an entry of Settings → LLM servers. `empty` is what the select says for the empty value (whose value an empty
   *  field takes); a value that is not one of the options stays, marked as not in the list. */
  choices?: Record<string, { options: { value: string; label: string }[]; empty: string }>;
};

/** A named row of an object's fields: fields by key, flowing; wide: those that take a whole row; optional lines under them.
 *  test: the buttons and the result of the object's connection test go in a row under this group's fields (the form
 *  gets them from `slots`); tools: the picker of an MCP server's tools goes in this group. assist: the part the page gives
 *  the form (`slots.assist`: a model's Test connection) comes right after this group, a part of the form's columns as the
 *  groups are, before the groups after it. */
export type FieldGroup = { title: string; fields: string[]; wide?: string[]; notes?: string[]; test?: boolean; tools?: boolean; assist?: boolean };

/** What an object's form is given to place in its groups: the buttons and the result of its connection test, the tool picker. */
export type Slots = { test?: { actions: ReactNode; result: ReactNode; log?: ReactNode }; tools?: ReactNode; assist?: ReactNode };

export function resolve(schema: JsonSchema, defs: Record<string, JsonSchema>): JsonSchema {
  if (!schema.$ref) return schema;
  const name = schema.$ref.split("/").pop()!;
  const { $ref: _ignored, ...siblings } = schema;
  return { ...resolve(defs[name] ?? {}, defs), ...siblings };
}

export function defaultFor(schema: JsonSchema, defs: Record<string, JsonSchema>): Json {
  const s = resolve(schema, defs);
  if (s.default !== undefined) return structuredClone(s.default);
  if (s.anyOf) return defaultFor(s.anyOf.find((x) => x.type !== "null") ?? {}, defs);
  if (s.type === "object" && s.properties) {
    const out: JsonObject = {};
    for (const [key, prop] of Object.entries(s.properties)) out[key] = defaultFor(prop, defs);
    return out;
  }
  if (s.type === "object") return {};
  if (s.type === "array") return [];
  if (s.type === "boolean") return false;
  if (s.type === "integer" || s.type === "number") return 0;
  return "";
}

// ---- the mapping: schema node → kind → kit control ---------------------------

type Kind =
  | { kind: "group" | "switch" | "auto-switch" | "number" | "secret" | "duration" | "text" | "multiline" | "pairs" | "json"; s: JsonSchema }
  | { kind: "optional-group"; s: JsonSchema; inner: JsonSchema }
  | { kind: "objects"; s: JsonSchema; item: JsonSchema }
  | { kind: "auto-number"; s: JsonSchema; numeric: JsonSchema }
  | { kind: "list"; s: JsonSchema; numeric: boolean }
  | { kind: "choice"; s: JsonSchema; options: Json[] };

function isNestedObject(s: JsonSchema): boolean {
  return s.type === "object" && !!s.properties;
}

const isNumber = (s: JsonSchema) => s.type === "number" || s.type === "integer";

/** What kind of field a schema node is; `s` is the node the field is drawn from. */
function kindOf(schema: JsonSchema, defs: Record<string, JsonSchema>): Kind {
  const s = resolve(schema, defs);
  if (isNestedObject(s)) return { kind: "group", s };

  if (s.anyOf) {
    const options = s.anyOf.map((x) => resolve(x, defs));
    const nonNull = options.filter((x) => x.type !== "null");
    const nullable = nonNull.length < options.length;
    const auto = nonNull.some((x) => x.const === "auto");
    if (nonNull.some((x) => x.type === "boolean") && auto) return { kind: "auto-switch", s };
    const numeric = nonNull.find(isNumber);
    // a number, or "auto" (= not sent) while the box is empty
    if (numeric && auto) return { kind: "auto-number", s, numeric };
    if (nullable && nonNull.length === 1 && isNestedObject(nonNull[0])) {
      return { kind: "optional-group", s, inner: { ...nonNull[0], description: s.description ?? nonNull[0].description } };
    }
    return kindOf({ ...nonNull[0], description: s.description }, defs);
  }

  if (s.type === "array" && s.items) {
    const item = resolve(s.items, defs);
    return isNestedObject(item) ? { kind: "objects", s, item } : { kind: "list", s, numeric: isNumber(item) };
  }

  if (s.type === "object") {
    const extra = s.additionalProperties;
    return extra && typeof extra === "object" && extra.type === "string" ? { kind: "pairs", s } : { kind: "json", s };
  }

  if (s.enum) return { kind: "choice", s, options: s.enum };
  if (s.type === "boolean") return { kind: "switch", s };
  if (isNumber(s)) return { kind: "number", s };
  if (s.format === "password") return { kind: "secret", s };
  if (s.format === "duration") return { kind: "duration", s };
  if (s.format === "multiline") return { kind: "multiline", s };
  return { kind: "text", s };
}

/** A block stands on its own between the grids of fields. */
const isBlock = (k: Kind) => k.kind === "group" || k.kind === "optional-group" || k.kind === "objects";

type FieldProps = {
  name: string;
  schema: JsonSchema;
  value: Json;
  onChange: (value: Json) => void;
  path: string;
  ctx: FormContext;
  /** The field sits inside a panel: its groups are inset panels and its grids need no panel. */
  inset?: boolean;
};

/** All properties of an object schema: fields in columns, groups as blocks between them. */
export function ObjectFields({ schema, value, onChange, path, ctx, inset, slots }: Omit<FieldProps, "name"> & { slots?: Slots }) {
  const s = resolve(schema, ctx.defs);
  const obj = (value ?? {}) as JsonObject;
  const blocks: ReactNode[] = [];
  let cells: ReactNode[] = [];
  const layout = ctx.groups?.[path] ?? ctx.groups?.[path.replace(/\.\d+(?=\.|$)/g, ".*")];
  const grouped = new Set(layout?.flatMap((g) => g.fields));
  const named: Record<string, ReactNode> = {};
  const closeGrid = () => {
    if (cells.length === 0) return;
    const key = `grid-${blocks.length}`;
    blocks.push(inset ? <FormGrid key={key}>{cells}</FormGrid> : <Panel key={key} pad><FormGrid>{cells}</FormGrid></Panel>);
    cells = [];
  };
  for (const [key, prop] of Object.entries(s.properties ?? {})) {
    const fieldPath = path ? `${path}.${key}` : key;
    if (ctx.hidden?.includes(fieldPath) || ctx.hide?.(fieldPath, obj)) continue;
    const note = ctx.notes?.[fieldPath];
    const field = <Field key={key} name={key} schema={prop} value={obj[key] ?? null} onChange={(v) => onChange({ ...obj, [key]: v })} path={fieldPath} ctx={ctx} inset={inset} />;
    if (grouped.has(key)) {
      // a field's note is said by the field itself (see Cell), under its own control
      named[key] = field;
    } else if (isBlock(kindOf(prop, ctx.defs))) {
      closeGrid();
      if (note) blocks.push(<Text key={`${key}-note`} block>{note}</Text>);
      blocks.push(field);
    } else {
      cells.push(field);
    }
  }
  if (layout) {
    // on the page (not inset) every group is a panel of its own, a part of the pane that flows beside the others (Pane
    // flow); inside a panel (an entry's card, a group block) the groups are its sections, titles over a hairline
    const rows = layout.map((g) => {
      const fields = g.fields.filter((f) => named[f]);
      const test = g.test ? slots?.test : undefined;
      const tools = g.tools ? slots?.tools : undefined;
      if (fields.length === 0 && !tools) return false;
      return (
        <FormGroup key={g.title} panel={!inset} title={g.title} notes={g.notes} actions={test?.actions} result={test?.result} log={test?.log}>
          {tools && <FormWide key="tools">{tools}</FormWide>}
          {fields.map((f) => (g.wide?.includes(f) ? <FormWide key={f}>{named[f]}</FormWide> : named[f]))}
        </FormGroup>
      );
    });
    // the page's part (a connection's test) is a part of the page's form, so only a form on the page has one (never one
    // inside a panel): right after the group it belongs to, in the columns with the groups, so no column of the page is
    // a test alone beside a column of groups
    const cut = inset ? 0 : layout.findIndex((g) => g.assist) + 1;
    if (inset) blocks.unshift(<FormGroups key="groups">{rows}</FormGroups>);
    else if (cut > 0 && slots?.assist) blocks.unshift(...rows.slice(0, cut), <Fragment key="assist">{slots.assist}</Fragment>, ...rows.slice(cut));
    else blocks.unshift(...rows);
  }
  closeGrid();
  return <>{blocks}</>;
}

export function Field({ name, schema, value, onChange, path, ctx, inset }: FieldProps) {
  const k = kindOf(schema, ctx.defs);
  const s = k.s;
  const title = humanize(name);
  const cell = { name, description: s.description, path, ctx };

  switch (k.kind) {
    case "group":
      return (
        <Tested spec={s} value={value}>
          {(slots) => (
            <Group title={title} description={s.description} error={ctx.errors[path]} inset={inset}>
              <ObjectFields schema={s} value={value} onChange={onChange} path={path} ctx={ctx} inset slots={slots} />
            </Group>
          )}
        </Tested>
      );

    case "optional-group":
      return <OptionalGroup title={title} spec={s} inner={k.inner} value={value} onChange={onChange} path={path} ctx={ctx} inset={inset} />;

    case "objects":
      return <ListOfObjects title={title} spec={s} item={k.item} value={value} onChange={onChange} path={path} ctx={ctx} inset={inset} />;

    case "switch":
      return (
        <Cell {...cell} group>
          {() => <Switch checked={Boolean(value)} onChange={onChange} label={title} />}
        </Cell>
      );

    case "auto-switch":
      return (
        <Cell {...cell} group>
          {() => (
            <Segmented
              label={title}
              options={[{ value: "auto", label: "auto" }, { value: "on", label: "on" }, { value: "off", label: "off" }]}
              value={value === "auto" ? "auto" : value ? "on" : "off"}
              onChange={(v) => onChange(v === "auto" ? "auto" : v === "on")}
            />
          )}
        </Cell>
      );

    case "choice": {
      // the controls speak in text; what goes to the form is the value of the schema (a number stays a number)
      const texts = k.options.map(String);
      const pick = (text: string) => k.options[texts.indexOf(text)];
      if (texts.length <= SEGMENTED_MAX) {
        return (
          <Cell {...cell} group>
            {() => <Segmented label={title} options={texts.map((o) => ({ value: o, label: o }))} value={String(value ?? "")} onChange={(v) => onChange(pick(v))} />}
          </Cell>
        );
      }
      return (
        <Cell {...cell}>
          {(id, invalid) => (
            <Select id={id} invalid={invalid} value={String(value ?? "")} onChange={(e) => onChange(pick(e.target.value))}>
              {texts.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </Select>
          )}
        </Cell>
      );
    }

    case "number":
      return (
        <Cell {...cell}>
          {(id, invalid) => (
            <Input
              id={id}
              type="number"
              invalid={invalid}
              value={value === null || value === undefined ? "" : String(value)}
              placeholder={ctx.placeholders?.[path]}
              min={s.minimum}
              max={s.maximum}
              step={s.type === "integer" ? 1 : "any"}
              onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
            />
          )}
        </Cell>
      );

    case "auto-number":
      return (
        <Cell {...cell}>
          {(id, invalid) => (
            <Input
              id={id}
              type="number"
              invalid={invalid}
              placeholder="auto"
              value={value === "auto" || value === null || value === undefined ? "" : String(value)}
              min={k.numeric.minimum}
              max={k.numeric.maximum}
              step={k.numeric.type === "integer" ? 1 : "any"}
              onChange={(e) => onChange(e.target.value === "" ? "auto" : Number(e.target.value))}
            />
          )}
        </Cell>
      );

    case "secret":
      return (
        <Cell {...cell}>
          {(id, invalid) => <SecretInput id={id} invalid={invalid} value={String(value ?? "")} onChange={onChange} />}
        </Cell>
      );

    case "duration": {
      const text = String(value ?? "");
      const valid = !s.pattern || new RegExp(s.pattern).test(text);
      return (
        <Cell {...cell}>
          {(id, invalid) => <Input id={id} invalid={invalid || !valid} value={text} placeholder="e.g. 30s, 5m, 6h, 30d" onChange={(e) => onChange(e.target.value)} />}
        </Cell>
      );
    }

    case "text": {
      const choice = ctx.choices?.[path];
      if (choice) {
        const text = String(value ?? "");
        const known = text === "" || choice.options.some((o) => o.value === text);
        return (
          <Cell {...cell}>
            {(id, invalid) => (
              <Select id={id} invalid={invalid} value={text} onChange={(e) => onChange(e.target.value)}>
                <option value="">{choice.empty}</option>
                {!known && <option value={text}>{text} (not in the list)</option>}
                {choice.options.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            )}
          </Cell>
        );
      }
      return (
        <Cell {...cell}>
          {(id, invalid) => <Input id={id} invalid={invalid} value={String(value ?? "")} placeholder={ctx.placeholders?.[path]} onChange={(e) => onChange(e.target.value)} />}
        </Cell>
      );
    }

    case "multiline":
      return (
        <Cell {...cell} wide>
          {(id, invalid) => <Textarea id={id} rows={MULTILINE_ROWS} invalid={invalid} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />}
        </Cell>
      );

    case "list":
      return (
        <Cell {...cell}>
          {(id, invalid) => <ListInput id={id} invalid={invalid} value={(value as Json[]) ?? []} numeric={k.numeric} onChange={onChange} />}
        </Cell>
      );

    case "pairs":
      return (
        <Cell {...cell} wide group>
          {() => <KeyValueInput value={(value as Record<string, string>) ?? {}} onChange={onChange} />}
        </Cell>
      );

    case "json":
      return (
        <Cell {...cell} wide>
          {(id, invalid) => <JsonInput id={id} invalid={invalid} value={value ?? {}} onChange={onChange} />}
        </Cell>
      );
  }
}

/** One labelled field of a grid: its control, its help line and the server's error for it. */
function Cell({
  name,
  description,
  path,
  ctx,
  wide,
  group,
  children,
}: {
  name: string;
  description?: string;
  path: string;
  ctx: FormContext;
  /** Takes the whole width of the grid. */
  wide?: boolean;
  /** The control is not one input (a switch, a set of buttons, several inputs). */
  group?: boolean;
  children: (id: string, invalid: boolean) => ReactNode;
}) {
  const id = useId();
  // what the page says is wrong before any save (a required value left empty) stands where the server's error would: once
  const error = ctx.errors[path] ?? ctx.notes?.[path];
  return (
    <KitField label={ctx.labels?.[path] ?? fieldLabel(name)} help={description} error={error} group={group} htmlFor={group ? undefined : id} span={wide ? "all" : undefined}>
      {children(id, Boolean(error))}
      {ctx.after?.[path]}
    </KitField>
  );
}

function Group({ title, description, error, actions, inset, children }: {
  title: string; description?: string; error?: string; actions?: ReactNode; inset?: boolean; children: ReactNode;
}) {
  return (
    <Panel inset={inset} title={title} aside={actions}>
      <Pad>
        {description && <Text block>{description}</Text>}
        {error && <ErrorText>{error}</ErrorText>}
        {children}
      </Pad>
    </Panel>
  );
}

type BlockProps = Omit<FieldProps, "name" | "schema"> & {
  title: string;
  /** The schema node of the field itself: it says whether this is a connection that can be tested. */
  spec: JsonSchema;
};

function OptionalGroup({ title, spec, inner, value, onChange, path, ctx, inset }: BlockProps & { inner: JsonSchema }) {
  const enabled = value !== null && value !== undefined;
  return (
    <Tested spec={enabled ? spec : undefined} value={value}>
      {(slots) => (
        <Group
          title={title}
          description={inner.description}
          error={ctx.errors[path]}
          inset={inset}
          actions={
            enabled ? (
              <IconButton icon="remove" label="remove" onClick={() => onChange(null)} />
            ) : (
              <Button onClick={() => onChange(defaultFor({ ...inner, default: undefined }, ctx.defs))}>configure</Button>
            )
          }
        >
          {enabled ? <ObjectFields schema={inner} value={value} onChange={onChange} path={path} ctx={ctx} inset slots={slots} /> : <Text block>Not configured.</Text>}
        </Group>
      )}
    </Tested>
  );
}

let nextEntryKey = 0;

function ListOfObjects({ title, spec, item, value, onChange, path, ctx, inset }: BlockProps & { item: JsonSchema }) {
  const list = (value as Json[]) ?? [];
  // Each entry keeps one key while it lives, so an entry's card stays open or closed with the entry
  // itself: removing one does not hand its state to the next. An entry the list gains from elsewhere
  // gets a new key.
  const keys = useRef<number[]>([]);
  while (keys.current.length < list.length) keys.current.push(nextEntryKey++);
  keys.current.length = list.length;
  // the entry just added opens; the others stay as the owner left them
  const [added, setAdded] = useState<number | null>(null);
  const update = (i: number, v: Json) => onChange(list.map((x, j) => (j === i ? v : x)));
  const add = (
    <IconButton
      icon="add"
      label="add"
      onClick={() => {
        const key = nextEntryKey++;
        keys.current.push(key);
        setAdded(key);
        onChange([...list, defaultFor({ ...item, default: undefined }, ctx.defs)]);
      }}
    />
  );
  const none = list.length === 0 && <Text block>None.</Text>;
  const table = ctx.tables?.[path];
  if (table && !inset) {
    return (
      <EntryTable
        title={title}
        spec={spec}
        item={item}
        table={table}
        list={list}
        keys={keys.current}
        added={added}
        add={add}
        none={none}
        path={path}
        ctx={ctx}
        update={update}
        remove={(i) => {
          keys.current.splice(i, 1);
          onChange(list.filter((_, j) => j !== i));
        }}
      />
    );
  }
  const entries = list.length > 0 && (
    <Cards>
      {list.map((entry, i) => {
        const fields = (entry ?? {}) as JsonObject;
        const at = `${path}.${i}`;
        const failed = Object.keys(ctx.errors).some((p) => p === at || p.startsWith(`${at}.`));
        return (
          <Tested key={keys.current[i]} spec={spec} value={entry} onEdit={(v) => update(i, v)} saved={ctx.saved}>
            {(slots) => (
              <Card
                title={fields.name ? String(fields.name) : `#${i + 1}`}
                // an entry with an on/off switch shows it, and one with an address shows that, while closed
                status={typeof fields.enabled === "boolean" && <Status tone={fields.enabled ? "ok" : "off"}>{fields.enabled ? "on" : "off"}</Status>}
                meta={typeof fields.url === "string" && fields.url !== "" && <Address>{fields.url}</Address>}
                reveal={added === keys.current[i] || failed}
                focus={ctx.focusEntry !== undefined && fields.name === ctx.focusEntry}
                aside={
                  <RemoveEntry
                    name={fields.name ? String(fields.name) : `#${i + 1}`}
                    label="remove"
                    onRemove={() => {
                      keys.current.splice(i, 1);
                      onChange(list.filter((_, j) => j !== i));
                    }}
                  />
                }
              >
                <ObjectFields schema={item} value={entry} onChange={(v) => update(i, v)} path={at} ctx={ctx} inset slots={slots} />
              </Card>
            )}
          </Tested>
        );
      })}
    </Cards>
  );
  // Inside a form group the list is a form row like any other (a list takes the whole row after the label): its label in
  // the label column, its entries one line each with "add" after them, its note and its error under them (no panel inside
  // the panel, no fold for a short list). On the page it is a panel of its own and its entries are the cards, rows of the
  // panel with no frame of their own.
  if (inset) {
    return (
      <KitField label={title.toLowerCase()} help={spec.description} error={ctx.errors[path]} group>
        {list.length === 0 ? (
          <Inline gap={3}>
            <Text>None.</Text>
            {add}
          </Inline>
        ) : (
          <Column gap={2}>
            {list.map((entry, i) => (
              <EntryLine
                key={keys.current[i]}
                item={item}
                value={entry}
                onChange={(v) => update(i, v)}
                onRemove={() => {
                  keys.current.splice(i, 1);
                  onChange(list.filter((_, j) => j !== i));
                }}
                path={`${path}.${i}`}
                ctx={ctx}
              />
            ))}
            <Inline>{add}</Inline>
          </Column>
        )}
      </KitField>
    );
  }
  const note = (spec.description || ctx.errors[path] || none) && (
    <Pad>
      {spec.description && <Text block>{spec.description}</Text>}
      {ctx.errors[path] && <ErrorText>{ctx.errors[path]}</ErrorText>}
      {none}
    </Pad>
  );
  return (
    <Panel title={title} aside={add}>
      {note}
      {entries}
    </Panel>
  );
}

/** A list of objects as a table (see FormContext `tables`): a row for each entry with its facts in columns, its text column
 *  (an address) taking the rest of the row, and its remove button at the row's end. The entry's name opens its form, a panel
 *  under the table with the title of the entry; the entry just added, one with an error and the one a link points at open
 *  at once. */
/** The remove button of an entry that has a name of its own (a server of a list): it asks first, since the entry takes its
 *  fields (a server's key, its models) with it; the form still holds the old list until it is saved, so discard brings it back. */
function RemoveEntry({ name, label, onRemove }: { name: string; label: string; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <IconButton small icon="remove" label={label} onClick={() => setAsking(true)} />
      {asking && (
        <Confirm title={`Remove ${name}?`} confirm="remove" onConfirm={onRemove} onClose={() => setAsking(false)}>
          <Text block>It goes with all its settings. It is gone for good once the form is saved; discard brings it back until then.</Text>
        </Confirm>
      )}
    </>
  );
}

function EntryTable({ title, spec, item, table, list, keys, added, add, none, path, ctx, update, remove }: {
  title: string;
  spec: JsonSchema;
  item: JsonSchema;
  table: { columns: string[]; text?: string; oneOpen?: boolean };
  list: Json[];
  keys: number[];
  added: number | null;
  add: ReactNode;
  none: ReactNode;
  path: string;
  ctx: FormContext;
  update: (i: number, v: Json) => void;
  remove: (i: number) => void;
}) {
  const id = useId();
  const [shown, setShown] = useState<Set<number>>(new Set());
  const nameOf = (entry: Json, i: number) => String((entry as JsonObject | null)?.name ?? "") || `#${i + 1}`;
  const failed = (i: number) => Object.keys(ctx.errors).some((p) => p === `${path}.${i}` || p.startsWith(`${path}.${i}.`));
  const focused = ctx.focusEntry === undefined ? undefined : keys[list.findIndex((e) => (e as JsonObject | null)?.name === ctx.focusEntry)];
  const wanted = list.flatMap((_, i) => (keys[i] === added || failed(i) || keys[i] === focused ? [keys[i]] : []));
  const wantedKey = wanted.join();
  useEffect(() => {
    if (wanted.length === 0) return;
    // one open at a time: the entry just added (the owner's last act), else the one a link points at, else the first with an error
    const one = wanted.find((key) => key === added) ?? wanted.find((key) => key === focused) ?? wanted[0];
    setShown((now) => (table.oneOpen ? new Set([one]) : new Set([...now, ...wanted])));
  }, [wantedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const scrolled = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (focused === undefined) {
      scrolled.current = undefined;
      return;
    }
    if (scrolled.current === focused || !shown.has(focused)) return;
    scrolled.current = focused;
    document.getElementById(`${id}-${focused}`)?.scrollIntoView({ block: "start" });
  }, [focused, shown, id]);
  const toggle = (key: number, open: boolean) => setShown((now) => {
    const next = new Set(open && table.oneOpen ? [] : now);
    if (open) next.add(key);
    else next.delete(key);
    return next;
  });
  const fields = (item.properties ?? {}) as Record<string, JsonSchema>;
  // the row's action ends the row, after its text column (a server's url), which takes the rest of the row, so the facts
  // and the address span the pane and the remove button stands at its end (lane 6 review: at 3440 it stood between the
  // facts and the address, the row's content in the pane's left third)
  const order = [...table.columns, ""];
  const cell = (entry: JsonObject, key: string, i: number) => {
    const value = entry[key];
    const k = kindOf(fields[key] ?? {}, ctx.defs);
    if (key === "name") {
      const open = shown.has(keys[i]);
      return <Button variant="link" cut aria-expanded={open} aria-controls={`${id}-${keys[i]}`} onClick={() => toggle(keys[i], !open)}>{nameOf(entry, i)}</Button>;
    }
    if (k.kind === "switch") return <Status tone={value ? "ok" : "off"}>{value ? "on" : "off"}</Status>;
    return <Text kind="data">{value === null || value === undefined ? "" : String(value)}</Text>;
  };
  return (
    <>
      <Panel title={title} aside={add}>
        {(spec.description || ctx.errors[path] || none) && (
          <Pad>
            {spec.description && <Text block>{spec.description}</Text>}
            {ctx.errors[path] && <ErrorText>{ctx.errors[path]}</ErrorText>}
            {none}
          </Pad>
        )}
        {list.length > 0 && (
          <Table
            stack
            head={order.map((key) => {
              const label = key === "" ? "" : fieldLabel(key);
              return key === "name" ? { label, role: "source" as const } : fields[key] && kindOf(fields[key], ctx.defs).kind === "switch" ? { label, role: "status" as const } : { label };
            })}
          >
            <tbody>
              {list.map((entry, i) => {
                const obj = (entry ?? {}) as JsonObject;
                return (
                  <tr key={keys[i]}>
                    {order.map((key) =>
                      key === "" ? (
                        <Td key="">
                          <Actions>
                            <RemoveEntry name={nameOf(entry, i)} label={`remove ${nameOf(entry, i)}`} onRemove={() => remove(i)} />
                          </Actions>
                        </Td>
                      ) : (
                        <Td key={key} fill={key === table.text}>{cell(obj, key, i)}</Td>
                      ),
                    )}
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Panel>
      {list.map((entry, i) =>
        shown.has(keys[i]) ? (
          <Tested key={keys[i]} spec={spec} value={entry} onEdit={(v) => update(i, v)} saved={ctx.saved}>
            {(slots) => (
              <Panel id={`${id}-${keys[i]}`} focus={keys[i] === focused} title={nameOf(entry, i)} aside={<IconButton small icon="close" label={`close ${nameOf(entry, i)}`} onClick={() => toggle(keys[i], false)} />}>
                <Pad>
                  <ObjectFields schema={item} value={entry} onChange={(v) => update(i, v)} path={`${path}.${i}`} ctx={ctx} inset slots={slots} />
                </Pad>
              </Panel>
            )}
          </Tested>
        ) : null,
      )}
    </>
  );
}

/** One entry of a short list inside a form, on one line: its fields, each with its visible label, and "remove". Text and numbers are inputs, a secret is a secret input; the server's error for a field stands under the line. */
function EntryLine({ item, value, onChange, onRemove, path, ctx }: {
  item: JsonSchema; value: Json; onChange: (v: Json) => void; onRemove: () => void; path: string; ctx: FormContext;
}) {
  const s = resolve(item, ctx.defs);
  const obj = (value ?? {}) as JsonObject;
  const fields = Object.entries(s.properties ?? {}).filter(([key]) => !(ctx.hidden?.includes(`${path}.${key}`) || ctx.hide?.(`${path}.${key}`, obj)));
  const errors = fields.map(([key]) => ctx.errors[`${path}.${key}`]).filter((e): e is string => Boolean(e));
  // the fields share their own box, each at its measure: a secret a control's, any other a number's. "remove" stands at the
  // end of the line where the fields and it fit side by side; where they do not, it takes a line of its own under the fields
  // (which stack once their box is narrower than their measures), never beside fields that stand under each other, so a
  // stored secret keeps its clear button beside its input and remove is never mistaken for it
  const measures = fields.map(([, prop]) => (kindOf(prop, ctx.defs).kind === "secret" ? "var(--measure-control)" : "var(--measure-number)"));
  const room = measures.length ? `calc(${measures.join(" + ")} + ${measures.length - 1} * var(--space-2))` : "0px";
  return (
    <Column gap={1}>
      <Inline gap={2} align="end">
        <Inline gap={2} align="end" flex="1 1 auto" width={room}>
          {fields.map(([key, prop]) => {
            const label = ctx.labels?.[`${path}.${key}`] ?? fieldLabel(key);
            const invalid = Boolean(ctx.errors[`${path}.${key}`]);
            const set = (v: Json) => onChange({ ...obj, [key]: v });
            const k = kindOf(prop, ctx.defs);
            const control =
              k.kind === "secret" ? (
                <SecretInput invalid={invalid} value={String(obj[key] ?? "")} onChange={set} />
              ) : k.kind === "number" ? (
                <Input type="number" invalid={invalid} value={obj[key] == null ? "" : String(obj[key])} onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))} />
              ) : (
                <Input invalid={invalid} value={String(obj[key] ?? "")} onChange={(e) => set(e.target.value)} />
              );
            // fields side by side: each label over its control (never a form row's label column), the fields sharing the
            // line from a number's measure up; a secret's field from a control's measure, the room of its input's
            // placeholder (the kit's Joined) and its clear button on one line
            return (
              <KitField key={key} label={label} flex={k.kind === "secret" ? "1 1 var(--measure-control)" : "1 1 var(--measure-number)"}>
                {control}
              </KitField>
            );
          })}
        </Inline>
        <IconButton icon="remove" label="remove" toEnd onClick={onRemove} />
      </Inline>
      {errors.map((e) => <FieldError key={e}>{e}</FieldError>)}
    </Column>
  );
}

/** A button's label as the schema writes it, starting lowercase like every button. */
const buttonLabel = (label: string) => label.charAt(0).toLowerCase() + label.slice(1);

/** The connection test of a node and what it gives its form to place (see FieldGroup): a node is a
    connection when its schema has a `test` extra; any other node gets nothing. The values tested are the ones
    in the form right now (saved or not); secrets that are still masked are filled in by the server from the
    stored ones. While it runs, the line under the buttons names the step it is on, and the log under it keeps
    every step (see TestSteps). An MCP server's test is its setup step: it loads the tools (the picker; before
    that, a line says how many are on), and a server that signs in with OAuth has its Connect button in the same row
    (`saved`: the settings as saved, whose URL of the server its login belongs to). */
function Tested({ spec, value, onEdit, saved, children }: {
  spec?: JsonSchema; value: Json; onEdit?: (v: Json) => void; saved?: JsonObject; children: (slots: Slots) => ReactNode;
}) {
  return <>{children(useConnectionTest(spec, value, onEdit, saved))}</>;
}

/** The saved URL of the MCP server named `name` when it signs in with OAuth (`saved`: the settings as saved); null when
    there is none: not saved yet, or saved with a token. */
function savedOAuthUrl(saved: JsonObject | undefined, name: string): string | null {
  const mcp = saved?.mcp;
  const servers = mcp && typeof mcp === "object" && !Array.isArray(mcp) ? mcp.servers : null;
  const server = (Array.isArray(servers) ? servers : []).find(
    (s): s is JsonObject => !!s && typeof s === "object" && !Array.isArray(s) && s.name === name,
  );
  return server?.auth === "oauth" && typeof server.url === "string" ? server.url : null;
}

/** The connection test of a node as slots (see Tested): what a page shows in its assist column when the test of a
    connection stands beside its form (Settings → Outputs, the Telegram bot) rather than in a group of it. */
export function useConnectionTest(spec: JsonSchema | undefined, value: Json, onEdit?: (v: Json) => void, saved?: JsonObject): Slots {
  const kind = spec?.test;
  const mcp = kind === "mcp";
  const llmServer = kind === "llm_server";
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<ConnectionTestResult | null>(null);
  // Choosing tools of an MCP server, or its default policy, or editing the models of an LLM server, must not discard
  // the test result that lists them.
  const holder = value && typeof value === "object" && !Array.isArray(value) ? value : null;
  const tested = mcp && holder
    ? { ...holder, default_policy: undefined, tool_filter: undefined, tool_overrides: undefined }
    : llmServer && holder
      ? { ...holder, models: undefined }
      : value;
  const snapshot = JSON.stringify(tested);
  const requestId = useRef(0);
  const log = useTestSteps();
  const { clear } = log;
  useEffect(() => {
    requestId.current++; // an edit makes an older answer (or a test still running) stale
    setResult(null);
    setRunning(null);
    clear();
  }, [snapshot, clear]);
  // an MCP server that signs in with OAuth shows its login state and the Connect button
  const server = mcp && value && typeof value === "object" && !Array.isArray(value) ? value : null;
  const signInName = server?.auth === "oauth" && typeof server.name === "string" && server.name !== "" ? server.name : null;
  const signIn = useMcpSignIn(
    signInName,
    typeof server?.url === "string" ? server.url : "",
    signInName === null ? null : savedOAuthUrl(saved, signInName),
    saved,
  );
  if (!kind) return {};

  const run = async (mode: string | null) => {
    const mine = ++requestId.current;
    setRunning(mode ?? "");
    setResult(null);
    log.start();
    // Load tools of a server that signs in reads its sign-in state again too (a read that failed is not the last word)
    signIn?.reload();
    const query = new URLSearchParams();
    if (mode) query.set("mode", mode);
    let outcome: ConnectionTestResult;
    try {
      const qs = query.toString();
      outcome = await api.test<ConnectionTestResult>(`/api/settings/test/${kind}${qs ? `?${qs}` : ""}`, value, (step) => {
        if (mine === requestId.current) log.add(step);
      });
    } catch (e) {
      outcome = { ok: false, message: `The test could not run: ${(e as Error).message}`, details: {} };
    }
    if (mine !== requestId.current) return;
    setResult(outcome);
    setRunning(null);
  };
  const tools = mcp && onEdit ? mcpTools(result) : null;
  const main = mcp ? (running === "" ? "loading…" : tools ? "reload tools" : "load tools") : running === "" ? "testing…" : "test connection";
  const actions = (
    <>
      {signIn?.actions}
      <Button disabled={running !== null} onClick={() => void run(null)}>
        {main}
      </Button>
      {Object.entries(spec?.test_modes ?? {}).map(([mode, label]) => (
        <Button key={mode} disabled={running !== null} onClick={() => void run(mode)}>
          {running === mode ? "testing…" : buttonLabel(label)}
        </Button>
      ))}
    </>
  );
  const line = (
    <>
      {running !== null && <TestRunning label={mcp && running === "" ? "loading…" : "testing…"} steps={log.steps} started={log.started} />}
      {result && <TestLine ok={result.ok}>{result.message}</TestLine>}
      {/* Load tools of a URL that is not saved answers with the row's own sentence: it is shown once, as that answer */}
      {signIn?.words != null && result?.message !== signIn.words && <Text block>{signIn.words}</Text>}
      {signIn?.line}
    </>
  );
  // an LLM server's models: the ones the app uses, beside the ones its GET /models listed in the last test (refresh runs it)
  if (llmServer) {
    return {
      test: { actions, result: line, log: <TestLog steps={log.steps} /> },
      tools: onEdit && (
        <ServerModels value={value as JsonObject} listed={listedModels(result)} loading={running !== null} onRefresh={() => void run(null)} onChange={onEdit} />
      ),
    };
  }
  return {
    test: { actions, result: line, log: <TestLog steps={log.steps} /> },
    tools: !mcp || !onEdit ? undefined : tools ? <McpToolPicker tools={tools} value={value as JsonObject} onChange={onEdit} /> : <McpToolSummary value={value as JsonObject} />,
  };
}

function SecretInput({ id, invalid, value, onChange }: { id?: string; invalid: boolean; value: string; onChange: (v: Json) => void }) {
  const isStored = value === SECRET_MASK;
  return (
    <Joined>
      <Input
        id={id}
        type="password"
        autoComplete="new-password"
        invalid={invalid}
        value={isStored ? "" : value}
        placeholder={isStored ? "Saved — type to replace" : "Not set"}
        onChange={(e) => onChange(e.target.value === "" && isStored ? SECRET_MASK : e.target.value)}
      />
      {isStored && <Button onClick={() => onChange("")}>clear</Button>}
    </Joined>
  );
}

function ListInput({ id, invalid, value, numeric, onChange }: { id: string; invalid: boolean; value: Json[]; numeric: boolean; onChange: (v: Json) => void }) {
  const [text, setText] = useState(value.join(", "));
  useEffect(() => setText(value.join(", ")), [value.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (t: string) => {
    const parts = t.split(/[\s,]+/).filter(Boolean);
    onChange(numeric ? parts.map(Number).filter((n) => !Number.isNaN(n)) : parts);
  };
  return <Input id={id} invalid={invalid} value={text} placeholder="Comma-separated" onChange={(e) => setText(e.target.value)} onBlur={(e) => commit(e.target.value)} />;
}

/** The first `query_N` (N from 1) that no row carries yet. */
function freeName(rows: [string, string][]): string {
  const taken = new Set(rows.map((r) => r[0]));
  let n = 1;
  while (taken.has(`query_${n}`)) n += 1;
  return `query_${n}`;
}

function KeyValueInput({ value, onChange }: { value: Record<string, string>; onChange: (v: Json) => void }) {
  // The rows are kept here, because two rows may carry the same name for a moment (a record cannot hold both): they
  // are shown as invalid and the form keeps the last value without a clash. A value that came from elsewhere replaces them.
  const stored = JSON.stringify(Object.entries(value));
  const [rows, setRows] = useState<[string, string][]>(() => Object.entries(value));
  const [seen, setSeen] = useState(stored);
  if (stored !== seen) {
    setSeen(stored);
    if (stored !== JSON.stringify(rows)) setRows(Object.entries(value));
  }
  const clash = (name: string) => rows.filter((r) => r[0] === name).length > 1;
  const set = (next: [string, string][]) => {
    setRows(next);
    if (new Set(next.map((r) => r[0])).size === next.length) onChange(Object.fromEntries(next));
  };
  return (
    <Column gap={2} align="start">
      {rows.map(([k, v], i) => (
        <Column key={i} gap={1} width="100%">
          <Joined width="100%">
            <Input value={k} invalid={clash(k)} placeholder="name" onChange={(e) => set(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
            <Input value={v} placeholder="value" onChange={(e) => set(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
            <IconButton icon="remove" label="remove" onClick={() => set(rows.filter((_, j) => j !== i))} />
          </Joined>
          {clash(k) && <FieldError>Name already used</FieldError>}
        </Column>
      ))}
      <Button onClick={() => set([...rows, [freeName(rows), ""]])}>add</Button>
    </Column>
  );
}

function JsonInput({ id, invalid, value, onChange }: { id: string; invalid: boolean; value: Json; onChange: (v: Json) => void }) {
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Textarea
        id={id}
        rows={4}
        spellCheck={false}
        invalid={invalid || error !== null}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value || "{}"));
            setError(null);
          } catch {
            setError("Not valid JSON yet");
          }
        }}
      />
      {error && <Text tone="crit">{error}</Text>}
    </>
  );
}
