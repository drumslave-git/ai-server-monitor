// A chat embedded in a page: Write with AI on a check, Fix with AI on a failed run. It is the same conversation as in Chat, which
// lists it: the thread scrolls in its own box, the box under it asks the model more, a link opens the conversation in Chat.
import { useState } from "react";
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
  const send = () => {
    const message = draft.trim();
    if (!message || c.busy) return;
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
  // a conversation reads at the prose measure wherever it stands (stacked under the script it would run across the page)
  return (
    <Column gap={3} measure="prose">
      <Scroll max="min(36rem, 65vh)" endOn={c.turns} label="Conversation">
        <ThreadTurns conversation={c} script={script} />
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
            <IconButton small type="submit" variant="primary" icon="send" label="send" disabled={!draft.trim()} />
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
        <IconButton small icon="add" label="new conversation" hint="Close this conversation here (it stays in Chat) and start another" disabled={c.busy} onClick={c.clear} />
      </Inline>
    </Column>
  );
}
