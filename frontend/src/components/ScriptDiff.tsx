// Lane F1 fills this in: the difference between two versions of a script.
export function ScriptDiff({ before, after }: { before: string; after: string }) {
  return (
    <>
      <pre>{before}</pre>
      <pre>{after}</pre>
    </>
  );
}
