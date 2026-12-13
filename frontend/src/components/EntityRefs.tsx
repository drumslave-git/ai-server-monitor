// Where one thing names another, as links. The addresses are the ones the pages already have; each helper
// is the kit's EntityLink with the address and the words of that kind, so every page names the same thing
// the same way. A source that is no entity of its own (the scheduler, an action, a Telegram chat) stays text.
import type { ReactNode } from "react";
import { MODEL_WORD } from "../jobs";
import { EntityLink, EntityTail, Link } from "../kit";
import { withQuery } from "../route";

export const chatHref = (id: string) => `#/chat/${encodeURIComponent(id)}`;
export const jobHref = (slug: string) => `#/jobs/${encodeURIComponent(slug)}`;
export const runHref = (slug: string, id: number | string) => `#/jobs/${encodeURIComponent(slug)}/runs/${id}`;
export const approvalHref = (batch: number | string) => `#/approvals/${batch}`;
export const serverHref = (name: string) => `#/settings/mcp/${encodeURIComponent(name)}`;
const enc = encodeURIComponent;
type Filters = Record<string, string | number | null | undefined>;
/** The lists, filtered: a count or a word that names a state opens the list of what is in it. */
export const jobsHref = (filters: Filters = {}) => withQuery("#/jobs", filters);
export const jobRunsHref = (slug: string, filters: Filters) => withQuery(jobHref(slug), filters);
export const runFindingsHref = (slug: string, id: number | string, severity: string) => withQuery(runHref(slug, id), { severity });
export const jobEditHref = (slug: string) => `#/jobs/${enc(slug)}/edit`;
export const approvalsHref = (filters: Filters = {}) => withQuery("#/approvals", filters);
export const proposalHref = (id: number | string) => `#/proposals/${id}`;
export const proposalsHref = (filters: Filters = {}) => withQuery("#/proposals", filters);
export const llmCallsHref = (filters: Filters = {}) => withQuery("#/logs/llm", filters);
/** The calls of one job (or chat), as the Logs page opens them; a turn opens that turn. */
export const callsOfHref = (kind: "job" | "chat", id: string, turn?: number | string) => `#/logs/llm/for/${kind}/${enc(id)}${turn === undefined ? "" : `/${turn}`}`;
export const appLogHref = (filters: Filters = {}) => withQuery("#/logs/app", filters);
export const mcpToolsHref = (filters: Filters = {}) => withQuery("#/mcp", filters);
export const callHref = (id: number | string) => `#/logs/llm/${id}`;

/** A chat session, by the start of its id. */
export function ChatRef({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <EntityLink kind="chat" mono href={chatHref(id)}>
      {children ?? `chat ${id.slice(0, 8)}`}
    </EntityLink>
  );
}

/** A job or summary, by its name (or its slug when no name is at hand). */
export function JobRef({ slug, name, summary }: { slug: string; name?: string; summary?: boolean }) {
  return (
    <EntityLink kind={summary ? "summary" : "job"} href={jobHref(slug)}>
      {name ?? slug}
    </EntityLink>
  );
}

/** A rule, by its name (or its number when no name is at hand). */
export function RuleRef({ id, name }: { id: number; name?: string }) {
  return (
    <EntityLink kind="rule" href={`#/rules/${id}`}>
      {name ?? `rule #${id}`}
    </EntityLink>
  );
}

/** One run of a job. */
export function RunRef({ slug, id, children }: { slug: string; id: number; children: ReactNode }) {
  return (
    <EntityLink kind="run" href={runHref(slug, id)}>
      {children}
    </EntityLink>
  );
}

/** An approval, by its number. */
export function ApprovalRef({ batch }: { batch: number }) {
  return (
    <EntityLink kind="approval" href={approvalHref(batch)}>
      approval #{batch}
    </EntityLink>
  );
}

/** A proposal of the model, by its number. */
export function ProposalRef({ id }: { id: number | string }) {
  return (
    <EntityLink kind="proposal" href={proposalHref(id)}>
      proposal #{id}
    </EntityLink>
  );
}

/** An MCP server, by its name; the link opens its card in Settings. */
export function ServerRef({ name }: { name: string }) {
  return (
    <EntityLink kind="server" mono href={serverHref(name)}>
      {name}
    </EntityLink>
  );
}

/** What an approval or an action says it came from: `chat:<id>`, `user:run-button:<id>` (a chat's run
 *  button), `job:<slug>` and `rule:<id>` open the chat, the job or the rule; anything else is shown as it is. */
export function SourceRef({ source }: { source: string }) {
  const chat = /^(?:chat|user:run-button):(.+)$/.exec(source);
  if (chat) return <ChatRef id={chat[1]} />;
  const job = /^job:(.+)$/.exec(source);
  if (job) return <JobRef slug={job[1]} />;
  const rule = /^rule:(\d+)$/.exec(source);
  if (rule) return <RuleRef id={Number(rule[1])} />;
  return <>{source}</>;
}

/** What an action item acts on: a call of an MCP server's tool names the server as a link ("server · tool");
 *  any other item shows its target as it is. */
export function ItemTarget({ item }: { item: { target: string | null; args: Record<string, unknown> | null } }) {
  const { server, tool } = item.args ?? {};
  if (typeof server !== "string" || typeof tool !== "string") return <>{item.target}</>;
  return <EntityTail link={<ServerRef name={server} />}> · {tool}</EntityTail>;
}

/** A tool as the model names it: an MCP tool is `server__tool` and shows as "server · tool" with the server
 *  as a link; any other tool shows its name. */
export function ToolName({ name }: { name: string }) {
  const i = name.indexOf("__");
  if (i <= 0) return <>{name}</>;
  return (
    <EntityTail link={<ServerRef name={name.slice(0, i)} />}>
      {" · "}
      <Link href={mcpToolsHref({ tool: name })}>{name.slice(i + 2)}</Link>
    </EntityTail>
  );
}

/** What an LLM call belongs to (its link kind, id and step): a chat or a job opens that chat or job. The kinds of
 *  removed features in old rows have nothing to open and say "Earlier feature". */
export function OwnerRef({ kind, id, step }: { kind: string; id: string | null; step?: number | null }) {
  const stepText = step ? ` · step ${step}` : "";
  if (kind === "chat" && id) return <ChatRef id={id}>{`chat ${id.slice(0, 8)}${stepText}`}</ChatRef>;
  if (kind === "job" && id)
    return (
      <EntityLink kind="job" href={jobHref(id)}>
        {`job ${id}${stepText}`}
      </EntityLink>
    );
  return <>{kind === "chat" || kind === "job" ? `${kind} ${id ?? ""}${stepText}` : "Earlier feature"}</>;
}

/** The model a job runs on ("main model", "worker model"): opens that model's settings. */
export function ModelRef({ model }: { model: "main" | "worker" }) {
  return (
    <EntityLink kind={model === "main" ? "model" : "worker"} href={`#/settings/${model === "main" ? "llm" : "worker"}`}>
      {MODEL_WORD[model]} model
    </EntityLink>
  );
}
