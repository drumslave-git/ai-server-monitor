# AI Server Monitor — Design

One container on the monitored host: a FastAPI backend (`backend/ai_server_monitor/`) and a
React/Vite SPA (`frontend/`, served by the backend). The rule since 0.7: **nothing is collected
by code; a language model does all the monitoring** through a read-only shell, and the code only
schedules, stores, shows and guards. The one reading the code does itself is the hardware meters
of the sidebar (`GET /api/hardware`: CPU and RAM through psutil, the whole machine's also inside
the container; GPUs through one `nvidia-smi` call in the read-only shell), read when the page
asks and never stored. Where a maintained library does the job, it is used instead of our own
code.

## Components

| Part | Code | Library |
|---|---|---|
| Agent loop: tools, no-progress watchdog, approvals, tracing hooks | `agent/runtime.py` | Pydantic AI |
| Models: main, worker and decision on any OpenAI-compatible endpoint (worker and decision each with an on/off switch, off by default) | `agent/models.py` (`ModelHub`) | Pydantic AI `OpenAIChatModel`, `openai`, `httpx` |
| Read-only shell sandbox | `agent/shell.py` | the host's util-linux (`setpriv`, `prlimit`), `chroot` |
| Root shell for approved changes | `agent/change_shell.py` | util-linux `nsenter` |
| Tools: `bash`, `delegate`, `bash_write` | `agent/tools.py` | Pydantic AI |
| MCP servers: toolsets, domains, classification, the MCP tools page's API | `mcp_client/` | Pydantic AI `MCPToolset` (FastMCP 4, `mcp` SDK 2, `httpx2`) |
| Checks and summaries: store, script engine (`script.py`, `nagios.py`, `script_mcp.py`), gallery (`examples/`), seeding, prompts, runner, API, chat tools | `jobs/` | — |
| Schedule: jobs + housekeeping, pause | `schedule.py`, `automation.py` | APScheduler 3 |
| Chat engine and sessions | `chat/` | — |
| Memory: notes of the main model, read by jobs; the Memory page's API | `memory/` | — |
| Approvals and audit (the action layer) | `actions/` | — |
| Telegram bot | `outputs/telegram.py` | python-telegram-bot |
| Hardware meters: CPU, RAM, NVIDIA GPUs, read on request | `hardware.py` | psutil, `nvidia-smi` in the read-only shell |
| Live updates (SSE), event bus | `outputs/sse.py`, `events.py` | FastAPI streaming responses |
| Model call logs, app log | `tracing/` | — |
| Settings (GUI only), SQLite, migrations | `config.py`, `settings_store.py`, `db.py`, `migrations/` | pydantic, aiosqlite |

`context.py` (`AppContext`) owns all of it and rebuilds the settings-dependent services when
settings are saved.

## The agent loop

`run_agent(cfg, prompt, history=…)` runs one Pydantic AI agent and yields our own events
(`thinking`, `token`, `tool_call`, `tool_progress`, `tool_result`, `end`). `AgentConfig` carries the model,
instructions, `AgentTool`s (name, JSON schema, async handler, `requires_approval` or a per-call
`approval_for`), `no_progress_minutes`, an optional `max_steps` (unattended jobs only), the result size cap, the secret scrubber, the trace
context and an optional structured `output_type`.

- No progress: a run has no total time and no step count. `run_agent` resets a clock on every
  event except the `tool_progress` heartbeat (text, thinking, a tool call, a tool result); when
  it reaches `no_progress_minutes` of the model's profile (the worker's for the worker) the run
  is cancelled and the end event has `stopped="stalled"`: the chat shows "No progress for N
  minutes - stopped.", a job run stores it as its error, a `delegate` returns it as the tool
  result. A delegate's sub-run pauses the parent's clock (its own clock counts). The other
  end is Stop (closing the iterator cancels the run and its tools). Pydantic AI's default
  50-request cap is lifted (`request_limit=None`).
- Step guard: only an unattended job (and the Test connection button) sets `max_steps`
  (`jobs.max_steps`): a `PrepareTools` capability hides the tools past it and adds a note to
  the instructions, so the model answers with what it has; `UsageLimits` is the backstop.
- Tool results are scrubbed of secrets, capped (`chat.max_tool_result_chars`) and wrapped as
  untrusted data. Failures come back to the model as text; they never end the run.
- Every model request goes through our `httpx` transport into `llm_calls` (Logs page), and every
  tool call into `llm_tool_calls`; sub-agent calls are tagged `worker:…` in the same turn.
- Tool sets: **chat** (main model) gets `bash`, `delegate`, the job tools, `bash_write` (when
  offered) and the MCP tools of its domains (see MCP client). **`delegate`** runs the worker model with `bash` only
  (no step limit: its own no-progress minutes). **Topic jobs** get `bash`; **summaries** get `bash` and
  `delegate`. Jobs and the worker never get a writing tool.
- The server is asked only under `/v1` (a guard test fails on any other path). A model gets Pydantic AI's profile for
  its family by name (plain names only; `vendor/model` keeps the provider's default) with `context_window` set to the
  typed Context size; `top_k` goes in `extra_body` (a hand-written one wins). Reasoning effort is sent as
  `openai_reasoning_effort` (Pydantic AI's `thinking` setting sends nothing to these endpoints).
- **Thinking and narration in the chat** (for the owner's eyes only). The model's reasoning arrives as
  `ThinkingPart`s (the adapter maps the `reasoning` delta field); `run_agent` yields each piece as a
  `thinking` event `{text, step}`. `ChatEngine._drive` buffers it per model step and stores it in
  `chat_messages.thinking` (migration 0028) on the message that step ends: the tool-call message or the
  answer. The text streamed before a tool call is the call's *narration*: it is stored in
  `chat_messages.narration` of the tool-call message (whose `content` stays empty) and shown above the call.
  Both columns are plain columns, not `meta`, and `ChatStore.history` selects only `role` and `content`, so
  neither is ever replayed to the model in a later turn (`tests/test_chat_thinking.py` proves it on the
  built history). Telegram ignores `thinking` events. The chat page shows the newest thinking as a rolling
  preview of about ten lines while the model thinks, then all of it in one closed `thinking` fold above the
  answer (also after a reload); every tool row shows its arguments as pretty JSON above the result.

**Explain** (`chat/explain.py`): `POST /api/chat/explain` (run id, optional finding index)
composes the first message of a new chat from what is stored for the run: the check's script and
note (a summary's prompt and the period it covered), the run (status, exit code, the status text,
performance data), all findings with evidence and the `verified` mark (the chosen one first, as the
subject), a check's own script output, and the `bash` calls of the run's trace turn with their
output (a summary's). It is fitted to 40 % of the
main model's typed context size: the subject stays
whole, outputs are cut in the middle to a fair share, then the oldest outputs the findings do not
quote are left out, each with a note. Outputs are wrapped as untrusted data. The chat engine runs
it as an ordinary turn; the stored question carries `meta.explain.label`, which is the session
title and what the UI shows (the source folded under it). The turn must look before it answers:
`LookFirst` (an output validator) sends an answer given before any `bash`/`delegate` call back
once; a forced `tool_choice` is not used because some servers ignore it and some endpoints reject
`required`. Run times in the data are in the host's time zone. Telegram's result messages (of a
summary or of a check) have an Explain button (signed callback `x:<run>:<sig>`) that runs the same turn in that chat.

**Write with AI and Fix with AI** (`jobs/authoring.py`) are chats too: `POST /api/chat/write-check` (the owner's
request, the check's slug or none for a new check, its name, the script in the editor) and `POST /api/chat/fix-run`
(a run id) compose the first message (the check, its script, note and parameters, a failed run's output, the script
format and how to work) and run it as a turn of the main model, which tests its scripts with `check_test` in the
sandbox. Nothing is saved: the stored question carries `meta.author` (`label`, `kind`, `check`, `name`). The page
that started the chat shows it inline (`chat/InlineChat.tsx`, the same `useConversation` hook and thread as the Chat
page; no redirect). On the check's page the model writes the editor's script: the hook tells the page each live
`check_test` call (`watchTools`), whose script goes into the editor at once (unsaved), and its result, whose whole
text the stream carries for `check_test` only, into the result pane. A message from the card attaches the editor's
script as `script-in-the-editor.sh` (`POST /api/chat/upload`) when it is not the one the model last wrote or saw,
and the prompt tells the model not to `propose` it. Under each passing `check_test` (once no turn is running) the
run's page and the Chat page put *open in the editor*, which opens the check's editor (a new check's when `check`
is none) with the script and the conversation. The owner saves it or not. Each page keeps its last conversation in memory while the app is open (`usePlacedConversation`).

**Names of chats** (`chat/composed.py`): every chat the app starts (Explain, Write with AI, Fix with AI) is named
when it is created, without the model: `<subject> Explanation|Script|Fix <YYYY-MM-DD HH:MM>` in the host's time
zone (the subject is the job and the finding, the check or `New check`); a chat the owner starts is named by its
first message. The `session` event goes out before the model answers and the page lists the chat at once; after
the first answer the main model names it from the label and the answer (`title` event).

## Checks, summaries and scheduling

`jobs` holds two kinds of definition (`kind`): a **check** is a script in Nagios plugin format
(first line a shebang, any interpreter) with its own schedule (`interval_s` or `cron`),
`timeout_s`, owner values for the params the script declares, and `notify`; a **summary** is the
main model's write-up over the runs of its member checks, with a prompt, MCP domains and its own
schedule. `job_runs` holds the runs of both. Nothing is built in: on the first start (and once
when 0.17 migrates a database, kv flag `jobs.gallery_seeded`; `jobs/seed.py`) the gallery of
`jobs/examples/` is copied into `jobs` as the owner's own rows (`example` = the gallery slug,
`example_hash` = the hash of the text copied). `example_update` in the API is true when the
gallery's current hash differs; *update from example* replaces the script and note (or a
summary's prompt) and records the new hash, and leaves schedule, params, notify, enabled and
members as they are. Migration 0036 deletes the 0.16 topic jobs with their runs, domains and
memberships, keeps summaries with their runs, and `seed.py` re-links the remembered members.

**A check run** (`jobs/script.py`, `JobRunner`): the script text goes to its interpreter through
a pipe (`/proc/self/fd/N`, N the pipe's number in the child: not an argument, not stdin, which
stays `/dev/null`), in the read-only sandbox of the shell with its limits (CPU, memory, file
size, processes, the `timeout_s` of the check or else Settings -> Chat -> command timeout).
The environment goes only through `env=` of the process, never an argument, because `ps`
shows arguments to every user: the owner's param values, the secrets of Settings -> Scripts
that the script declares (`DOCKER_HUB_USER` and `DOCKER_HUB_TOKEN` are such secrets since the
Docker Hub login moved there), `ASM_CHECK` (the slug), `ASM_SINCE` (the start of the check's
previous run, any status; empty on the first) and the `mcp` command's variables. Stdout and
stderr are merged and kept up to a cap; secrets are scrubbed from the stored output. The output
is parsed (`jobs/nagios.py`): exit code 0, 1, 2 = ok, warn, crit; 3 and anything else, or no
output, is an `error` run; the first line is the status text, `| label=value[uom];warn;crit;min;max`
the performance data (`job_runs.perf`), `CRITICAL:`/`WARNING:`/`INFO:` lines are findings and
the lines that follow them are their evidence. A run stores `exit_code`, `output`,
`output_bytes`, `perf`, `status`, `summary` (the status text), `findings`, `error` and
`duration_s`. No model is involved and the runs are not gated by `jobs.max_concurrent_runs`.
Raw check runs are pruned after `scripts.run_retention`; summary runs after `storage.retention`.

**A summary run** is one agent run on the main model with `output_type=SummaryResult` (status,
summary, findings, `topics`) under a per-slug lock and the semaphore `jobs.max_concurrent_runs`,
ended by the no-progress rule or the step guard. Its period is from the start of this summary's
previous run to now (the first run: one schedule interval back); it is stored as
`period_start`/`period_end`. Its input is, per member check, the runs in the period per status
and the latest run in it (status, status text, findings, performance data, the last 50 lines of
the output), plus the previous summary. `TopicCheck` sends a `topics` list that misses a check or
states another status than that check's latest run in the period (`none` without runs) back once;
what is stored has every check with its real status (`job_runs.topics`). The agent keeps `bash`,
its domains' MCP tools, `delegate`, memory and `EvidenceCheck`. A summary's members are any checks;
each keeps its own schedule. `chunk_summaries` and `proposals` (0036) are filled by the chunked
summaries and the proposals that follow in this release.

Every failure is stored as `error` with the reason; the overall headline turns it into plain
words (`jobs/status.py`); the overall status is the worst of the enabled summaries' newest runs.
`notify` (`always`, `changed`, `warn_crit`, `never`) decides what goes to Telegram, per check
and per summary. A check's `changed` means its status or the set of its finding titles differs
from its previous run's (the first run counts as changed); a summary's means its status or its
warnings differ from the last one sent. A check in a summary notifies for itself. List
fields sent as a JSON string are read from their first JSON array (trailing characters ignored);
an unreadable one is answered with what was sent, what is expected and an example.

`schedule.py` is APScheduler's `AsyncIOScheduler` in memory, rebuilt from the `jobs` table after
every change (`sync_jobs`): interval or cron triggers in the host's time zone, `coalesce`,
`max_instances=1`. Every enabled check and summary with a schedule has a trigger. Housekeeping (pruning, approval sweeps, the hourly-cap queue) is jittered and
skips runs missed while paused. Pause pauses the scheduler and cancels scheduled runs in flight.
The **emergency stop** (`emergency.py`, `AppContext.engage_emergency` / `release_emergency`) is a second flag in
kv (`emergency.stop`: `{active, since, by}`), independent of the pause flag: the scheduler is held while either is
on, and a release follows the pause flag again. A restart while stopped stays stopped. Engaging, under the context
lock: persist, hold the scheduler, `JobRunner.cancel_every()` (every top-level run task, schedule, manual, llm or
Telegram; a caller that did not ask for the cancel gets the stored run with `cancelled (emergency stop)`),
`ChatEngine.cancel_all()` (a turn runs in its own task, so the web and Telegram turns are both cancelled and the
turn is stored as an error). A running benchmark turns the stop on itself (`by: benchmark`; the benchmark lock
stores the stop as it was and puts it back when the run ends, or at the next start after a crash; a stop the owner
had set stays on) and holds it: `release_emergency` is refused (409) while the lock is held, and /stop does nothing
new. The run itself plays in scratch apps the stop does not reach and ends with its own Stop button. The gate:
`AppContext.guard()` (the benchmark lock, then emergency) at the entry points (manual run, chat, explain, run
command, card answer, benchmark start) answers `BenchmarkRunning` (a 409 with the benchmark message) or
`EmergencyStopped`, a 409 with `emergency: true`; `guard_emergency()` alone sits where a benchmark's own runs pass
too (the bash and bash_write tools, approval decisions). Telegram has a group -1 handler that answers one line
while stopped, and `/stop` and `/release`. Hardware and LLM checks, and in-flight approved background actions,
are not cancelled.
A stop stores runs in flight as `interrupted (the service stopped)`; after the start those jobs
are moved to run about a minute later (summaries last; only those with a schedule), and the
latest-run queries skip an interrupted run when the job has a real result.

## Approvals and continuation

Every write is an action (`actions/registry.py`: `mcp_call`, `host_command`) requested through
`ActionService`: validate → policy (`off`, `suggest`, `approve`, `auto`) → pending approval or
execute (hourly cap, dry-run) → a permanent `actions` row. Items of one chat turn and action form
one `approval_batches` row (one card, one Telegram message). Policy and dry-run come only from
settings, never from the request.

An approval can cover the rest of the run (`decide_batch(..., rest=True)`, `POST
/api/approvals/{id}` with `rest`): the kinds of the approved items (`ActionDef.covers`; for
`mcp_call` the server and tool, none for `host_command`) are remembered for their source and
`run_key`, and later requests of those kinds run when they are made and join that batch, each
its own audit row decided by "<who>: rest of the run". This is held in memory by
`ActionService`: it ends with the run, and with a restart. A chat run resumed after an approval
keeps the `run_key` of its batch, so "the run" is one answer; the next question asks again.
The agent loop has no own limit on rounds of calls settled at once: the no-progress rule, Stop or (jobs) the step guard end them.

In the chat, an approval-required call is deferred by Pydantic AI (`DeferredToolRequests`).
`on_approval` files it; when a person has to decide, the run ends with a `Suspended` output
(messages and settled/pending calls, JSON) stored in `chat_pending_runs` /
`chat_pending_actions`, and the answer is the waiting note. `ChatEngine.on_action` resumes the
run when every action of it is executed, failed, dry-run, rejected or expired: approved calls get
the action's stored result (they are not run again), the others a `ToolDenied` with the reason.
Before that, the stored waiting note is rewritten to the outcome ("Approval #3: … approved and
run, exit code 0.", `meta.outcome`) and published as `chat.message.updated`. The new answer is
stored and published as `chat.message`; Telegram sends it to the chat that asked.

**Questions** (`chat/cards.py`): the chat model's tool `ask_owner` (one question per call, plain
top-level parameters `question`, `kind` (single, multi, text) and `options`, no nested objects; several
questions are several calls in one response, each its own card; choice questions also take an own
answer; no job has it) raises
`CallDeferred(kind="question")`. `Run.ask` puts the arguments into `Suspended.questions` and the
run ends like an approval wait; `ChatEngine` stores a `chat_cards` row (migration 0024) next to the
pending run and a waiting note (`meta.cards`), and publishes `chat.card` (the SSE chat stream has a
`card` event before `done`). `ChatEngine.answer_card(id, raw, via)` is the one way in, from
`POST /api/chat/cards/{id}/answer` (404 unknown, 409 answered, 422 bad answers) and from Telegram:
it validates (`check_answers`), stores the answers, writes the tool result with the call's id,
publishes `chat.card.answered` and, when every card and every approval of the run is settled,
resumes it (`resume_results(..., answers=)`, so the model reads the answers as the tool's result).
Telegram sends the card as one message with signed inline buttons (`co:` option, `cw:` own answer,
`cs:` send); a card with one single or text question is "immediate" (the tap or the reply answers
it), others keep drafts in `telegram_card_drafts` until Send. Message ids are in
`telegram_card_messages`, so after a restart the cards answered meanwhile are edited to their
outcome. A chat that refuses the card (`TelegramError`) is logged as a warning and leaves
Telegram's error text in `chat_cards.telegram_error` (migration 0026; a send that goes through,
here or in the catch-up after a restart, clears it); a change of that column publishes
`chat.card.telegram` (the card as `card_view`), and the web card shows "Not sent to Telegram: …".
No retry beyond the catch-up after a start. There is no timeout: a card stays open until answered.

`host_command` (`bash_write`) runs `nsenter --target 1 --mount --uts --ipc --net --pid -- bash
-c CMD` as root; `ChangeShell.probe()` checks at start whether that works, and
`/api/status.change_shell` says why not. Its approval runs in the background so the approve call
returns at once; the result arrives as `action.result` / `approval.progress`.

## MCP client

**Servers** (Settings → MCP servers): remote servers only, Streamable HTTP or the older
HTTP+SSE; no stdio programs; tools only (no prompts, resources or sampling). The client is
Pydantic AI's `MCPToolset` on FastMCP 4 (`mcp` SDK 2, `httpx2`); `mcp_client/toolsets.py`
builds one per server from its settings (`server_toolset`). `auto` takes the transport FastMCP
infers from the URL (`infer_transport_type_from_url`: a path ending in `/sse` is HTTP+SSE,
anything else Streamable HTTP); nothing is tried first and there is no fallback. Token and
extra headers go on the transport; `timeout` is the connect and per-call timeout.

Nothing is long-lived: every agent run (chat turn, job run) and every approved call connects
the servers it needs when it starts and closes them when it ends; all servers of a run are
entered in parallel (`mcp_client/turn.py`), so a server that does not answer costs its timeout
once per run (a chat turn connects every enabled server, also those whose domains stay
deferred; a job run only the servers of its domains). `Reachable` (the one wrapper the library has no equivalent for) turns a server
that cannot be reached, or dies during the run, into no tools plus a note for the model and the
turn log, instead of a failed run. `HttpSeen` is the HTTP client FastMCP uses for each server
(through the transport's `httpx_client_factory`): the MCP SDK reduces an error status to
"Server returned an error response" and a failed connection loses its cause on the way up, so
this client records the last thing that went wrong (the status with method and path, refused /
DNS / TLS / timeout, or a request left unanswered; a 405 to the optional GET stream or to
DELETE is the spec's "not offered" and is not recorded). The Settings **Load tools**, the notes and
the listings say that ("the server answered HTTP 401 Unauthorized to POST /mcp").

**OAuth** (`mcp_client/oauth.py`, routes in `oauth_api.py`; server setting `auth: oauth`): the MCP
SDK's `OAuthClientProvider` (an `httpx2.Auth`, handed to the transport as `auth=`) does the
discovery (protected-resource metadata, authorization-server metadata), the registration and the
token exchange and refresh. **Connect** (`POST /api/mcp/oauth/{server}/connect`) opens an MCP
connection in the background; the provider's redirect handler hands the authorize URL back as the
answer, and its callback handler waits (10 minutes) until the browser returns to
`GET /oauth/mcp/callback?state=…&code=…`, which feeds the code to that waiting connection, lets it
finish, and redirects to `/#/settings/mcp/<server>`. The origin in the redirect URI and in the
client ID comes from the request (`X-Forwarded-Proto`/`-Host`, else Host); there is no public-URL
setting. Over `https` the client ID is the address of the document `GET /oauth/mcp/client.json`
(client ID metadata document; the MCP server fetches it itself, so it is the one path a login proxy
must exempt); over `http` the SDK registers dynamically. Tokens, the registered client and, because
the SDK keeps them in memory only, the token expiry and the authorization-server metadata are one
JSON value in the `kv` table (`mcp_oauth:<server>`, with the server URL: a login is not offered to
another URL); Disconnect and a settings save that removes the server or switches it to `token`
forget it. Calls outside Connect (runs, Load tools, domains, approved writes) share one provider per
server (the SDK serialises its refresh with a lock) and never open a login: a refresh the server
refuses leaves the message "press Connect again" in the server's state and in the call's error.
Not supported: servers without authorization-server metadata (it is reported as such).

**Tools**: the model sees a tool as `<server>_<tool>` (server names have no `_`), with the
server's whole description (nothing is cut; there is no token budget and no generic
list/call pair). Only the tools the owner switched on (`tool_filter`, also switched on the MCP
tools page) are offered. A tool is *read* when the server marks it `readOnlyHint` and the owner
did not override its kind; everything else is a *write*: its description starts with a WRITE
note, and in the chat it is approval-required (Pydantic AI defers it, the chat files it as an
`mcp_call` action under the server's policy, see Approvals); in a job a write call is filed as
an action and the model is told so (nobody waits on a scheduled run). Results are scrubbed of
the server's own token and header values; every call goes to the chat audit list, the Logs page
and the untrusted-data wrapping like any other tool result. `mcp.dry_run` records approved
writes without sending them.

**Domains** (`mcp_client/domains.py`): a domain is an area a person asks about (an
application, a device), not a server; none is predefined, every domain can be renamed,
described or deleted (not while a job uses it). Every tool of a configured server is recorded
as last listed (`mcp_tools`, `mcp_listings`). Tools without a domain are sorted by one
structured call of the main model (Logs purpose `mcp_sort`): after a Settings Load tools, after a
Settings save (in the background; a run that starts meanwhile waits for it), at the start of a
run when a listing shows new tools, and when the owner presses *Sort into domains…* on the MCP
tools page (`POST /api/mcp/sort`; the owner's own placements and domain texts, `set_by='owner'`,
stay unless the owner asks to redo them). A tool whose sorting failed keeps no domain and the reason
("Not sorted" on the page) and is not offered. Deleting a domain sends its tools back to
sorting. A server removed in Settings loses its rows; a server renamed is a new server, so its
tools are sorted afresh and the owner's placements of the old name are gone. `GET
/api/mcp/tools` says `sorting: true` while a sort runs.

**Chat turns**: the decision model picks the request's domains (one structured call, Logs purpose
`mcp_classify`, with the domain descriptions, their tool names and the date line). Each domain is
one Pydantic AI `Toolset` capability: the picked ones and the ones loaded earlier in the session
(read from the stored answers' `meta.mcp_domains.loaded`) are given directly, every other domain
is deferred, so the library lists it in the instructions and adds `load_capability`, with which
the model loads it during the turn (capability id `domain-<name>`; a renamed domain is not kept
as loaded by the session, since the stored name no longer matches). A failed classification gives every domain as loadable. A
run resumed after an approval gets the same domains it had (`Suspended.domains`). The turn log
(`meta.mcp_domains`: picked, offered, loaded, unsorted, unreachable, classify_error) is the quiet
"Domains: …" line under the answer. Which capabilities a run loaded is read with
`pydantic_ai._deferred_capabilities.parse_loaded_capabilities`, a **private** import
(`agent/runtime.py`): a Pydantic AI upgrade can move it; `tests/test_mcp_turns.py` fails then.

**Summaries**: a summary has a domain list (`job_domains`; with a *Classify* button that
asks the decision model). A run gets exactly the enabled tools of those domains, all given
directly, nothing classified or loadable; the seeded summaries start with none.

**Check scripts** reach the MCP tools through the `mcp` command (see Security boundaries). If the tools are not
enough the model returns `missing_tools` and the run ends as `error` with "missing tools: …"
(the instructions tell it not to work around it through `bash`). `job_runs.mcp` keeps the run's
domains, unsorted tools and unreachable servers.

**The MCP tools page** (`frontend/src/pages/McpTools.tsx`): one card per domain with its tools
(on/off, read/write, server, the whole description, *Move to…* another or a new domain),
rename/describe/delete per domain, "Not sorted" on top when a sorting failed, a note per server
that could not be listed, search and filters (server, read/write, on/off), *Select all* /
*Deselect all* per card and for the page (under a search or filter they act on the tools shown
and say "shown"). Cards start open; the ones the owner collapses are remembered in that browser
by domain name (localStorage, `asm.mcp-tools.collapsed`); a search or filter opens every card
with matches without changing what is remembered.

**Changes since 0.7** (when the client was our own runner on the `mcp` 1.x SDK): transport by
URL instead of probing; one connection per run instead of a kept connection with backoff; names
`server_tool` instead of `server__tool`; whole descriptions instead of 400 characters; the
token budget (`mcp.max_inline_tool_tokens`) and the generic `mcp_list_tools` / `mcp_call` pair
are gone, so is the Tokens column in Settings; domains, classification, job domains and the
page are new. Own code in `mcp_client/` (all lines of its `.py` files): 1,391 at `8e70ddb`
(0.7.3, before the rework), 1,484 after 0.8.4, of which `domains.py`, `turn.py` and `api.py`
are new functions the old client did not have.

**Every run knows the date** (`agent/prompts.py` `now_line`): chat turns, job runs, the domain
classification and the model connection test get "Now: <weekday date time>, time zone …" in
the owner's zone (Settings → General, the host's by default) as a dynamic instruction, so every
model request has the time it runs at.

## Memory

Notes that outlive a conversation (`memory/`). The main model writes them: the chat and a summary
run that uses the main model get `memory_list`, `memory_read`, `memory_write` and
`memory_delete`; a note is created or updated by title (unique, case ignored), and the model can
change or delete only a note whose last writer is the model: an edit of the owner on the Memory
page makes it the owner's. Every note records the chat or the run that wrote it (kind, id,
label); the API tells whether that chat or run still exists, so the page links to it only then.

A note's **area** is the same thing a job's area is: MCP domains (`memory_note_domains`,
`job_domains`), not a second classification. A run that is not a summary on the main model (a
worker run) cannot write: it gets `memory_read`, which only opens notes filed
under the domains of that job, and the titles of those notes stand in its instructions. A job
without domains has no notes. Bodies are not put into a prompt, because a note has no size
limit; nothing limits the number of notes either, and nothing prunes or expires them. The sorter
of MCP tools keeps a domain that a note uses; deleting a domain only unfiles its notes.

The Memory page (`#/memory`, `#/memory/<id>`, `#/memory/<id>/edit`) lists, edits and deletes
notes through `GET /api/memory`, `PUT /api/memory/{id}`, `DELETE /api/memory/{id}`; each change
publishes `memory.changed` on the event stream.

## Storage (SQLite, `data/monitor.db`)

| Table | Holds |
|---|---|
| `kv` | settings (and backups), the automation switch, the chat audit list, small state |
| `jobs`, `job_runs` | check and summary definitions (script, note, params, schedule, timeout, notify, example and its hash); runs with status, status text or summary, findings, error, exit code, output, performance data, duration, period, tokens, trace turn |
| `summary_members` | the ordered checks of each summary |
| `chunk_summaries` | partial summaries of a long period (filled by the chunked summaries) |
| `proposals` | what the model proposes about a check, waiting for the owner (filled by the proposals feature) |
| `chat_sessions`, `chat_messages` | conversations |
| `chat_pending_runs`, `chat_pending_actions` | chat runs waiting for approvals |
| `actions`, `approval_batches` | the permanent audit log and approval groups |
| `telegram_batch_messages` | which Telegram message shows which approval |
| `llm_calls`, `llm_tool_calls` | model requests and tool calls (Logs page) |
| `app_log` | saved warnings and errors of the app log |
| `mcp_domains`, `mcp_tools`, `mcp_listings` | MCP domains; every listed tool with its domain, who placed it and a sorting error; the last listing of each server |
| `job_domains` | the MCP domains of each summary (`job_runs.mcp`: what a run had) |
| `memory_notes`, `memory_note_domains` | the notes of the main model (title unique ignoring case, text, who last wrote it: `model` or `owner`, the chat or run that wrote it) and the domains each note is filed under |

Retention: `storage.retention` for chats and summary runs, `scripts.run_retention` for check runs, `logs.*` for traces; actions and memory notes are never pruned.

## Security boundaries

The read-only shell is `chroot /host` plus the host's `env -i … prlimit … nice ionice setpriv
--reuid=2147483000 --clear-groups --inh-caps/ambient/bounding-set=-all,+dac_read_search
--no-new-privs -- bash -c CMD` (without `DAC_READ_SEARCH` in the container: no capability and the
`adm`/`systemd-journal` groups). The uid owns no host process, so it can signal nothing; the
host mount is read-only; `DAC_READ_SEARCH` reads but cannot open the Docker socket (connect
needs write permission); `docker` goes through a GET-only socket proxy. Measured on a simulated
host (Docker 29.8, WSL2, no AppArmor; the probe scripts live outside the repo): all reads above
work; writes (EROFS), signals to uid 1000, 65534 and PID 1 (EPERM), the real socket, proxy writes
(403), device/`/proc/sys`/`/sys` writes (EACCES), `nsenter` and `unshare` all fail, also when
the container has `SYS_ADMIN` and `SYS_PTRACE` (the sandbox's effective set stays `0x4`). Not
measured: `nvidia-smi`, a real AppArmor host.

systemd: `systemctl` fails in the sandbox (the system bus closes the connection after `Hello`
for the passwd-less uid; `/run/systemd/private` is 0700 root), so the systemd jobs read
systemd's Varlink socket (`io.systemd.Manager.Describe`, `io.systemd.Unit.List`; systemd ≥ 257)
and the journal. That socket is 0666 and also has `Reload`/`Reexecute`, which systemd checks
only through polkit (`reload-daemon`, admin authentication by default): the sandbox's guarantee
there rests on the host's polkit policy (measured 2026-11-18 on the live host, systemd 259).

**Check scripts and the `mcp` command.** A script is a program the owner or the model wrote, run
in the read-only sandbox above with its limits and the check's timeout; it sees only the
environment the monitor gives it (`env=`, secrets only the ones it declares). It has no MCP
client, so the monitor offers its MCP tools over HTTP: `POST /api/script-mcp/{server}/{tool}` on
the app's own port, called by the `mcp` shell function that is exported into the script's
environment (`BASH_FUNC_mcp%%`; `ASM_MCP_URL` and `ASM_MCP_TOKEN` for other languages). The token
is created when the run starts (`tokens.grant`), revoked when it ends and never valid again;
only tools the owner enabled that count as read are served, everything else is a 403 with a
short message, and every call is written to the MCP audit log as `script`. The API itself has no
authentication (it is meant for a trusted network), and the sandbox shares the container's
network, so a sandboxed process can reach all of it on localhost; the token guards only this
endpoint, and the host mount stays read-only. Runs of `POST /api/checks/test` are run the same
way and store nothing.

`nsenter` into PID 1 needs both `SYS_ADMIN` and `SYS_PTRACE` (measured: neither alone works).
Only the chat's main model can propose a root command; a person approves it unless the owner
chose `auto`.

## Not built, and why

- **Our own sandbox runtime**: bubblewrap 0.11 and `unshare` fail under Docker's default
  seccomp ("Creating new namespace failed"); with seccomp off they map the sandbox to real root.
  nsjail is not packaged in Debian trixie and needs the same calls. `setpriv` + `chroot` need no
  namespaces.
- **JSON-in-text tool calls** for models without native tool calling: Pydantic AI has none, and
  a wrapper model would be ~250 lines of our own. Such models are not supported.
- **A kept MCP connection, reconnects, backoff or a cache of failed servers**: one connection
  per run is what Pydantic AI's toolset does; a dead server costs its timeout per run.
- **Our own scheduler or Telegram client**: APScheduler and python-telegram-bot replaced them.
- **Collectors, reports, charts, health scores, the query planner**: removed in 0.7;
  the jobs do this with the shell.
- Small gaps kept: over HTTP+SSE an MCP call cut off by its timeout sometimes ends as
  "Connection closed" instead of "timed out" (a race in the transport); tool names the model invents are answered by Pydantic AI itself (no
  `llm_tool_calls` row); an endpoint that rejects `reasoning_effort` fails until the setting is
  `auto`.
