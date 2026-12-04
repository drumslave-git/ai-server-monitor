// The difference between two versions of a script (the editor's and an AI draft, the check's and a proposal, the check's and the gallery's).
import { CodeEditor, Column, DiffView, Meta } from "../kit";

/** Old against new, read-only. An empty `before` is a new script: it is shown as it is. */
export function ScriptDiff({ before, after }: { before: string; after: string }) {
  if (!before.trim())
    return (
      <Column gap={1}>
        <Meta>New script</Meta>
        <CodeEditor value={after} label="New script" readOnly minHeight="4rem" />
      </Column>
    );
  if (before === after) return <Meta>The script is unchanged.</Meta>;
  return <DiffView before={before} after={after} labels={["Script before", "Script after"]} />;
}
