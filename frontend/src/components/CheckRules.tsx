// The rules of one check, on its page: what each tests and does, its last firing, and the way to add one. The Rules page
// itself is loaded only when it is opened; this panel stands on every check's page, so it lives here.
import { api, type Schemas } from "../api";
import { plural } from "../fmt";
import { Empty, ErrorText, Link, LinkButton, Panel } from "../kit";
import { useStream } from "../live";
import { newRuleHref, rulesHref } from "../rules";
import { usePoll } from "../ui";
import { RuleTable } from "./RuleTable";

export function CheckRules({ slug }: { slug: string }) {
  const rules = usePoll(() => api.get<Schemas["RuleList"]>(`/api/rules?${new URLSearchParams({ check: slug })}`), 60_000, [slug]);
  useStream(["rule"], (e) => {
    if (e.data.check_slug === slug) rules.reload();
  });
  const items = rules.data?.rules ?? [];
  return (
    <Panel
      title="Rules"
      meta={rules.data ? <Link href={rulesHref({ check: slug })}>{plural(items.length, "rule")}</Link> : undefined}
      aside={
        <LinkButton icon="add" href={newRuleHref(slug)}>
          add rule
        </LinkButton>
      }
    >
      {rules.error && !rules.data && <ErrorText>{rules.error}</ErrorText>}
      {rules.data && items.length === 0 ? (
        <Empty>No rules. A rule acts on this check&apos;s runs at once: a Telegram message, a host command, an MCP call, or pausing the LLM.</Empty>
      ) : (
        <RuleTable rules={items} firingsHref={(r) => rulesHref({ check: slug, rule: r.id })} dense />
      )}
    </Panel>
  );
}
