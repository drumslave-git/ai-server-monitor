// The gallery: example checks (and a summary) the app ships, a table of records. A row chosen (`?example=`) shows that example
// beside the table (under it below L). "Add" copies one into the jobs; the copy opens.
import { useState, type ReactNode } from "react";
import { api } from "../../api";
import { JobRef } from "../../components/EntityRefs";
import { plural } from "../../fmt";
import { errorText, exampleSummary, firstLine, galleryHref, NOTIFY_WORD, scheduleWord, scriptSettingsHref, type Example, type Job } from "../../jobs";
import { Cols, Column, Empty, ErrorText, IconButton, KeyValue, Link, Meta, PageHeader, Pad, Pane, Panel, Parts, Stack, Status, Table, Td, Text, TitleLink, Tr, EntityList, type TableColumn } from "../../kit";
import { CodeEditor } from "../../kit/editor";
import { useUrlFilters } from "../../route";
import { usePoll } from "../../ui";

/** The columns of the table, in the order of every list: the name, the values, the text column (what the example does, it
 *  takes the rest of the row), the button. */
const COLUMNS: TableColumn[] = [
  { label: "example", role: "source", room: "14rem", line: true },
  "kind",
  { label: "schedule", line: true },
  // the room the jobs list gives it: "on warning, critical or error" in two lines, not a word a line
  { label: "notify", room: "10rem" },
  "added",
  // add stands beside whether it was added, before what it does (the text that takes the rest of the row), never past it
  { label: "", room: "4.5rem" },
  "what it does",
];

/** What an example does: a check says it in its script's first comment, a summary in the first line of its prompt. */
const whatItDoes = (x: Example) => (x.kind === "check" ? exampleSummary(x.text) : firstLine(x.text));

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
  const open = items.find((x) => x.slug === filters.example) ?? null;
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
        // the examples are a table of records; the chosen one stands beside it (the assist column), under it below L
        <Cols from="l">
          <Pane bare label="Examples">
            <Panel title="Examples" meta={plural(items.length, "example")}>
              <Table stack stickyHead head={COLUMNS}>
                <tbody>
                  {items.map((x) => (
                    <Tr key={x.slug} selected={x.slug === open?.slug}>
                      <Td>
                        <TitleLink href={galleryHref(x.slug)}>{x.name}</TitleLink>
                      </Td>
                      <Td>{x.kind}</Td>
                      <Td>{scheduleWord(x)}</Td>
                      <Td>{NOTIFY_WORD[x.notify]}</Td>
                      <Td>
                        <Added example={x} />
                      </Td>
                      <Td>
                        <IconButton small icon="add" label={`add ${x.name}`} hint="Add a copy to your checks" disabled={adding === x.slug} onClick={() => add(x)} />
                      </Td>
                      <Td fill>{whatItDoes(x) || "—"}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </Panel>
          </Pane>
          {open && <ExampleView example={open} />}
        </Cols>
      )}
    </>
  );
}

/** Whether the example was added, and the copies as links. */
function Added({ example: x }: { example: Example }) {
  if (x.copies.length === 0)
    return (
      <Status tone="off" plain hollow>
        not added
      </Status>
    );
  return (
    <Stack>
      <Status tone="ok" plain>
        added {x.copies.length > 1 ? `${x.copies.length} times` : "once"}
      </Status>
      <Meta>
        <EntityList items={x.copies.map((c) => <JobRef key={c} slug={c} />)} />
      </Meta>
    </Stack>
  );
}

/** The chosen example: what a row does not say, its script (read-only), the params, the secrets, the note for the LLM. */
function ExampleView({ example: x }: { example: Example }) {
  const facts: [ReactNode, ReactNode][] = [];
  if (x.kind === "summary") facts.push(["checks", x.members.join(", ") || "—"]);
  return (
    <Pane assist label={`Example ${x.name}`} title={x.name} meta={<Parts>{x.kind}{scheduleWord(x)}</Parts>} resetOn={x.slug}>
      <Pad>
        <Column gap={3}>
          {facts.length > 0 && <KeyValue items={facts} />}
          {x.secrets.length > 0 && (
            <Text block>
              Needs {x.secrets.map((s) => s.name).join(", ")}, kept in <Link href={scriptSettingsHref}>Settings → Scripts</Link>.
            </Text>
          )}
          {x.note && <Text block>Note for the LLM: {x.note}</Text>}
        </Column>
      </Pad>
      {x.params.length > 0 && (
        <Table stack dense head={[{ label: "param", name: true }, "default", "what it does"]}>
          <tbody>
            {x.params.map((p) => (
              <Tr key={p.name}>
                <Td>{p.name}</Td>
                <Td>{p.default || "—"}</Td>
                <Td fill>{p.description}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {x.kind === "check" && (
        <Pad>
          <CodeEditor value={x.text} label={`Script of ${x.name}`} readOnly minHeight="6rem" />
        </Pad>
      )}
    </Pane>
  );
}
