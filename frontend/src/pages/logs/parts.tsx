// Compositions of kit parts that the log views share.
import type { ReactNode } from "react";
import { OwnerRef } from "../../components/EntityRefs";
import { Link, PageHeader, Parts, Status, Tabs } from "../../kit";

/** Which calls a list shows when it was opened from a chat or a job run. */
export type CallsLink = { kind: string; id: string; turn?: string };

/** The head of the Logs page: the tabs, and the filters of the open log under them (folded on a phone). */
export function LogsHead({ tab, link, tools, active }: { tab: "llm" | "app"; link?: CallsLink | null; tools: ReactNode; active?: number }) {
  return (
    <PageHeader
      title="Logs"
      note={
        link ? (
          <Parts>
            <>
              Calls belonging to <OwnerRef kind={link.kind} id={link.id} />
            </>
            <Link href="#/logs/llm">show all</Link>
          </Parts>
        ) : undefined
      }
      tools={tools}
      fold="filters"
      active={active}
    >
      <Tabs
        label="Log type"
        value={tab}
        tabs={[
          { key: "llm", label: "LLM calls", href: "#/logs/llm" },
          { key: "app", label: "App log", href: "#/logs/app" },
        ]}
      />
    </PageHeader>
  );
}

/** The state of one LLM call: OK, failed or cancelled. */
export function CallStatus({ status, href }: { status: string; href?: string }) {
  if (status === "ok")
    return (
      <Status tone="ok" href={href}>
        OK
      </Status>
    );
  if (status === "cancelled")
    return (
      <Status tone="off" href={href}>
        cancelled
      </Status>
    );
  return (
    <Status tone="crit" href={href}>
      failed
    </Status>
  );
}
