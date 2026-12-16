import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api";
import type { components } from "../api-types";
import { ago, plural } from "../fmt";
import { ActiveFilters, type ActiveFilter } from "../components/ActiveFilters";
import { JobRef, ServerRef, appLogHref, mcpToolsHref } from "../components/EntityRefs";
import { useSearchBox, useUrlFilters } from "../route";
import { errorText } from "../jobs";
import { useNewestRead } from "../ui";
import {
  Actions,
  Button,
  Cells,
  Checkbox,
  Clamp,
  Cols,
  Confirm,
  Counter,
  Counters,
  Dialog,
  DialogActions,
  Empty,
  EntityList,
  ErrorText,
  Field,
  GroupHead,
  GroupRows,
  IconButton,
  Inline,
  Input,
  Legend,
  Link,
  Meta,
  Notice,
  PageHeader,
  Pane,
  Panel,
  Parts,
  partsText,
  Select,
  Stack,
  Status,
  Switch,
  Table,
  Tag,
  Td,
  Text,
  Toolbar,
  Tr,
  type Cell,
} from "../kit";

/* All tools of the MCP servers that are on (a server that is off contributes nothing, the API leaves it out), organised by domain (the area a person asks about), in one table.
   Every domain is a heading row ("Not sorted" on top when a sorting failed): its bulk buttons in the on column, its name and
   counts in the tool column, its description in the description column, its rename button in the domain column; its name
   opens it to its tools, rows of the same columns under it. On/off goes to the server's tool_filter (the same value as the
   Settings table). Domains start closed; the ones the owner opened are remembered in this browser by domain name (a new or
   renamed domain starts closed). While a search or filter is on, every domain with matches is open and what is remembered
   stays as it was. */

type Page = components["schemas"]["McpToolsPage"];
type Tool = components["schemas"]["McpTool"];
type Domain = components["schemas"]["McpDomain"];
/** The filters of the page, in the address (`#/mcp?kind=write&state=on`). `domain` is a domain's name, `tool` a tool's
 *  full name (`server__tool`); the others are the controls of the page head. */
const FILTER_KEYS = ["q", "server", "kind", "state", "domain", "tool"] as const;
type Act = (p: Promise<unknown>) => Promise<unknown>;
/** One line of the list: a domain, or the tools without one (`domain` undefined). */
type Entry = { key: string; name: string; domain?: Domain; rows: Tool[]; all: Tool[] };

const NEW_DOMAIN = "__new__";
/** The "Not sorted" group's key among the opened names (no domain can be called this). */
const UNSORTED = "(not sorted)";
const OPENED_KEY = "asm.mcp-tools.opened";

function readOpened(): Set<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(OPENED_KEY) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((n) => typeof n === "string") : []);
  } catch {
    return new Set();
  }
}

function writeOpened(names: Set<string>) {
  try {
    localStorage.setItem(OPENED_KEY, JSON.stringify([...names]));
  } catch {
    /* no storage (private window, blocked): the state lasts until the page is left */
  }
}


/** The jobs that have a domain, as links to them. */
function UsedBy({ jobs }: { jobs: Domain["used_by"] }) {
  return <EntityList items={jobs.map((j) => <JobRef key={j.slug} slug={j.slug} name={j.name} />)} />;
}

export function McpToolsPage() {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useUrlFilters(FILTER_KEYS);
  const [query, setQuery] = useSearchBox(filter.q, (text) => setFilter({ q: text }));
  const server = filter.server || "all";
  const kind = filter.kind || "all";
  const onOff = filter.state || "all";
  const { domain: domainFilter, tool: toolFilter } = filter;
  const [opened, setOpenedState] = useState<Set<string>>(readOpened);
  const setOpened = (next: Set<string>) => { setOpenedState(next); writeOpened(next); };
  const [sortOpen, setSortOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // the 2 s look while sorting and the read after each action overlap: only the newest one asked for shows
  const ask = useNewestRead();
  const load = useCallback(() => {
    const isNewest = ask();
    return api.get<Page>("/api/mcp/tools").then(
      (p) => { if (isNewest()) { setPage(p); setError(null); } },
      (e) => { if (isNewest()) setError(errorText(e)); },
    );
  }, [ask]);
  useEffect(() => { void load(); }, [load]);
  // While a sorting runs (also one started by a Settings save), look again every 2 s.
  useEffect(() => {
    if (!page?.sorting) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [page?.sorting, load]);

  /** One request for several tools (the same tool_filter as the single switch). */
  const switchAll = (list: Tool[], on: boolean) =>
    void act(api.post("/api/mcp/tools/switch", { tools: list.map((t) => ({ server: t.server, tool: t.tool })), enabled: on })).catch(() => undefined);
  const act: Act = (p) => {
    const done = p.then(load);
    done.catch((e) => setError(errorText(e)));
    return done;
  };

  const filtering = query.trim() !== "" || server !== "all" || kind !== "all" || onOff !== "all" || domainFilter !== "" || toolFilter !== "";
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const domainId = domainFilter ? page?.domains.find((d) => d.name === domainFilter)?.id : undefined;
    return (page?.tools ?? []).filter(
      (t) =>
        (server === "all" || t.server === server) &&
        (kind === "all" || t.kind === kind) &&
        (onOff === "all" || (onOff === "on") === t.enabled) &&
        (!domainFilter || t.domain_id === domainId) &&
        (!toolFilter || t.name === toolFilter) &&
        (!q || t.tool.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)),
    );
  }, [page, query, server, kind, onOff, domainFilter, toolFilter]);

  if (!page) {
    return (
      <>
        <PageHeader title="MCP tools" />
        {error ? <ErrorText>{error}</ErrorText> : <Meta>Loading…</Meta>}
      </>
    );
  }

  const tools = page.tools;
  const servers = page.servers;
  const unsorted = shown.filter((t) => t.domain_id == null);
  const on = tools.filter((t) => t.enabled).length;
  const writes = tools.filter((t) => t.kind === "write").length;
  const writesOn = tools.filter((t) => t.enabled && t.kind === "write").length;
  const nServers = new Set(tools.map((t) => t.server)).size;
  const down = servers.filter((s) => s.error);
  /** Whether a domain is open: open with matches under a filter, else what the owner left it at. */
  const isOpen = (name: string) => filtering || opened.has(name);
  /** The owner opened or closed a domain: remembered, except under a filter (forced open). */
  const toggled = (name: string, open: boolean) => {
    if (!filtering) setOpened(toggle(opened, name, open));
  };
  const toOn = shown.filter((t) => !t.enabled);
  const toOff = shown.filter((t) => t.enabled);

  // The list: the tools without a domain first, then every domain (under a filter, those with matches).
  const entries: Entry[] = [];
  if (unsorted.length > 0) entries.push({ key: "unsorted", name: UNSORTED, rows: unsorted, all: tools.filter((t) => t.domain_id == null) });
  for (const d of page.domains) {
    const rows = shown.filter((t) => t.domain_id === d.id);
    if (filtering && rows.length === 0) continue;
    entries.push({ key: String(d.id), name: d.name, domain: d, rows, all: tools.filter((t) => t.domain_id === d.id) });
  }
  // a domain without tools has nothing to open (its description stands in its heading row): expand all leaves it out
  const openable = entries.filter((e) => e.all.length > 0);
  const anyClosed = openable.some((e) => !opened.has(e.name));

  /** One cell per tool: read and on, then write and on, then off. */
  const cells: Cell[] = [...Array<Cell>(on - writesOn).fill("ok"), ...Array<Cell>(writesOn).fill("warn"), ...Array<Cell>(tools.length - on).fill("")];

  const active: ActiveFilter[] = [
    domainFilter && { label: "domain", value: domainFilter, onClear: () => setFilter({ domain: "" }) },
    toolFilter && { label: "tool", value: toolFilter, onClear: () => setFilter({ tool: "" }) },
  ].filter((x): x is ActiveFilter => Boolean(x));
  const filters = (
    <Toolbar>
      <Field label="search">
        <Input type="search" placeholder="Search tools" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search tools and descriptions" />
      </Field>
      <Field label="server">
        <Select value={server} onChange={(e) => setFilter({ server: e.target.value === "all" ? "" : e.target.value })} aria-label="Server">
          <option value="all">all servers</option>
          {servers.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </Select>
      </Field>
      <Field label="kind">
        <Select value={kind} onChange={(e) => setFilter({ kind: e.target.value === "all" ? "" : e.target.value })} aria-label="Read or write">
          <option value="all">read and write</option>
          <option value="read">read</option>
          <option value="write">write</option>
        </Select>
      </Field>
      <Field label="state">
        <Select value={onOff} onChange={(e) => setFilter({ state: e.target.value === "all" ? "" : e.target.value })} aria-label="On or off">
          <option value="all">on and off</option>
          <option value="on">on</option>
          <option value="off">off</option>
        </Select>
      </Field>
      <ActiveFilters items={active} />
      {/* the buttons follow the filters: on a wide screen they stay near them, not at the far edge */}
      <Actions>
        <IconButton
          icon={anyClosed ? "expandAll" : "collapseAll"}
          label={anyClosed ? "expand all" : "collapse all"}
          hint={filtering ? "Matches stay open while filtering" : undefined}
          disabled={filtering}
          onClick={() => setOpened(anyClosed ? new Set(openable.map((e) => e.name)) : new Set())}
        />
        {/* the number says what it counts: the tools (shown, under a filter) that the button switches */}
        <Button icon="selectAll" disabled={toOn.length === 0} onClick={() => switchAll(toOn, true)}>
          switch on {plural(toOn.length, filtering ? "shown tool" : "tool")}
        </Button>
        <Button icon="deselectAll" disabled={toOff.length === 0} onClick={() => switchAll(toOff, false)}>
          switch off {plural(toOff.length, filtering ? "shown tool" : "tool")}
        </Button>
      </Actions>
    </Toolbar>
  );

  return (
    <>
      <PageHeader title="MCP tools" tools={servers.length > 0 ? filters : undefined} fold="filters" active={[filter.q, filter.server, filter.kind, filter.state, domainFilter, toolFilter].filter(Boolean).length}>
        <Button variant="primary" icon="sort" onClick={() => setSortOpen(true)} disabled={page.sorting || servers.length === 0}>
          sort into domains…
        </Button>
      </PageHeader>
      {servers.length === 0 ? (
        <Notice title="No MCP server is on.">Turn one on or add one under Settings → MCP servers. The tools of a server that is off are not listed.</Notice>
      ) : (
        <Cols from="l">
          <Pane bare label="Tools">
            <Panel pad>
              <Counters
                flush
                beside={
                  <>
                    <Cells cells={cells} label={`${plural(tools.length, "tool")}: ${on - writesOn} read and on, ${writesOn} write and on, ${tools.length - on} off`} />
                    <Meta><Parts>{"one cell = one tool"}{`from ${plural(nServers, "server")}`}</Parts></Meta>
                    <Legend>
                      <Status tone="ok" plain>read, on</Status>
                      <Status tone="warn" plain>write, on</Status>
                      <Status tone="off" hollow plain>off</Status>
                    </Legend>
                  </>
                }
              >
                <Counter size="sm" value={tools.length} label={`tool${tools.length === 1 ? "" : "s"}`} />
                <Counter size="sm" value={page.domains.length} label={`domain${page.domains.length === 1 ? "" : "s"}`} />
                <Counter size="sm" value={on} label="on" tone={on ? "ok" : "off"} href={mcpToolsHref({ state: "on" })} />
                <Counter size="sm" value={writes} label="write" tone={writes ? "warn" : "off"} href={mcpToolsHref({ kind: "write" })} />
              </Counters>
            </Panel>
            {page.sorting && (
              <Notice title={<Status tone="info" blink>sorting tools into domains…</Status>}>
                The page updates when it is done; until then some tools may still be without a domain.
              </Notice>
            )}
            {down.map((s) => (
              <Notice key={s.name} tone="warn">
                <Text tone="warn">
                  Server <strong>{s.name}</strong>{" "}
                  <Link href={appLogHref({ logger: "ai_server_monitor.mcp_client.toolsets", level: "warning", q: s.name })}>could not be listed</Link>{s.listed_ts ? ` ${ago(s.listed_ts)}` : ""}: {s.error}. Its tools are shown as last listed.
                </Text>
              </Notice>
            ))}
            {notice && <Notice>{notice}</Notice>}
            {error && <ErrorText>{error}</ErrorText>}
            {filtering && shown.length === 0 && (
              <Panel>
                <Empty>No tool matches.</Empty>
              </Panel>
            )}
            {entries.length > 0 && (
              <Panel>
                {/* one table for every domain and its tools: the tools of all domains read down the same columns, and a
                    closed list is a table of the domains (their counts under their names, their descriptions beside) */}
                <Table
                  stack
                  stickyHead
                  head={[
                    { label: "on", room: "4.5rem" },
                    // the tool's name and its server, the domain it is in (the move select beside the switch and the name: "move
                    // to…" whole, 8rem, and the cell's padding), then what it does: the text, which takes the rest of the row
                    { label: "tool", room: "7rem", name: true },
                    { label: "domain", room: "10rem" },
                    "what it does",
                  ]}
                >
                  {entries.map((e) =>
                    e.domain && e.all.length === 0 ? (
                      <EmptyDomain key={e.key} domain={e.domain} act={act} />
                    ) : (
                      <DomainRows
                        key={e.key}
                        title={e.domain ? e.name : "Not sorted"}
                        description={e.domain ? e.domain.description : "These tools have no domain: they are not offered to the chat or to jobs."}
                        count={e.rows}
                        total={e.all}
                        onSwitch={(to) => switchAll(e.rows, to)}
                        domain={e.domain}
                        open={isOpen(e.name)}
                        onOpenChange={(to) => toggled(e.name, to)}
                        act={act}
                      >
                        {e.rows.map((t) => <ToolRow key={t.name} tool={t} domains={page.domains} servers={servers} act={act} reason={!e.domain} />)}
                      </DomainRows>
                    ),
                  )}
                </Table>
              </Panel>
            )}
          </Pane>
        </Cols>
      )}
      {sortOpen && (
        <SortDialog
          page={page}
          onClose={() => setSortOpen(false)}
          onStart={() => { setNotice(null); setPage({ ...page, sorting: true }); }}
          onDone={(text) => { setNotice(text); void load(); }}
        />
      )}
    </>
  );
}

function toggle(set: Set<string>, key: string, open: boolean): Set<string> {
  const next = new Set(set);
  if (open) next.add(key);
  else next.delete(key);
  return next;
}

/** A domain (or the tools without one) as rows of the tools table: its heading row (the bulk buttons, its name and counts,
 *  its description and who uses it, its rename button), then its tools while it is open. */
function DomainRows({
  title, description, count, total, onSwitch, domain, open, onOpenChange, act, children,
}: {
  title: string; description: string; count: Tool[]; total: Tool[];
  onSwitch: (on: boolean) => void; domain?: Domain; open: boolean; onOpenChange: (open: boolean) => void;
  act: Act; children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const on = total.filter((t) => t.enabled).length;
  const writes = total.filter((t) => t.kind === "write").length;
  // Under a search or filter the buttons act on the tools shown; the "on" count is the domain's.
  const part = count.length !== total.length;
  return (
    <tbody>
      <Tr group>
        <Td>
          <Inline nowrap gap={1}>
            <IconButton small icon="selectAll" label={part ? "select shown" : "select all"} disabled={count.every((t) => t.enabled)} onClick={() => onSwitch(true)} />
            <IconButton small icon="deselectAll" label={part ? "deselect shown" : "deselect all"} disabled={!count.some((t) => t.enabled)} onClick={() => onSwitch(false)} />
          </Inline>
        </Td>
        <Td>
          <Stack gap={1}>
            <GroupHead open={open} onToggle={onOpenChange}>{title}</GroupHead>
            <Meta>
              <Parts>
                <Text tone={domain ? (on ? "ok" : undefined) : "warn"}>
                  {domain ? (
                    <Link href={mcpToolsHref({ domain: domain.name, state: "on" })}>
                      {part ? partsText(`${count.length} shown`, `${on} of ${total.length} on in this domain`) : `${on} of ${total.length} on`}
                    </Link>
                  ) : part ? (
                    partsText(`${count.length} shown`, `${on} of ${total.length} on in this group`)
                  ) : (
                    `${on} of ${total.length} on`
                  )}
                </Text>
                <Link href={mcpToolsHref({ domain: domain?.name, kind: "read" })}>{total.length - writes} read</Link>
                <Link href={mcpToolsHref({ domain: domain?.name, kind: "write" })}>{writes} write</Link>
              </Parts>
            </Meta>
          </Stack>
        </Td>
        <Td>
          {domain && <IconButton small icon="rename" label={`Rename or describe ${domain.name}`} onClick={() => setEditing(true)} />}
          {editing && domain && <DomainEdit domain={domain} act={act} onClose={() => setEditing(false)} />}
        </Td>
        <Td fill>
          <Stack gap={1}>
            {description && <Text block tone={domain ? undefined : "warn"}>{description}</Text>}
            {domain && domain.used_by.length > 0 && <Text block>used by <UsedBy jobs={domain.used_by} /></Text>}
          </Stack>
        </Td>
      </Tr>
      <GroupRows open={open}>{children}</GroupRows>
    </tbody>
  );
}

/** A domain without tools: its heading row alone (nothing opens). */
function EmptyDomain({ domain, act }: { domain: Domain; act: Act }) {
  const [editing, setEditing] = useState(false);
  return (
    <tbody>
      <Tr group>
        <Td />
        <Td>
          <Stack gap={1}>
            <GroupHead>{domain.name}</GroupHead>
            <Meta>no tools</Meta>
          </Stack>
        </Td>
        <Td>
          <IconButton small icon="rename" label={`Rename or describe ${domain.name}`} onClick={() => setEditing(true)} />
          {editing && <DomainEdit domain={domain} act={act} onClose={() => setEditing(false)} />}
        </Td>
        <Td fill>
          <Stack gap={1}>
            <Text block>{domain.description || "No tools in this domain."}</Text>
            {domain.used_by.length > 0 && <Text block>used by <UsedBy jobs={domain.used_by} /></Text>}
          </Stack>
        </Td>
      </Tr>
    </tbody>
  );
}

const NAME_MAX = 24;
const NAME_OK = /^[a-z0-9][a-z0-9-]*$/;

/** The app's dialog for a domain: a new one (`domain` undefined; `onCreated` gets it) or
 *  renaming / describing / deleting one. The name rule is shown and checked while typing. */
function DomainEdit({
  domain, act, onClose, onCreated,
}: {
  domain?: Domain; act: Act; onClose: () => void; onCreated?: (d: Domain) => Promise<unknown>;
}) {
  const [name, setName] = useState(domain?.name ?? "");
  const [description, setDescription] = useState(domain?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const problem = !trimmed ? null : !NAME_OK.test(trimmed) ? "Only lowercase letters, digits and hyphens; start with a letter or digit" : null;
  const valid = trimmed !== "" && problem === null && (domain !== undefined || description.trim() !== "");
  const length = `${trimmed.length} of ${NAME_MAX} characters`;
  const run = (p: Promise<unknown>) => {
    setBusy(true);
    setError(null);
    act(p).then(onClose, (e) => { setBusy(false); setError(errorText(e)); });
  };
  const save = () =>
    run(
      domain
        ? api.put(`/api/mcp/domains/${domain.id}`, { name: trimmed, description })
        : api.post<Domain>("/api/mcp/domains", { name: trimmed, description }).then((d) => onCreated?.(d)),
    );
  const [asking, setAsking] = useState(false);
  const remove = () => {
    if (domain) run(api.del(`/api/mcp/domains/${domain.id}`));
  };
  // the question stands beside the dialog, not in it: a dialog's close event reaches the dialogs it stands in (React's tree)
  return (
    <>
      <Dialog title={domain ? `Domain ${domain.name}` : "New domain"} onClose={onClose}>
          <Field
            label="name"
            help={problem ? undefined : <Parts>{"Lowercase letters, digits and hyphens"}{length}</Parts>}
            error={problem ? <Parts>{problem}{length}</Parts> : undefined}
          >
            <Input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} invalid={problem !== null} autoFocus />
          </Field>
          <Field label="description" help={domain ? undefined : "One line; the chat's model reads it to pick the domain."}>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What a person can ask about there" />
          </Field>
          {error && <ErrorText>{error}</ErrorText>}
          <DialogActions
            start={
              domain && (
                <Button variant="danger" onClick={() => setAsking(true)} disabled={busy || domain.used_by.length > 0} title={domain.used_by.length ? `Used by ${domain.used_by.map((j) => j.name).join(", ")}` : undefined}>
                  delete domain
                </Button>
              )
            }
          >
            <Button onClick={onClose}>cancel</Button>
            <Button variant="primary" onClick={save} disabled={!valid || busy}>
              {domain ? "save" : "create and move"}
            </Button>
          </DialogActions>
      </Dialog>
      {asking && domain && (
        <Confirm title={`Delete the domain ${domain.name}?`} confirm="delete" onConfirm={remove} onClose={() => setAsking(false)}>
          {domain.tools ? `Its ${domain.tools} tools are sorted again at the next listing.` : "It has no tools."}
        </Confirm>
      )}
    </>
  );
}

function ToolRow({
  tool, domains, servers, act, reason,
}: {
  tool: Tool; domains: Domain[]; servers: Page["servers"]; act: Act; reason?: boolean;
}) {
  const state = servers.find((s) => s.name === tool.server);
  const path = `/api/mcp/tools/${encodeURIComponent(tool.server)}/${encodeURIComponent(tool.tool)}`;
  const [creating, setCreating] = useState(false);
  const move = (value: string) => {
    if (value === NEW_DOMAIN) setCreating(true);
    else if (value) void act(api.patch(path, { domain_id: Number(value) })).catch(() => undefined);
  };
  return (
    <Tr off={!tool.enabled}>
      <Td>
        <Switch checked={tool.enabled} onChange={(to) => void act(api.patch(path, { enabled: to }))} label={`${tool.name} on`} title={tool.enabled ? "Turn off" : "Turn on"} />
      </Td>
      <Td>
        <Stack gap={1}>
          <Text kind="label" wrap>
            {tool.tool}
          </Text>
          <Inline gap={2}>
            <Tag tone={tool.kind === "write" ? "warn" : undefined} href={mcpToolsHref({ kind: tool.kind })}>{tool.kind}</Tag>
            <ServerRef name={tool.server} />
            {state?.error && <Status tone="crit">unreachable</Status>}
          </Inline>
        </Stack>
      </Td>
      <Td>
        <Select width="8rem" value="" onChange={(e) => move(e.target.value)} aria-label={`Move ${tool.tool} to another domain`}>
          <option value="">move to…</option>
          {domains.filter((d) => d.id !== tool.domain_id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          <option value={NEW_DOMAIN}>new domain…</option>
        </Select>
        {creating && (
          <DomainEdit act={act} onClose={() => setCreating(false)} onCreated={(d) => api.patch(path, { domain_id: d.id })} />
        )}
      </Td>
      <Td fill>
        <Clamp>{tool.description}</Clamp>
        {reason && (
          <Text block wrap tone="warn">
            {tool.sort_error ?? "Not sorted yet: it is sorted at the next listing."}
          </Text>
        )}
      </Td>
    </Tr>
  );
}

type SortResult = { sorted: number; error: string | null; unreachable: Record<string, string> };

function SortDialog({ page, onClose, onDone, onStart }: { page: Page; onClose: () => void; onDone: (text: string) => void; onStart: () => void }) {
  const [server, setServer] = useState("");
  const [mine, setMine] = useState(false);
  const byHand = page.tools.filter((t) => t.set_by === "owner" && t.domain_id != null && (!server || t.server === server)).length;
  const start = () => {
    onStart();
    onClose();
    api.post<SortResult>("/api/mcp/sort", { server: server || null, include_owner: mine }).then(
      (r) => {
        const down = Object.entries(r.unreachable).map(([s, why]) => `Server ${s} could not be listed: ${why}.`);
        const done = r.error ? `Sorting failed: ${r.error}` : `Sorted ${r.sorted} tool${r.sorted === 1 ? "" : "s"} into domains.`;
        onDone([done, ...down].join(" "));
      },
      (e) => onDone(`Sorting failed: ${errorText(e)}`),
    );
  };
  return (
    <Dialog title="Sort into domains" onClose={onClose}>
        <Text block>
          The main model sorts the tools again; domain names and descriptions you wrote stay.
        </Text>
        <Field label="servers">
          <Select value={server} onChange={(e) => setServer(e.target.value)}>
            <option value="">all enabled servers</option>
            {page.servers.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </Select>
        </Field>
        <Text block>
          {byHand === 0 ? "You placed no tool by hand." : `${byHand} tool${byHand === 1 ? "" : "s"} you placed by hand stay${byHand === 1 ? "s" : ""} where ${byHand === 1 ? "it is" : "they are"}.`}
        </Text>
        <Checkbox checked={mine} onChange={setMine} disabled={byHand === 0} label="Also re-sort the tools I placed by hand" />
        <DialogActions>
          <Button onClick={onClose}>cancel</Button>
          <Button variant="primary" onClick={start}>
            sort
          </Button>
        </DialogActions>
    </Dialog>
  );
}
