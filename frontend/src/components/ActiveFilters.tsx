// The filters a list was opened with that have no control of their own (a model, a day, a group): each is shown as a
// chip with the way to take it away, so a link into a filtered list can always be undone from the page.
import { Chip, Field } from "../kit";

export type ActiveFilter = { label: string; value: string; onClear: () => void };

/** Put it in the page head's Toolbar, beside the controls of the list. Nothing is drawn while no filter is set. */
export function ActiveFilters({ items }: { items: ActiveFilter[] }) {
  return (
    <>
      {items.map((item) => (
        <Field key={item.label} label={item.label} group>
          <Chip label={`Clear the ${item.label} filter`} onRemove={item.onClear}>
            {item.value}
          </Chip>
        </Field>
      ))}
    </>
  );
}
