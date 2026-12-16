// What the Settings tests share: removing an entry of a list asks first (the dialog's "remove" answers it).
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/** Clicks an entry's remove button and answers the question it asks. */
export async function removeEntry(user: UserEvent, button: HTMLElement) {
  await user.click(button);
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "remove" }));
}
