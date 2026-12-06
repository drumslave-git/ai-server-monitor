import { useEffect, useState } from "react";
import { useDropzone } from "react-dropzone";
import { api, type Schemas } from "../api";
import { pendingToThread, useAttachments } from "../chat/attachments";
import { useConversation } from "../chat/conversation";
import { submitOnEnter, ThreadTurns } from "../chat/thread";
import { ago, bytes } from "../fmt";
import { takeExplain, type ExplainRequest } from "../components/Explain";
import { openInEditor } from "../components/Author";
import { AttachmentChip, AttachmentRow, Composer, Empty, ErrorText, Field, IconButton, LinkButton, List, ListItem, PageHeader, Pad, Pane, Panes, Select, Toolbar } from "../kit";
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
    const form = new FormData();
    if (message) form.append("message", message);
    const id = conversation.session();
    if (id) form.append("session_id", id);
    for (const { file } of files) form.append("files", file);
    await conversation.stream("/api/chat/upload", form, { role: "user", text: message, attachments: pendingToThread(files) }, {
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
  return (
    <>
      <PageHeader
        title="Chat"
        back={onePane && showThread ? { label: "all conversations", href: "#/chat" } : undefined}
        tools={
          <Toolbar>
            <Field label="channel" width="180px">
              <Select aria-label="Channel" value={channel} onChange={(e) => setChannel({ channel: e.target.value })}>
                <option value="">all channels</option>
                <option value="web">web</option>
                <option value="telegram">Telegram</option>
              </Select>
            </Field>
          </Toolbar>
        }
        fold="filters"
        active={channel ? 1 : 0}
      >
        <LinkButton variant="primary" icon="add" href="#/chat/new">
          new conversation
        </LinkButton>
      </PageHeader>
      <Panes>
        {(!onePane || !showThread) && (
          <Pane side label="Conversations">
            {sessions.data && items.length === 0 && <Empty>{channel ? "No conversation in this channel." : "No conversations yet."}</Empty>}
            <List label="Conversations">
              {items.map((s) => (
                <ListItem
                  key={s.id}
                  href={`#/chat/${s.id}`}
                  selected={s.id === routeId}
                  title={s.title || "Untitled"}
                  meta={`${s.channel === "telegram" ? "Telegram · " : ""}${ago(s.updated, now)} · ${s.messages} messages`}
                  action={<IconButton small icon="remove" label={`Delete conversation: ${s.title || "Untitled"}`} onClick={() => void remove(s.id)} />}
                />
              ))}
            </List>
          </Pane>
        )}
        {(!onePane || showThread) && (
          <Pane
            label="Conversation"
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
                              detail={attach.refused && p.image ? `${bytes(p.file.size)} · refused` : bytes(p.file.size)}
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
        )}
      </Panes>
    </>
  );
}
