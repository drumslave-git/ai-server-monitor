import { useEffect, useState } from "react";
import { useDropzone } from "react-dropzone";
import { api, type Schemas } from "../api";
import { useAttachments } from "../chat/attachments";
import { useConversation } from "../chat/conversation";
import { submitOnEnter, ThreadTurns } from "../chat/thread";
import { ago, bytes } from "../fmt";
import { takeExplain, type ExplainRequest } from "../components/Explain";
import { openInEditor } from "../components/Author";
import { AttachmentChip, AttachmentRow, Cols, Composer, Empty, ErrorText, IconButton, KeyValue, LinkButton, List, ListItem, PageHeader, Pad, Parts, Pane, Panes, Select, Text } from "../kit";
import { useMatchMedia, useNow, usePoll } from "../ui";
import { parseHash, useUrlFilters } from "../route";

type SessionList = Schemas["ChatSessionList"];

// (the address may carry a filter of the list: `#/chat?channel=telegram`; the path is what names the conversation)
const chatRoute = () => parseHash(location.hash).path.slice(1);

/** Below this width the page shows the conversations or the thread, not both. */
const ONE_PANE = "(max-width: 820px)";

export function ChatPage() {
  // The page follows the hash itself: starting a conversation rewrites it (replaceState)
  // without a hashchange event, so App's route would be stale.
  const [params, setParams] = useState(chatRoute);
  useEffect(() => {
    const onHash = () => setParams(chatRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const now = useNow(30_000);
  const onePane = useMatchMedia(ONE_PANE);
  const [{ channel }, setChannel] = useUrlFilters(["channel"] as const);
  const sessions = usePoll(() => api.get<SessionList>(`/api/chat/sessions?${new URLSearchParams({ limit: "50", ...(channel && { channel }) })}`), 60_000, [channel]);
  const routeId = params[0] && params[0] !== "new" ? params[0] : null;
  const showThread = params[0] !== undefined;
  const [draft, setDraft] = useState("");
  const attach = useAttachments();
  /** What the server refused to take (a 4xx of the upload): shown in the composer, the message and files stay. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const conversation = useConversation({
    initial: routeId,
    onSession: (id) => {
      history.replaceState(null, "", `#/chat/${id}`);
      setParams([id]);
    },
    onListChange: sessions.reload,
    onLoad: attach.sweep, // (the stored attachments replace the local files the thread showed)
  });
  const { turns, busy } = conversation;
  useEffect(() => conversation.select(routeId), [routeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    const message = draft.trim();
    const files = attach.items;
    if ((!message && files.length === 0) || busy) return;
    setRefusal(null);
    setDraft("");
    if (files.length === 0) {
      await conversation.ask(message);
      return;
    }
    await conversation.askWithFiles(message, files, {
      accepted: attach.handOver,
      refused: (detail) => {
        setRefusal(detail);
        setDraft(draft);
      },
    });
  };

  // Explain (Dashboard, Jobs): a new conversation whose first message the server composes.
  useEffect(() => {
    const request = takeExplain();
    if (request) void explain(request);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const explain = (request: ExplainRequest) =>
    conversation.start("/api/chat/explain", { run_id: request.runId, finding: request.finding }, request.finding === null ? "Explain this run" : "Explain this finding");

  const remove = async (id: string) => {
    if (!confirm("Delete this conversation?")) return;
    await api.del(`/api/chat/sessions/${id}`);
    sessions.reload();
    if (id === routeId) location.hash = "#/chat/new";
  };

  // Files dropped anywhere on the conversation are attached; the button opens the file dialog.
  const dz = useDropzone({ onDrop: (files) => attach.add(files), noClick: true, noKeyboard: true });

  const items = sessions.data?.items ?? [];
  // The context of the open conversation: what the list says of it and the files it carries. It repeats what the list and
  // the thread show, so it stands only beside the thread (from XL), never under it. It is there for every conversation, a new
  // one and one the list does not hold too, so the thread stands at one place whichever is open.
  const current = items.find((s) => s.id === routeId);
  const files = turns.flatMap((t) => (t.role === "user" ? (t.attachments ?? []) : []));
  const context = (
    <Pane assist="beside" label="Conversation context" title="Context">
      <Pad>
        {current ? (
          <KeyValue
            items={[
              ["channel", current.channel === "telegram" ? "Telegram" : "web"],
              ["messages", String(current.messages)],
              ["updated", ago(current.updated, now)],
            ]}
          />
        ) : (
          <Text dim block>
            {routeId ? "Not among the conversations listed." : "A new conversation: it is saved with its first message."}
          </Text>
        )}
        {files.length > 0 && (
          <AttachmentRow>
            {files.map((a) => (
              <AttachmentChip key={a.key} name={a.name} kind={a.kind} href={a.href} detail={bytes(a.size)} hint={a.hint ?? undefined} />
            ))}
          </AttachmentRow>
        )}
      </Pad>
    </Pane>
  );

  const thread = (
    <Pane
      label="Conversation"
      // its head names the conversation open in it, as the panes beside it name theirs
      title={current ? current.title || "Untitled" : routeId ? "Conversation" : "New conversation"}
      endOn={turns}
      drop={{ root: dz.getRootProps(), over: dz.isDragActive, label: "Drop files to attach" }}
      foot={
        <Composer
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          leading={
            <>
              <IconButton small icon="attach" label="attach files" hint="attach files (or drop them on the conversation, or paste them)" onClick={dz.open} />
              <input {...dz.getInputProps()} />
            </>
          }
          above={
            (attach.items.length > 0 || refusal) && (
              <>
                {attach.items.length > 0 && (
                  <AttachmentRow>
                    {attach.items.map((p) => (
                      <AttachmentChip
                        key={p.key}
                        name={p.file.name}
                        kind={p.image ? "image" : "text"}
                        thumb={p.url}
                        detail={<Parts>{bytes(p.file.size)}{attach.refused && p.image && "refused"}</Parts>}
                        error={!!attach.refused && p.image}
                        onRemove={() => attach.remove(p.key)}
                      />
                    ))}
                  </AttachmentRow>
                )}
                {attach.refused && <ErrorText>{attach.refused}</ErrorText>}
                {refusal && <ErrorText>{refusal}</ErrorText>}
              </>
            )
          }
          actions={
            busy ? (
              <IconButton small icon="stop" label="stop" onClick={conversation.stop} />
            ) : (
              <IconButton
                small
                type="submit"
                variant="primary"
                icon="send"
                label="send"
                disabled={(!draft.trim() && attach.items.length === 0) || !!attach.refused}
                hint={attach.refused ?? undefined}
              />
            )
          }
          value={draft}
          placeholder="Ask about the server"
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            // a file on the clipboard (a screenshot) is attached; text pastes as it always did
            const files = Array.from(e.clipboardData.files);
            if (files.length === 0) return;
            e.preventDefault();
            attach.add(files);
          }}
          onKeyDown={submitOnEnter}
          aria-label="Message"
        />
      }
    >
      {(conversation.loadError || turns.length > 0) && (
        <Pad>
          <ThreadTurns
            conversation={conversation}
            script={{
              label: "open in the editor",
              hint: (target) => `This tested script in the editor of ${target?.check ? (target.name ?? target.check) : "a new check"}; nothing is saved until you save it there`,
              use: (script, target) => openInEditor({ slug: target?.check ?? null, name: target?.name ?? null, script }, conversation.session()),
            }}
          />
        </Pad>
      )}
      {turns.length === 0 && !busy && (
        <Empty>Ask about the server: what is using the disk, why a container restarted, what changed since yesterday.</Empty>
      )}
    </Pane>
  );

  return (
    <>
      <PageHeader
        title="Chat"
        back={onePane && showThread ? { label: "all conversations", href: "#/chat" } : undefined}
      >
        <LinkButton variant="primary" icon="add" href="#/chat/new">
          new conversation
        </LinkButton>
      </PageHeader>
      <Panes>
        {(!onePane || !showThread) && (
          <Pane
            side
            label="Conversations"
            title="Conversations"
          >
            {/* the channel filter stands at the top of the list, so the head is one band: the title */}
            <Pad>
              <Select aria-label="Channel" value={channel} onChange={(e) => setChannel({ channel: e.target.value })}>
                <option value="">all channels</option>
                <option value="web">web</option>
                <option value="telegram">Telegram</option>
              </Select>
            </Pad>
            {sessions.data && items.length === 0 && <Empty>{channel ? "No conversation in this channel." : "No conversations yet."}</Empty>}
            <List label="Conversations">
              {items.map((s) => (
                <ListItem
                  key={s.id}
                  href={`#/chat/${s.id}`}
                  selected={s.id === routeId}
                  title={s.title || "Untitled"}
                  meta={
                    <Parts>
                      {s.channel === "telegram" && "Telegram"}
                      {ago(s.updated, now)}
                      {`${s.messages} ${s.messages === 1 ? "message" : "messages"}`}
                    </Parts>
                  }
                  action={<IconButton small icon="remove" label={`Delete conversation: ${s.title || "Untitled"}`} onClick={() => void remove(s.id)} />}
                />
              ))}
            </List>
          </Pane>
        )}
        {(!onePane || showThread) && (
          <Cols from="xl">
            {thread}
            {context}
          </Cols>
        )}
      </Panes>
    </>
  );
}
