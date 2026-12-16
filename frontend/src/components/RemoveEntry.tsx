import { useState } from "react";
import { Confirm, IconButton, Text } from "../kit";

/* The one way an entry is removed from a form or a list. An entry is NAMED when the owner typed or picked a name, or text,
   into it (a server, a model, a header, an optional group): its removal asks first, in the kit's Confirm, since the entry
   takes what it holds with it. An entry with nothing typed into it (a line just added, still blank) has no name: `name`
   is left out and it is removed at once. */

/** The remove button of an entry: it asks first (naming the entry) when the entry has a `name`; without one it removes at
 *  once. The form still holds the old values until it is saved, so discard brings a removed entry back. */
export function RemoveEntry({ name, label, small, toEnd, onRemove }: { name?: string; label: string; small?: boolean; toEnd?: boolean; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <IconButton small={small} toEnd={toEnd} icon="remove" label={label} onClick={name ? () => setAsking(true) : onRemove} />
      {asking && (
        <Confirm title={`Remove ${name}?`} confirm="remove" onConfirm={onRemove} onClose={() => setAsking(false)}>
          <Text block>It goes with all its settings. It is gone for good once the form is saved; discard brings it back until then.</Text>
        </Confirm>
      )}
    </>
  );
}
