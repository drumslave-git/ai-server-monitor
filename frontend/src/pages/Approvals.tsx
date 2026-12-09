import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type ActionRecord, type ApprovalBatch, type StatusResponse } from "../api";
import { callArguments } from "../components/ApprovalCards";
import { ApprovalRef, ItemTarget, SourceRef, approvalHref, approvalsHref } from "../components/EntityRefs";
import { HostCommand } from "../components/HostCommand";
import { ago, plural, until } from "../fmt";
import { useUrlFilters } from "../route";
import {
  Actions,
  Button,
  Checkbox,
  CheckboxBlank,
  Cols,
  Column,
  Counter,
  Empty,
  ErrorText,
  Field,
  Hazard,
  Heading,
  IconButton,
  IconLink,
  Inline,
  Link,
  Meta,
  Notice,
  PageHeader,
  Pad,
  Pane,
  Parts,
  partsText,
  Row,
  Scroll,
  Select,
  Stack,
  Stamp,
  Status,
  Table,
  Td,
  Text,
  Toolbar,
  Tr,
  type Tone,
} from "../kit";
import { useStream } from "../live";
import { stampParts } from "./logs/format";
import { useNow, usePoll } from "../ui";

type Listing = { items: ActionRecord[]; total: number };

const STATUSES = ["pending", "queued", "suggested", "executed", "failed", "rejected", "expired", "dry_run"];
const SHOWN = 10;

const statusLevel = (s: string): Tone =>
  s === "executed"
    ? "ok"
    : s === "failed"
      ? "crit"
      : s === "pending" || s === "queued" || s === "deferred"
        ? "warn"
        : s === "dry_run" || s === "suggested" || s === "approved"
          ? "info"
          : "off";

const label = (s: string) => s.replace(/_/g, " ");

/** The status of an action as lamp and word; an approved one is running. */
function ActionStatus({ status, count, href }: { status: string; count?: number; href?: string }) {
  return (
    <Status tone={statusLevel(status)} blink={status === "approved"} href={href}>
      {count === undefined ? "" : `${count} `}
      {label(status)}
    </Status>
  );
}

function describe(a: ActionRecord): ReactNode {
  const result = a.result ?? {};
  if (a.status === "failed") return String(result.error ?? "failed");
  if (a.status === "rejected" || a.status === "deferred") return String(result.detail ?? a.status);
  if (a.status === "queued") return "approved; waiting for the hourly limit, it runs by itself";
  if (a.status === "dry_run") return `dry run: ${String(result.would ?? "nothing was sent")}`;
  if (a.action === "host_command" && typeof result.exit_code === "number") return <Parts>{`exit code ${result.exit_code}`}{a.reason}</Parts>;
  return a.reason ?? "";
}

type CardProps = {
  batch: ApprovalBatch;
  now: number;
  focused: boolean;
  busy: boolean;
  /** Why the last decision on this approval failed. */
  error?: string;
  onDecide: (batch: ApprovalBatch, decision: "approve" | "reject", items?: number[], rest?: boolean) => void;
  onAudit: (batch: ApprovalBatch) => void;
};

function BatchCard({ batch, now, focused, busy, error, onDecide, onAudit }: CardProps) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [all, setAll] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focused]);

  const waiting = batch.items.filter((i) => i.status === "pending");
  const waitingIds = new Set(waiting.map((i) => i.id));
  const chosen = [...selected].filter((id) => waitingIds.has(id));
  const toggle = (id: number) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const done = Object.entries(batch.counts).filter(([k]) => k !== "pending");
  // Long batches show the first items; the rest opens in place. Select all always covers every
  // pending item, shown or not.
  const visible = all ? batch.items : batch.items.slice(0, SHOWN);
  const hidden = batch.items.length - visible.length;
  const selectable = waiting.length > 1;
  const list = (
    <Column gap={2}>
      {visible.map((item) => (
        <Inline key={item.id} nowrap gap={3} align={item.status === "pending" ? "center" : "start"}>
          {selectable &&
            (item.status === "pending" ? (
              <Checkbox hideLabel label={`Select ${item.target ?? item.id}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
            ) : (
              <CheckboxBlank />
            ))}
          {/* a decided item's status is a line of its own under what it acts on, so the target keeps the card's width */}
          <Column gap={2} flex="1">
            {item.action === "host_command" ? (
              <HostCommand item={item} />
            ) : (
              <Stack>
                <Text kind="label" wrap>
                  <ItemTarget item={item} />
                </Text>
                {callArguments(item) && (
                  <Text kind="data" wrap>
                    {callArguments(item)}
                  </Text>
                )}
                {item.reason && item.status === "pending" && <Text>{item.reason}</Text>}
              </Stack>
            )}
            {item.status !== "pending" && (
              <Inline gap={2} align="baseline">
                <ActionStatus status={item.status} />
                {item.action !== "host_command" && describe(item) && <Text>{describe(item)}</Text>}
              </Inline>
            )}
          </Column>
        </Inline>
      ))}
    </Column>
  );

  return (
    <Row current={focused} column label={batch.title} ref={ref}>
        <Meta>
          <Parts>
            <Link href={approvalHref(batch.id)}>#{batch.id}</Link>
            <>from <SourceRef source={batch.source} /></>
            {`requested ${ago(batch.ts, now)}`}
            {waiting.length > 0 && `expires ${until(batch.expires_at, now)}`}
            {/* where to read about it, so it stands with what the line says of it, not among the decisions */}
            <Button variant="link" onClick={() => onAudit(batch)}>
              show in the audit log
            </Button>
          </Parts>
        </Meta>
        <Heading>{batch.title}</Heading>
        {batch.covered.length > 0 && (
          <Text block>
            Approved for the whole run: later requests of {batch.covered.join(", ")} run without asking and are listed here.
          </Text>
        )}
        {done.length > 0 && (
          <Inline gap={4}>
            {done.map(([status, n]) => (
              <ActionStatus key={status} status={status} count={n} href={approvalsHref({ batch: batch.id, status })} />
            ))}
            {batch.queued > 0 && <Text>{batch.queue_note.replace(/^, /, "")}</Text>}
          </Inline>
        )}

        {selectable && (
          <Toolbar>
            <Checkbox
              checked={chosen.length === waiting.length}
              some={chosen.length > 0}
              onChange={(checked) => setSelected(checked ? new Set(waitingIds) : new Set())}
              label={chosen.length ? `${chosen.length} of ${waiting.length} selected` : `select all ${waiting.length}`}
            />
            <Actions>
              <IconButton
                icon="approve"
                label="approve selected"
                disabled={busy || chosen.length === 0}
                onClick={() => {
                  onDecide(batch, "approve", chosen);
                  setSelected(new Set());
                }}
              />
              <IconButton
                icon="close"
                label="reject selected"
                disabled={busy || chosen.length === 0}
                onClick={() => {
                  onDecide(batch, "reject", chosen);
                  setSelected(new Set());
                }}
              />
            </Actions>
          </Toolbar>
        )}

        {all ? <Scroll max="60vh">{list}</Scroll> : list}
        {batch.items.length > SHOWN && (
          <Actions>
            <Button variant="link" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? `show only the first ${SHOWN}` : `show ${hidden} more`}
            </Button>
          </Actions>
        )}

        {/* the decisions: approve, reject, then the grant for the whole run; in tracks of one width (fill): as many on a
            line as fit, never stretched across a wide card, one a line across a phone's card */}
        {(waiting.length > 0 || batch.queued > 0) && (
          <Actions fill>
            {waiting.length > 0 && (
              <>
                <Button variant="primary" icon="approve" disabled={busy} onClick={() => onDecide(batch, "approve")}>
                  approve all{waiting.length > 1 ? ` (${waiting.length})` : ""}
                </Button>
                <Button disabled={busy} onClick={() => onDecide(batch, "reject")}>
                  reject all{waiting.length > 1 ? ` (${waiting.length})` : ""}
                </Button>
                {batch.rest.length > 0 && (
                  <Button
                    disabled={busy}
                    title={`Approves everything waiting here, and every later request of ${batch.rest.join(", ")} from the same run (a chat answer until it is finished). Each one is still recorded in the audit log.`}
                    onClick={() => onDecide(batch, "approve", undefined, true)}
                  >
                    approve for the whole run
                  </Button>
                )}
              </>
            )}
            {waiting.length === 0 && batch.queued > 0 && (
              <Button disabled={busy} onClick={() => onDecide(batch, "reject")}>
                cancel the {batch.queued} queued
              </Button>
            )}
          </Actions>
        )}
        {error && <ErrorText>{error}</ErrorText>}
    </Row>
  );
}

export function ApprovalsPage({ params = [] }: { params?: string[] }) {
  const now = useNow(30_000);
  const focusId = /^\d+$/.test(params[0] ?? "") ? Number(params[0]) : null;
  const pending = usePoll(() => api.get<{ batches: ApprovalBatch[] }>("/api/approvals"), 30_000);
  const opened = usePoll(
    () => (focusId ? api.get<ApprovalBatch>(`/api/approvals/${focusId}`) : Promise.resolve(null)),
    30_000,
  );
  // the audit log's filters are in the address (`#/approvals?batch=12&status=failed`)
  const [filters, setFilters] = useUrlFilters(["status", "action", "batch"] as const);
  const { status, action } = filters;
  const batch = /^\d+$/.test(filters.batch) ? Number(filters.batch) : null;
  const [limit, setLimit] = useState(25);
  const query = new URLSearchParams({ limit: String(limit) });
  if (status) query.set("status", status);
  if (action) query.set("action", action);
  if (batch) query.set("batch", String(batch));
  const log = usePoll(() => api.get<Listing>(`/api/actions?${query}`), 30_000, [query.toString()]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<{ batch: number; message: string } | null>(null);
  // a link to another approval while the page is open: load that one now
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => opened.reload(), [focusId]);
  const [shell, setShell] = useState<StatusResponse["change_shell"]>(null);
  useEffect(() => {
    api.get<StatusResponse>("/api/status").then((s) => setShell(s.change_shell ?? null), () => undefined);
  }, []);

  const refresh = () => {
    pending.reload();
    opened.reload();
    log.reload();
  };
  useStream(["approval", "action"], refresh);

  const decide = async (b: ApprovalBatch, decision: "approve" | "reject", items?: number[], rest?: boolean) => {
    setBusy(b.id);
    setError(null);
    try {
      await api.post(`/api/approvals/${b.id}`, { decision, ...(items ? { items } : {}), ...(rest ? { rest } : {}) });
    } catch (e) {
      setError({ batch: b.id, message: (e as Error).message }); // an ApiError's message already reads its detail (a validation list as "field: message")
    } finally {
      setBusy(null);
      refresh();
    }
  };
  const showAudit = (b: ApprovalBatch) => {
    setFilters({ batch: String(b.id), status: "", action: "" });
    setLimit(100);
    document.getElementById("audit-log")?.scrollIntoView({ behavior: "smooth" });
  };

  const batches = pending.data?.batches ?? [];
  const waitingItems = batches.reduce((n, b) => n + b.pending, 0);
  // A batch opened by link that is no longer waiting (decided, expired) is shown on top.
  const extra = opened.data && !batches.some((b) => b.id === opened.data?.id) ? opened.data : null;
  const actionNames = Array.from(new Set((log.data?.items ?? []).map((a) => a.action))).sort();

  return (
    <>
      <PageHeader
        title="Approvals and actions"
        fold="filters"
        active={(status ? 1 : 0) + (action ? 1 : 0) + (batch ? 1 : 0)}
        tools={
          <Toolbar>
            {batch && (
              <Button onClick={() => setFilters({ batch: "" })} title="Show all actions again">
                approval #{batch} · clear
              </Button>
            )}
            <Field label="status">
              <Select aria-label="Status" value={status} onChange={(e) => { setFilters({ status: e.target.value }); setLimit(25); }}>
                <option value="">all statuses</option>
                {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
              </Select>
            </Field>
            <Field label="action">
              <Select aria-label="Action" value={action} onChange={(e) => { setFilters({ action: e.target.value }); setLimit(25); }}>
                <option value="">all actions</option>
                {actionNames.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
          </Toolbar>
        }
      />
      {shell && shell.policy !== "off" && !shell.available && (
        <Notice title="Changing shell commands are not available.">
          The chat cannot ask to run them until this is fixed:
          <Text block>
            {shell.reason ?? "The host shell could not be reached."}
          </Text>
          <Text block>
            Turn them off in <a href="#/settings/approvals">Settings → Approvals</a> to hide this note.
          </Text>
        </Notice>
      )}
      <Cols from="xxl">
        {/* what waits for the owner comes first, in this order at every width: the approvals at the start of the row beside the
            audit log where the log keeps its one-line width beside them (main of 2240px), over it narrower, so what is to be
            decided is in view when the page opens and the log of what was done follows */}
        <Pane assist title="Approvals">
          {batches.length > 0 && <Hazard />}
          <Pad>
            <Counter
              value={pending.data ? batches.length : "—"}
              tone={batches.length ? "warn" : "off"}
              size="sm"
              plain
              href={batches.length ? approvalsHref({ status: "pending" }) : undefined}
              title="Waiting for you"
              label={
                batches.length
                  ? partsText(plural(batches.length, "approval"), plural(waitingItems, "item"))
                  : ""
              }
            />
          </Pad>
          {(pending.error ?? opened.error) && (
            <Row>
              <ErrorText>{pending.error ?? opened.error}</ErrorText>
            </Row>
          )}
          {extra && (
            <>
              <Row>
                <Heading>{`Approval #${extra.id}`}</Heading>
                <IconLink small icon="close" label="close" hint="Close" href="#/approvals" />
              </Row>
              <BatchCard batch={extra} now={now} focused={false} busy={busy === extra.id} error={error?.batch === extra.id ? error.message : undefined} onDecide={decide} onAudit={showAudit} />
            </>
          )}
          {pending.data && batches.length === 0 ? (
            <Empty>Nothing is waiting. Actions set to “approve” in Settings appear here.</Empty>
          ) : (
            batches.map((b) => (
              <BatchCard
                key={b.id}
                batch={b}
                now={now}
                focused={b.id === focusId}
                busy={busy === b.id}
                error={error?.batch === b.id ? error.message : undefined}
                onDecide={decide}
                onAudit={showAudit}
              />
            ))
          )}
        </Pane>

        <Pane id="audit-log" label="Audit log" title="Audit log">
            {log.error && (
              <Row column>
                <ErrorText>{log.error}</ErrorText>
              </Row>
            )}
            {log.data && log.data.items.length === 0 ? (
              <Empty>No actions recorded{status || action || batch ? " for this filter" : ""}.</Empty>
            ) : (
              <Table
                stack
                head={[
                  // a log's order: the time, where it came from, which approval and who decided it, its state, the action and what it
                  // acted on, then what came of it: the text, which takes the rest of the row. The facts that go together share a
                  // column (as "schedule · next run" does on Jobs), so that from 640px up the facts stand in columns of a tablet's width.
                  { label: "time", role: "time" },
                  { label: "source", role: "source" },
                  { label: "approval · decided by", head: <Parts>{"approval"}{"decided by"}</Parts> },
                  { label: "status", role: "status" },
                  // the action and what it acted on ("notify · server · tool") take a line of their own in a stacked row: beside
                  // another fact they break into short lines
                  { label: "action · target", head: <Parts>{"action"}{"target"}</Parts>, room: "14rem", line: true },
                  { label: "detail" },
                ]}
              >
                <tbody>
                  {(log.data?.items ?? []).map((a) => (
                    <Tr key={a.id}>
                      <Td nowrap>
                        <Stamp {...stampParts(a.ts)} />
                      </Td>
                      <Td>
                        <Text kind="data">
                          <SourceRef source={a.source} />
                        </Text>
                      </Td>
                      <Td>
                        {/* nothing at all where neither is known: a stacked row then leaves the cell out, not its name over nothing */}
                        {(a.batch_id || a.decided_by) && (
                          <Parts>
                            {a.batch_id && <ApprovalRef batch={a.batch_id} />}
                            {a.decided_by && <Meta>{a.decided_by}</Meta>}
                          </Parts>
                        )}
                      </Td>
                      <Td>
                        <ActionStatus status={a.status} href={approvalsHref({ status: a.status })} />
                      </Td>
                      <Td>
                        <Text kind="data">
                          <Parts>
                            <Link href={approvalsHref({ action: a.action })}>{a.action}</Link>
                            {a.target || (typeof a.args?.server === "string" && typeof a.args?.tool === "string") ? <ItemTarget item={a} /> : null}
                          </Parts>
                        </Text>
                      </Td>
                      <Td fill>{describe(a) && <Text>{describe(a)}</Text>}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
            {log.data && log.data.total > log.data.items.length && (
              <Row>
                <Button variant="link" onClick={() => setLimit(limit + 25)}>
                  show more ({log.data.total - log.data.items.length} older)
                </Button>
              </Row>
            )}
        </Pane>
      </Cols>
    </>
  );
}
