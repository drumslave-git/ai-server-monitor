import { useEffect, useState } from "react";
import { useDropzone } from "react-dropzone";
import { api, type Schemas } from "../api";
import { useAttachments } from "../chat/attachments";
import { useConversation } from "../chat/conversation";
import { answersWithNumbers, CONTEXT_WIDEST, ChatNumbers, contextText } from "../chat/numbers";
import { submitOnEnter, ThreadTurns } from "../chat/thread";
import { ago, bytes } from "../fmt";
import { takeExplain, type ExplainRequest } from "../components/Explain";
import { openInEditor } from "../components/Author";
import {
  AttachmentChip,
  AttachmentRow,
  Cols,
  Composer,
  Confirm,
  Empty,
  ErrorText,
  IconButton,
  LinkButton,
  List,
  ListItem,
  MeterButton,
  PageHeader,
  Pad,
  Parts,
  Pane,
  Panes,
  Select,
  Sheet,
} from "../kit";
import { useMatchMedia, useNow, usePoll } from "../ui";
import { parseHash, useUrlFilters } from "../route";

type SessionList = Schemas["ChatSessionList"];

// (the address may carry a filter of the list: `#/chat?channel=telegram`; the path is what names the conversation)
const chatRoute = () => parseHash(location.hash).path.slice(1);

/** A phone (the window the page scrolls in): the conversations or the thread, not both. A tablet shows both. */
const ONE_PANE = "(max-width: 760px)";
/** Below a desktop window (the rail a band over main) the list is the narrow side, so the thread keeps about 400px at 768. */
const NARROW_LIST = "(max-width: 1023px)";
/** The id of the conversation's numbers beside the thread: where it is not drawn (below XL) the meter opens them in a sheet. */
const NUMBERS = "chat-numbers";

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
  const narrowList = useMatchMedia(NARROW_LIST);
  const [{ channel }, setChannel] = useUrlFilters(["channel"] as const);
  const sessions = usePoll(() => api.get<SessionList>(`/api/chat/sessions?${new URLSearchParams({ limit: "50", ...(channel && { channel }) })}`), 60_000, [channel]);
  const routeId = params[0] && params[0] !== "new" ? params[0] : null;
  const showThread = params[0] !== undefined;
  const [draft, setDraft] = useState("");
  const attach = useAttachments();
  /** What the server refused to take (a 4xx of the upload): shown in the composer, the message and files stay. */
  const [refusal, setRefusal] = useState<string | null>(null);
  /** How hard the model thinks about the next message ("": the model role's own setting); it stays until changed. */
  const [effort, setEffort] = useState("");
  const [sheet, setSheet] = useState(false);
  const conversation = useConversation({
    initial: routeId,
    onSession: (id) => {
      history.replaceState(null, "", `#/chat/${id}`);
      setParams([id]);
    },
    onListChange: sessions.reload,
    onLoad: attach.sweep, // (the stored attachments replace the local files the thread showed)
  });
  const { turns, busy, resuming } = conversation;
  useEffect(() => conversation.select(routeId), [routeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    const message = draft.trim();
    const files = attach.items;
    if ((!message && files.length === 0) || busy || resuming) return;
    setRefusal(null);
    setDraft("");
    if (files.length === 0) {
      await conversation.ask(message, effort || undefined);
      return;
    }
    await conversation.askWithFiles(
      message,
      files,
      {
        accepted: attach.handOver,
        refused: (detail) => {
          setRefusal(detail);
          setDraft(draft);
        },
      },
      effort || undefined,
    );
  };

  // the meter opens the numbers: beside the thread from XL they are in view already, below it they open in a sheet
  const meter = contextText(turns);
  const openNumbers = () => {
    const beside = document.getElementById(NUMBERS);
    if (beside && beside.getClientRects().length > 0) beside.scrollIntoView({ block: "nearest" });
    else setSheet(true);
  };

  // Explain (Dashboard, Jobs): a new conversation whose first message the server composes.
  useEffect(() => {
    const request = takeExplain();
    if (request) void explain(request);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const explain = (request: ExplainRequest) =>
    conversation.start("/api/chat/explain", { run_id: request.runId, finding: request.finding }, request.finding === null ? "Explain this run" : "Explain this finding");

  // the conversation the owner is asked about (its delete button was pressed): the kit's Confirm names it
  const [asking, setAsking] = useState<{ id: string; title: string } | null>(null);
  const remove = async (id: string) => {
    await api.del(`/api/chat/sessions/${id}`);
    sessions.reload();
    if (id === routeId) location.hash = "#/chat/new";
  };

  // Files dropped anywhere on the conversation are attached, and so are files pasted into it (a screenshot pasted into the
  // message box: react-dropzone takes a paste that carries files and leaves one of text alone); the button opens the file
  // dialog.
  const dz = useDropzone({ onDrop: (files) => attach.add(files), noClick: true, noKeyboard: true });

  const items = sessions.data?.items ?? [];
  // What the list says of the open conversation (its channel, messages, when it changed) stands in the thread's head, so the
  // thread has the whole room: a column of its own held a line or two that the list and the thread already show.
  const current = items.find((s) => s.id === routeId);

  const thread = (
    <Pane
      label="Conversation"
      // its head names the conversation open in it, as the panes beside it name theirs
      title={current ? current.title || "Untitled" : routeId ? "Conversation" : "New conversation"}
      meta={
        current && (
          <Parts>
            {current.channel === "telegram" ? "Telegram" : "web"}
            {`${current.messages} ${current.messages === 1 ? "message" : "messages"}`}
            {ago(current.updated, now)}
          </Parts>
        )
      }
      thread={{ live: busy || resuming }}
      resetOn={routeId}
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
              <Select aria-label="Thinking" title="How hard the model thinks about the next message" value={effort} onChange={(e) => setEffort(e.target.value)}>
                <option value="">model default</option>
                <option value="none">no thinking</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </Select>
              <MeterButton label="context used" value={meter.value} max={meter.max} text={meter.text} widest={CONTEXT_WIDEST} onClick={openNumbers} />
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
                disabled={(!draft.trim() && attach.items.length === 0) || !!attach.refused || resuming}
                hint={attach.refused ?? (resuming ? "The model is still answering after the decision" : undefined)}
              />
            )
          }
          value={draft}
          placeholder="Ask about the server"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={submitOnEnter}
          aria-label="Message"
        />
      }
    >
      {(conversation.loadError || turns.length > 0) && (
        <Pad>
          <ThreadTurns
            conversation={conversation}
            answers={{ effort: effort || undefined, onBranch: (id) => void (location.hash = `#/chat/${id}`) }}
            script={{
              label: "open in the editor",
              hint: (target) => `This tested script in the editor of ${target?.check ? (target.name ?? target.check) : "a new check"}; nothing is saved until you save it there`,
              use: (script, target) => openInEditor({ slug: target?.check ?? null, name: target?.name ?? null, script }, conversation.session()),
            }}
          />
        </Pad>
      )}
      {turns.length === 0 && !busy && !resuming && (
        <Empty>Ask about the server: what is using the disk, why a container restarted, what changed since yesterday.</Empty>
      )}
    </Pane>
  );

  return (
    <>
      <PageHeader
        title="Chat"
        // the thread goes to its end as it opens: its first scroll must not compact the head for a frame
        still
        back={onePane && showThread ? { label: "all conversations", href: "#/chat" } : undefined}
      >
        <LinkButton variant="primary" icon="add" href="#/chat/new">
          new conversation
        </LinkButton>
      </PageHeader>
      <Panes>
        {(!onePane || !showThread) && (
          <Pane side={narrowList ? true : "wide"} label="Conversations" title="Conversations">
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
                  action={<IconButton small icon="remove" label={`Delete conversation: ${s.title || "Untitled"}`} onClick={() => setAsking({ id: s.id, title: s.title || "Untitled" })} />}
                />
              ))}
            </List>
          </Pane>
        )}
        {(!onePane || showThread) && (
          <Cols from="xl">
            {thread}
            {/* only once an answer has its numbers: before that the column held one line ("the numbers come with the first
                answer") beside the thread, which then has the whole row (the meter opens that line in a sheet) */}
            {answersWithNumbers(turns).length > 0 && (
              <Pane assist beside id={NUMBERS} label="Conversation numbers" title="Numbers">
                <ChatNumbers turns={turns} />
              </Pane>
            )}
          </Cols>
        )}
      </Panes>
      {sheet && (
        <Sheet title="Numbers" onClose={() => setSheet(false)}>
          <ChatNumbers turns={turns} />
        </Sheet>
      )}
      {asking && (
        <Confirm title={`Delete the conversation ${asking.title}?`} confirm="delete" onConfirm={() => void remove(asking.id)} onClose={() => setAsking(null)}>
          Its messages are gone for good.
        </Confirm>
      )}
    </>
  );
}
