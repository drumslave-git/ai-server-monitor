// The gallery: example checks (and a summary) the app ships. "Add" copies one into the jobs; the copy opens.
import { useState, type ReactNode } from "react";
import { api } from "../../api";
import { JobRef } from "../../components/EntityRefs";
import { errorText, exampleSummary, firstLine, NOTIFY_WORD, scheduleWord, scriptSettingsHref, type Example, type Job } from "../../jobs";
import { Card, Column, Empty, ErrorText, IconButton, KeyValue, Link, Meta, Overview, PageHeader, Pane, Panes, Parts, Status, Table, Td, Text, Tr, EntityList } from "../../kit";
import { CodeEditor } from "../../kit/editor";
import { useUrlFilters } from "../../route";
import { usePoll } from "../../ui";

export function GalleryPage() {
  const [filters] = useUrlFilters(["example"] as const);
  const examples = usePoll(() => api.get<Example[]>("/api/examples"), 300_000);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  const add = (example: Example) => {
    setAdding(example.slug);
    setError(null);
    api.post<Job>(`/api/examples/${encodeURIComponent(example.slug)}/add`, {}).then(
      (copy) => {
        location.hash = `#/jobs/${encodeURIComponent(copy.slug)}`;
      },
      (e) => {
        setAdding(null);
        setError(errorText(e));
      },
    );
  };

  const items = examples.data ?? [];
  return (
    <>
      <PageHeader title="Gallery" back={{ label: "jobs", href: "#/jobs" }} note="Examples of checks that come with the app. Add copies one into your checks, where you can change it; the gallery keeps the original." />
      {error && <ErrorText>{error}</ErrorText>}
      {examples.error && !examples.data && <ErrorText>Backend unreachable: {examples.error}</ErrorText>}
      {!examples.data ? (
        !examples.error && <Meta>Loading…</Meta>
      ) : items.length === 0 ? (
        <Empty>The gallery is empty.</Empty>
      ) : (
        // a catalogue of closed cards: as many columns as fit (the Overview), an open one takes the whole row
        <Panes>
          <Pane bare label="Examples">
            <Overview label="Examples">
              {items.map((x) => (
                <ExampleCard key={x.slug} example={x} focus={filters.example === x.slug} busy={adding === x.slug} onAdd={() => add(x)} />
              ))}
            </Overview>
          </Pane>
        </Panes>
      )}
    </>
  );
}

function ExampleCard({ example: x, focus, busy, onAdd }: { example: Example; focus: boolean; busy: boolean; onAdd: () => void }) {
  const what = x.kind === "check" ? exampleSummary(x.text) : firstLine(x.text);
  return (
    <Card
      title={x.name}
      focus={focus}
      keepMeta
      meta={<Parts>{x.kind}{scheduleWord(x)}</Parts>}
      status={
        x.copies.length > 0 ? (
          <Status tone="ok" plain>
            added {x.copies.length > 1 ? `${x.copies.length} times` : "once"}
          </Status>
        ) : (
          <Status tone="off" plain hollow>
            not added
          </Status>
        )
      }
      aside={<IconButton small icon="add" label={`add ${x.name}`} hint="Add a copy to your checks" disabled={busy} onClick={onAdd} />}
    >
      <Column gap={3}>
        {what && <Text block>{what}</Text>}
        <KeyValue
          items={[
            ["schedule", scheduleWord(x)],
            ["notify", NOTIFY_WORD[x.notify]],
            ...(x.copies.length > 0 ? [["copies", <EntityList key="c" items={x.copies.map((c) => <JobRef key={c} slug={c} />)} />] as [string, ReactNode]] : []),
            ...(x.kind === "summary" ? [["checks", x.members.join(", ") || "—"] as [string, ReactNode]] : []),
          ]}
        />
        {x.params.length > 0 && (
          <Table dense head={["param", "default", "what it does"]}>
            <tbody>
              {x.params.map((p) => (
                <Tr key={p.name}>
                  <Td nowrap>{p.name}</Td>
                  <Td nowrap>{p.default || "—"}</Td>
                  <Td wrap>{p.description}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
        {x.secrets.length > 0 && (
          <Text dim block>
            Needs {x.secrets.map((s) => s.name).join(", ")}, kept in <Link href={scriptSettingsHref}>Settings → Scripts</Link>.
          </Text>
        )}
        {x.kind === "check" && <CodeEditor value={x.text} label={`Script of ${x.name}`} readOnly minHeight="6rem" maxHeight="20rem" />}
        {x.note && <Text dim block>Note for the LLM: {x.note}</Text>}
      </Column>
    </Card>
  );
}
