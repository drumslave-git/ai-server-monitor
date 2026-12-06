// A chat embedded in a page: Write with AI on a check, Fix with AI on a failed run. It is the same conversation as in Chat, which
// lists it: the thread scrolls in its own box, the box under it asks the model more, a link opens the conversation in Chat.
import { useState } from "react";
import { Column, Composer, IconButton, Inline, Link, Meta, Scroll } from "../kit";
import type { Conversation } from "./conversation";
import { submitOnEnter, ThreadTurns, type ScriptAction } from "./thread";

export function InlineChat({ conversation: c, script, placeholder }: { conversation: Conversation; script: ScriptAction; placeholder: string }) {
  const [draft, setDraft] = useState("");
  const send = () => {
    const message = draft.trim();
    if (!message || c.busy) return;
    setDraft("");
    void c.ask(message);
  };
  return (
    <Column gap={3}>
      <Scroll max="min(36rem, 65vh)" endOn={c.turns} label="Conversation">
        <ThreadTurns conversation={c} script={script} />
      </Scroll>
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
