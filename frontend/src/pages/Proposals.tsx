import { api, type Schemas } from "../api";
import { ActiveFilters } from "../components/ActiveFilters";
import { ProposalCard, STATUS_WORDS, useDecide } from "../components/Proposals";
import { proposalsHref } from "../components/EntityRefs";
import { Cards, Cols, Empty, ErrorText, Field, Link, PageHeader, Pane, Select, Text, Toolbar } from "../kit";
import { useStream } from "../live";
import { useUrlFilters } from "../route";
import { useNow, usePoll } from "../ui";

type Proposal = Schemas["Proposal"];

/* What the model proposes and the owner decides. A proposal is a card: what it is in its head; why, what would change, the
   model's test run, the facts and the two decisions in its body, the change beside the rest where the card has the room
   for both. The cards stand under each other as wide as the page (a waiting one is open, and its two versions of a
   script read side by side).
     #/proposals                       the ones that wait (the filter: pending, approved, rejected, failed, all)
     #/proposals?status=all&check=x    every proposal about the check x
     #/proposals/<id>                  one proposal */

const STATUSES = ["pending", "approved", "rejected", "failed", "all"] as const;

export function ProposalsPage({ params = [] }: { params?: string[] }) {
  const now = useNow(30_000);
  const id = /^\d+$/.test(params[0] ?? "") ? Number(params[0]) : null;
  const [filters, setFilters] = useUrlFilters(["status", "check"] as const);
  const status = (STATUSES as readonly string[]).includes(filters.status) ? filters.status : "pending";
  const query = status === "all" ? "" : `?status=${status}`;
  const list = usePoll(() => (id === null ? api.get<{ proposals: Proposal[] }>(`/api/proposals${query}`) : Promise.resolve(null)), 30_000, [query, id]);
  const one = usePoll(() => (id === null ? Promise.resolve(null) : api.get<Proposal>(`/api/proposals/${id}`)), 30_000, [id]);
  const refresh = () => {
    list.reload();
    one.reload();
  };
  useStream(["proposal"], refresh);
  const { busy, errors, decide } = useDecide(refresh);

  const card = (p: Proposal) => (
    <ProposalCard key={p.id} proposal={p} now={now} alone={id !== null} defaultOpen={p.status === "pending" || id !== null} busy={busy === p.id} error={errors[p.id]} onDecide={(pid, d) => void decide(pid, d)} />
  );

  if (id !== null) {
    return (
      <>
        <PageHeader title={`Proposal #${id}`} back={{ label: "all proposals", href: "#/proposals" }} />
        <Cols from="xl">
          <Pane bare label="Proposal">
            {one.error && <ErrorText>{one.error}</ErrorText>}
            {one.data ? <Cards>{card(one.data)}</Cards> : !one.error && <Text>Loading…</Text>}
          </Pane>
        </Cols>
      </>
    );
  }

  const all = list.data?.proposals ?? [];
  const mine = filters.check ? all.filter((p) => p.job_slug === filters.check) : all;
  // the ones that wait come first, each group newest first (as the server lists them)
  const shown = [...mine.filter((p) => p.status === "pending"), ...mine.filter((p) => p.status !== "pending")];
  const toolbar = (
    <Toolbar>
      <Field label="status">
        <Select value={status} onChange={(e) => setFilters({ status: e.target.value === "pending" ? "" : e.target.value })} aria-label="Status">
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === "all" ? "all" : STATUS_WORDS[s]}
            </option>
          ))}
        </Select>
      </Field>
      <ActiveFilters items={filters.check ? [{ label: "check", value: filters.check, onClear: () => setFilters({ check: "" }) }] : []} />
    </Toolbar>
  );

  return (
    <>
      <PageHeader title="Proposals" tools={toolbar} fold="filters" active={(filters.status ? 1 : 0) + (filters.check ? 1 : 0)} />
      <Cols from="xl">
        <Pane bare label="Proposals">
          {list.error && <ErrorText>{list.error}</ErrorText>}
          {!list.data && !list.error && <Text>Loading…</Text>}
          {list.data && shown.length === 0 && (
            <Empty>
              {status === "pending" && !filters.check ? (
                "Nothing waits for you. The model proposes a better script, a new check, another schedule or switching a check off; it shows here and in Telegram."
              ) : (
                <>
                  No {status === "all" ? "" : `${status} `}proposals{filters.check ? ` about ${filters.check}` : ""}.{" "}
                  {status !== "all" && <Link href={proposalsHref({ status: "all", check: filters.check })}>Show every status</Link>}
                </>
              )}
            </Empty>
          )}
          {shown.length > 0 && <Cards>{shown.map(card)}</Cards>}
        </Pane>
      </Cols>
    </>
  );
}
