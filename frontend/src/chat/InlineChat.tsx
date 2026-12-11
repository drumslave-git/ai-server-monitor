// A chat embedded in a page: Write with AI on a check, Fix with AI on a failed run. It is the same conversation as in Chat, which
// lists it: the thread scrolls in its own box, the box under it asks the model more, a link opens the conversation in Chat.
import { useMemo, useState } from "react";
import { Column, Composer, ErrorText, IconButton, Inline, Link, Meta, Scroll } from "../kit";
import type { Conversation } from "./conversation";
import { submitOnEnter, ThreadTurns, type ScriptAction } from "./thread";

/** A file the page sends with the next message (a check's page: the script in its editor when the owner changed it), and what
 *  the page does once the server took it. */
export type InlineAttachment = { file: File; sent: () => void };

export function InlineChat({
  conversation: c,
  script,
  attach,
  placeholder,
}: {
  conversation: Conversation;
  /** The button under a tested script (a failed run's page: open it in the check's editor). */
  script?: ScriptAction;
  /** Asked at each send: a file to send with the message, or none. */
  attach?: () => InlineAttachment | null;
  placeholder: string;
}) {
  const [draft, setDraft] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const end = useMemo(() => [c.turns, c.resuming], [c.turns, c.resuming]);
  const send = () => {
    const message = draft.trim();
    if (!message || c.busy || c.resuming) return;
    setDraft("");
    setRefusal(null);
    const extra = attach?.();
    if (!extra) return void c.ask(message);
    void c.askWithFiles(message, [{ key: extra.file.name, file: extra.file, image: false, url: null }], {
      accepted: extra.sent,
      refused: (detail) => {
        setRefusal(detail);
        setDraft(message);
      },
    });
  };
  // the conversation fills its pane: the pane beside the script is a share of the row already (a prose measure in it left the
  // composer short of the pane's edge), and stacked under the script it is never wider than the tablet. Beside the script it
  // is as tall as its messages up to the window's height, then scrolls in what its column leaves with the composer at the
  // foot (Scroll fill); stacked it stays within its limit
  return (
    <Column gap={3}>
      <Scroll max="min(36rem, 65vh)" fill endOn={end} label="Conversation">
        {/* the messages a panel's gap apart, as in Chat's thread (its Pad): a name chip never touches the message above it */}
        <Column gap={4}>
          <ThreadTurns conversation={c} script={script} />
        </Column>
      </Scroll>
      {refusal && <ErrorText>{refusal}</ErrorText>}
      <Composer
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        actions={
          c.busy ? (
            <IconButton small icon="stop" label="stop" onClick={c.stop} />
          ) : (
            <IconButton small type="submit" variant="primary" icon="send" label="send" disabled={!draft.trim() || c.resuming} hint={c.resuming ? "The model is still answering after the decision" : undefined} />
          )
        }
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={submitOnEnter}
        aria-label="Message"
      />
      <Inline gap={2} align="center">
        <Meta>
          {c.current ? (
            <>
              Listed in Chat: <Link href={`#/chat/${c.current}`}>open it there</Link>.
            </>
          ) : (
            "Listed in Chat once it starts."
          )}
        </Meta>
        <IconButton small icon="add" label="new conversation" hint="Close this conversation here (it stays in Chat) and start another" disabled={c.busy || c.resuming} onClick={c.clear} />
      </Inline>
    </Column>
  );
}
