# AI Server Monitor

A self-hosted monitor for one Linux server. **Checks** are scripts (Nagios plugin format) that look at the
host in a read-only sandbox on their own schedules; **a language model reads what they printed**: summaries
turn the runs of a list of checks into one status, and you can ask the same agent anything in chat (web page,
Telegram or `/api/chat`). The model never changes a check; it proposes, and you approve.
It works with any OpenAI-compatible endpoint (Ollama, llama.cpp, OpenRouter, OpenAI...).

What it does:

- **Checks** are scripts that run without any model: one small area each (Docker containers, disk usage,
  journal errors, failed units, pending updates...). A run stores a status (`ok`, `warn`, `crit`, or `error`
  when the script could not look), a status line, findings and numbers. Fourteen examples come in a gallery;
  you can edit them, write your own, or have the model write one (**Write with AI**).
- **Summaries** on the *main* model: a summary has a schedule and an ordered list of checks; it reads every run
  of those checks since its previous run (in chunks that fit the model's context), looks again where it needs
  to, and writes one status. Two come in the gallery: *Health* every hour and *Daily* at 06:00. The worst of
  them is the overall status of the Dashboard and `/api/status`.
- **Proposals**: the chat and the summaries can suggest a better script, a new check, another schedule or
  switching a check off; you approve or reject on the Proposals page or with a Telegram button.
- **Chat** on the main model with a read-only `bash` tool on the host, `delegate` (hands a
  sub-task to the worker model), tools to list and read checks, test a script and propose changes, and the
  tools of the MCP servers you add.
- **Changes only with your approval**: when you ask the chat for a change, it proposes a root
  command (`bash_write`) or an MCP write; you approve it on the Approvals page or with a
  Telegram button, it runs, and the chat continues with the result by itself.
- **Telegram** bot (questions, `/status`, `/summary`, `/run`, approvals, proposals, results by each job's
  notify setting), a **Logs** page with every model request as sent and received,
  and CPU, RAM and NVIDIA GPU meters in the sidebar.

**The models must support native tool calling** (OpenAI-style `tools`). Settings → Main model →
**Test connection** checks the endpoint and the model, then runs the model the way a real run does (main:
the chat's instructions and tools; worker: a `delegate` sub-task's) and asks it to run `echo` with `bash`.
It passes only on a real tool call; a model that writes the call as text fails the test.
While it runs, the line under the button names the step it is on and counts the seconds; the **log** under
the result keeps every step with its time (each request, what the model did) and stays after the result.

- [Quick start](#quick-start) · [The compose file](#the-compose-file) · [Models](#models)
- [Jobs](#jobs) · [MCP servers](#mcp-servers) · [Using it](#using-it) · [Hardware meters](#hardware-meters) · [Security model](#security-model)
- [Settings reference](#settings-reference) · [Upgrading from 0.6.x](#upgrading-from-06x)
- [Troubleshooting](#troubleshooting) · [Development](#development) · [Design notes](docs/DESIGN.md)

## Screenshots

| | |
|---|---|
| [![Dashboard: one card per summary and every job's runs on a clock](docs/samples/ui/dashboard.png)](docs/samples/ui/dashboard.png) | [![Jobs: summaries and jobs with schedules, notify, last results, Run now](docs/samples/ui/jobs.png)](docs/samples/ui/jobs.png) |
| **Dashboard**: one card per summary, then every job's runs on a clock | **Jobs**: summaries and their jobs; turn them on and off, edit them, run one now |
| [![A run of the Health summary with its findings and the jobs it ran](docs/samples/ui/job-run.png)](docs/samples/ui/job-run.png) | [![Chat asking to approve a command on the host](docs/samples/ui/chat-approval.png)](docs/samples/ui/chat-approval.png) |
| **A summary run**: the headline, findings by severity, and its jobs in the order they ran | **Chat**: a change runs only after you approve the command |
| [![A prompt card: the model asks three questions and waits for the answers](docs/samples/ui/chat-prompt-card.png)](docs/samples/ui/chat-prompt-card.png) | [![Memory: the notes the model keeps, one open](docs/samples/ui/memory.png)](docs/samples/ui/memory.png) |
| **A prompt card**: the model asks you questions in the chat and waits; answer here or in Telegram | **Memory**: the notes the model keeps for itself and its jobs; edit or delete them |

## Quick start

Debian/Ubuntu (or any Linux) host with Docker and the compose plugin:

```bash
mkdir -p ~/ai-server-monitor && cd ~/ai-server-monitor
curl -fsSL https://raw.githubusercontent.com/drumslave-git/ai-server-monitor/main/docker/compose.example.yaml -o compose.yaml
docker compose up -d
```

1. Open `http://<server>:8080` → **Settings**. Changes apply on **Save**, without a restart;
   there are no config files.
2. **LLM servers** (`servers`): add each server once, with its URL ending in `/v1`
   (`http://ollama:11434/v1`, `https://openrouter.ai/api/v1`...) and its API key if it needs one. Press
   **List models** and type the context size of each model you use (see Models).
3. **Main model** (`llm`): pick the server and one of its models. Press **Test connection**.
4. Optional: **Worker model** (`worker`): a smaller model for `delegate` sub-tasks, on any of the
   servers. It is off until you switch it on (**enabled**, first in Connection); off, the main model does
   everything.
5. Optional: **Decision model** (`decision`): a small, fast model for the short yes/no and pick-one
   calls (which MCP domains a request needs, whether a command is read-only or write, sorting MCP
   tools into domains). It is off until you switch it on; off, the worker model makes them (the
   main model while the worker is off).
6. Optional: **Outputs** → Telegram (bot token, allowed chat ids);
   **MCP servers**; **Approvals** (whether changing commands are allowed).

The checks and summaries start on their schedules; **Jobs** → *Run now* runs one at once. **Jobs → Gallery**
adds more example checks.

Update: `docker compose pull && docker compose up -d`. To pin a version, change the image tag
(`ghcr.io/drumslave-git/ai-server-monitor:X.Y.Z`; tags `X.Y.Z`, `X.Y` and `latest`, amd64).

**There is no built-in login.** Keep port 8080 on your LAN, or put a reverse proxy with
authentication in front of it (Authelia, oauth2-proxy, basic auth...). Whoever can reach the
port can use the chat and approve changes. The live endpoints `/api/stream` and `/api/chat` are
server-sent events; they send `X-Accel-Buffering: no`, and if your proxy still buffers them,
disable response buffering for those two paths. Over plain HTTP/1.1 (no HTTP/2 proxy in front)
every open tab holds one connection for live updates and browsers allow six per host, so with
six or more tabs open the page stalls.

## The compose file

[`docker/compose.example.yaml`](docker/compose.example.yaml), line by line:

| Line | Why |
|---|---|
| `image: ghcr.io/drumslave-git/ai-server-monitor:latest` | The app: backend and web UI in one container. |
| `container_name`, `depends_on: docker-proxy` | A fixed name for `docker logs`; the proxy starts first. |
| `restart: unless-stopped` | Comes back after a reboot. Runs that a stop interrupted are rerun about a minute after the start. |
| `pid: host` | The container sees the host's processes, so `ps`, `top` and `/proc/<pid>` in the shell show the host. Also needed to reach PID 1 for approved changes. |
| `security_opt: apparmor=unconfined` | On hosts with AppArmor (Ubuntu) Docker's default profile blocks reading other processes under `/proc`. The mounts stay read-only. Hosts without AppArmor do not need it. |
| `cap_add: DAC_READ_SEARCH` | Lets the read-only shell read root-only files (`/var/log/*`, `/root`, `du` over every directory). It reads every file and writes none. Without it the shell still works as an unprivileged user with the `adm` and `systemd-journal` groups and says when a path was unreadable. |
| `# - SYS_ADMIN` / `# - SYS_PTRACE` | Only for **approved changes**: an approved command runs as root on the host through `nsenter` into PID 1's namespaces, which needs both (measured: either alone fails). Without them the chat only reads: `bash_write` is not offered and `/api/status` (`change_shell.reason`) says what is missing. The read-only shell keeps only `DAC_READ_SEARCH` either way. |
| `ports: "8080:8080"` | Web UI and API. |
| `DOCKER_HOST: tcp://docker-proxy:2375` | The shell's `docker` commands go through the socket proxy below, never the real socket. |
| `./data:/data` | Settings, jobs, runs, chats, the audit log: one SQLite file. **Back it up: it holds your API keys and tokens in clear text.** |
| `/:/host:ro,rslave` | The host's filesystem, read-only: the shell runs the host's own programs (`chroot /host`) on the host's files. `rslave` makes mounts added later visible. |
| `# gpus: all` | Uncomment to make an NVIDIA GPU visible to the shell (`nvidia-smi`; needs the NVIDIA container runtime). |
| `docker-proxy` (`tecnativa/docker-socket-proxy`) | Lets only GET requests through to the Docker socket (mounted `:ro`): containers can be listed, inspected, their logs read; nothing can be started, stopped or deleted. |
| proxy env `CONTAINERS`, `IMAGES`, `INFO`, `SYSTEM` | The API sections allowed: containers (state, stats, logs), images, engine info, disk usage (`docker system df`). |
| proxy env `DISTRIBUTION: 1` | Lets the `docker:updates` check ask Docker for the registry's digest of an image tag (`GET /distribution/<image>/json`; Docker contacts the registry, nothing is pulled). Without it every image shows as unknown with `403 Forbidden`. |

The container needs Docker's default capabilities `CHROOT`, `SETUID` and `SETGID` for the
shell sandbox: do not add `cap_drop: ALL`. Startup parameters that are not settings (the image
defaults fit the compose file): `ASM_DATA_DIR` (`/data`), `ASM_PORT` (`8080`), `ASM_HOST`
(`0.0.0.0`), `ASM_HOST_ROOT` (`/host`), `ASM_STATIC_DIR` (the built web UI).

## Models

First list your servers in **Settings → LLM servers** (`servers`): each OpenAI-compatible
`/v1` endpoint once, with its URL, API key, timeout and retries; a local Ollama or llama-server,
or a cloud API such as OpenAI, Anthropic or OpenRouter through its `/v1` endpoint. **List
models** fetches the server's `GET /v1/models`; type the context size of each model you use and
tick whether it reads images. The roles below and the benchmark judge then pick a server and one
of its models. *Pause during benchmarks* is meant for your own GPU servers, not for cloud APIs.

Three model roles:

| | Used for | Setting |
|---|---|---|
| **Main model** | chat, the summaries, chat titles | `llm` |
| **Worker model** | `delegate` sub-tasks from the chat and the summaries | `worker` (off by default; off or no model = the main model) |
| **Decision model** | the short internal yes/no and pick-one calls: which MCP domains a request needs, read-only or write marks on the commands of an answer, sorting MCP tools into domains | `decision` (off by default; off or no model = the worker model) |

- **Native tool calling is required** for the main and the worker model. The decision model only
  answers structured questions (its **Test connection** checks that); it never answers chat
  questions, asks you anything or files a change. There is no fallback for models that cannot call
  tools. A chat answer that is only a tool call written as text (e.g. `bash[ARGS]{...}`) is sent
  back once; written like that again it is stored with a note to pick another model. Nothing
  is ever run from text.
- *Max output tokens* counts a thinking model's reasoning too: keep it at 4096 or more (default
  16384). *Context size* is typed per model in the server's model table and is required for the
  main model and a worker model that is on: the app talks to the server only through `/v1`,
  which does not say how large the model's window is.
- A small local model (e.g. `gemma4:e4b` on Ollama) works as the worker; give the main model
  the best model you have, since it writes the summaries and talks to you.
- Cloud models: tool results (process names, container names, log lines, file contents) leave
  your network. Configured secrets and common credential formats are scrubbed first.

## Jobs

A **check** is a script that looks at the host and prints what it found. A **summary** is the main model's
write-up over the runs of a list of checks. The checks do the monitoring; no model runs for a check. The
Jobs page lists both, and "job" is the word for either.

### Checks

A check has a script, a schedule (an interval of 1 minute to 31 days, or a cron line, in the host's time zone
unless `general.timezone` says otherwise; none = it runs only when you start it), a timeout, a note, parameter
values, a Telegram **notify** setting and an on/off switch. Its runs are stored with the exit code, the whole
output, the performance data and the time it took.

**The script format.** The script is any program text that starts with a shebang line (`#!/bin/bash`,
`#!/usr/bin/env python3`). It is the Nagios plugin format:

- The **exit code** is the status: 0 `ok`, 1 `warn`, 2 `crit`. 3 (UNKNOWN), any other code, a timeout, a
  sandbox error, no output, or nothing but a status line (no findings and no numbers) is stored as `error`
  with the reason; exit 3 is for a script that cannot look (a tool is missing, a daemon does not answer).
- **Line 1** is the status text (it becomes the run's summary), optionally followed by `|` and performance
  data. The lines after it are the long text.
- **Findings** are long-text lines that start with `CRITICAL:`, `WARNING:` or `INFO:`; the lines under one,
  up to the next tagged line, are its evidence. A `warn` or `crit` run without a tagged line gets one finding
  made from its status text.
- **Performance data** are `label=value[unit];warn;crit;min;max` tokens (units `s`, `ms`, `us`, `%`, `B`, `KB`,
  `MB`, `GB`, `TB`, `c`; `U` for an unknown value; a label with spaces in single quotes), on line 1 after
  `|` or from a `|` in a long-text line to the end. They are stored with each run and drawn as charts on the
  check's page.
- A comment line `# param NAME=default description` declares a **parameter**: an environment variable that
  has your value from the check's page, or the default. `# secret NAME description` declares a **secret**: an
  environment variable with the value from Settings → Scripts, set only for a script that declares it. Names
  are upper case letters, digits and `_`, do not start with `ASM_` and are not one of the shell's own
  variables (`PATH`, `HOME`, `LANG`, `TERM`, `PAGER`, `SYSTEMD_PAGER`, `SYSTEMD_COLORS`, `DOCKER_HOST`). `//`
  and `--` work as the comment leader too. The output of every run is scrubbed of the secrets in Settings.
- The monitor sets `ASM_CHECK` (the check's slug; empty in a test run) and `ASM_SINCE` (when this check's
  previous run started, in epoch seconds; empty on the first run and in a test run), so a script can read only
  what is new since then.

**The sandbox.** A script runs in the same read-only sandbox as the chat's `bash` (see
[Security model](#security-model)): chrooted into the host mount as the unprivileged sandbox uid, with
`no_new_privs`, no file writes, `nice`/`ionice`, and the host's own programs. It reads the host's files,
journal and processes as the chat's shell does, and `docker` through the proxy. Its output is kept up to 32 MiB
(more is an error). A script's **timeout** is the one on its check, or `chat.command_timeout` when it is empty;
a run that goes over is stopped and stored as `error`.

**MCP from a script.** `mcp <server> <tool> ['{json arguments}']` prints the result of an MCP tool as JSON. It
needs `curl` on the host (7.55 or newer). The monitor offers the tools over HTTP on its own port
(`POST /api/script-mcp/{server}/{tool}`, reached as `127.0.0.1`); each run gets a token of its own
(`ASM_MCP_TOKEN`, with the address in `ASM_MCP_URL`) that is valid while the run runs and is removed from the
output. Only tools you switched on that count as *read* are served; a write tool, a tool that is off or an
unknown server is refused with a 403 and a short message, which the script prints. In scripts that are not
bash, call `bash -c 'mcp ...'` or post to `$ASM_MCP_URL` yourself.

**Gallery.** The app ships fourteen example checks and the instructions of two summaries. On a fresh install
and on the upgrade to 0.17.0 they are copied once as your own jobs; after that you change or delete them
and they never come back on their own. **Jobs → Gallery** shows every example with its script and adds a copy
(with its schedule and notify). When an example changes in a later release, its copies show *newer version in the
gallery* and **Update** replaces the script and the note (schedule, values, notify and the switch stay).

| Check | Schedule | Looks at |
|---|---|---|
| `resources:load` | every minute | CPU load, memory, swap and temperatures, the processes that use the most |
| `resources:gpu` | every minute | load, video memory and temperature of every NVIDIA GPU; a host without NVIDIA tools is fine |
| `docker:status` | every 5 minutes | containers that are not running as they should: unhealthy, restarting, exited with an error, paused or dead |
| `docker:resources` | every 5 minutes | CPU and memory of every running container, the disk space Docker uses |
| `systemd:failed` | every 5 minutes | failed systemd units and the state of the system, with the reason each unit failed |
| `docker:issues` | every 15 minutes | trouble inside the containers: error lines in their logs, restarts, out-of-memory kills |
| `journal:errors` | every 15 minutes | errors services logged to the journal since the previous run |
| `journal:kernel` | every 15 minutes | kernel warnings and errors since the previous run (out-of-memory kills, disk and hardware errors, crashed programs) |
| `journal:auth` | every 15 minutes | logins and failed login attempts since the previous run (SSH, sudo, su) |
| `storage:usage` | every 15 minutes | disk space and inodes of the host's filesystems, with the biggest directories of any that fill up |
| `systemd:timers` | every hour | whether the systemd timers ran and the services they start succeeded |
| `updates:packages` | daily at 05:00 | pending package updates on a Debian or Ubuntu host, and how old the package lists are |
| `updates:reboot` | daily at 05:00 | whether the server needs a reboot after updates, since when, and which packages asked for it |
| `docker:updates` | daily at 05:00 | newer images for the running containers; an image the registry could not be asked about is a warning |

The copies have notify `never`. Each script's thresholds are `# param` lines on its check's page (for
example `LOAD_WARN`, `SPACE_WARN`, `GPU_TEMP_WARN`). `docker:updates` declares the optional secrets
`DOCKER_HUB_USER` and `DOCKER_HUB_TOKEN`, which raise Docker Hub's rate limit.

**Write with AI** (on a new check or a check's page) and **Fix with AI** (on a failed run) start a chat with the
main model on that same page: Write with AI with what you ask for and the script in the editor, Fix with AI with the
script and what that run printed. It is an ordinary chat, in the chat list at once (*open it there* opens it in
Chat), and you keep asking in the box under it. The model writes the script by test-running it in the sandbox: on
the check's page each script it tries goes straight into the editor above, with its result under it as a **Test
run** shows one, while your other edits stay as they are. When you change the script yourself, your next message
takes it to the model as the file `script-in-the-editor.sh`. On a run's page, and in Chat, **open in the editor**
under a script that passed opens the check's editor with it (a new check's for a chat about none), the conversation
coming along. Nothing is saved until you save it in the editor. While the app is open, a page shows its last
conversation again; **new conversation** closes it there (it stays in Chat).
**Test run** runs the script in the editor once without saving anything.

### Summaries

A summary has one schedule (an interval or a cron line), an ordered list of checks and instructions for the
main model. It does not run its checks: they run on their own schedules. When it is due, it reads **every run of
its enabled checks in its period**, from the start of its previous run to now (the first run: one schedule
interval back, a day when it has no schedule). The runs of one check are rendered compactly and cut into
chunks that fit half of the main model's *Context size*; each chunk is summarized with one model call and
stored, stored chunk summaries that lie inside the period are reused, and several chunk summaries of one check
are merged the same way until one text remains. The summary agent then reads one text per check, the status of
each check's latest run, how many runs ended in each status and the previous summary. It may look again with
`bash` and `delegate`, may keep notes (see Memory) and may propose changes (below), and writes one status
(the worst status of the checks' latest runs), a headline, a line per check and the findings. A check that
had no run in the period, or only failed runs, is reported as not checked.

- A check can be in several summaries, or in none (it then keeps running and showing on the Dashboard).
- Each check and each summary has its own Telegram **notify** setting: `always`, `changed` (the status or the
  set of finding titles differs from the last run), `warn_crit` (status warn, crit or error) or `never`.
- The overall status (Dashboard, `/api/status`, Telegram `/status`) is the worst of the enabled summaries'
  latest runs.
- Chunk summaries and summary runs are kept as long as `storage.retention`; the runs of checks, with their
  output, as long as `scripts.run_retention` (7 days).

The two summaries of the gallery (main model, notify `changed`, the same instructions):

| Summary | Schedule | Reads |
|---|---|---|
| `summary:health` *Health* | every hour | the eleven checks above that are not only for Daily |
| `summary:daily` *Daily* | daily at 06:00 | `updates:packages`, `updates:reboot`, `docker:updates`, `docker:status`, `docker:resources` (the last two are in Health too) |

### Proposals

The model never changes a check. The chat and a summary run can **propose** a better script (`improve_script`),
a new check, another schedule or switching a check off; a script is proposed only after the model test-ran
exactly that script with `check_test`, and the test result is kept with the proposal. You decide on the
**Proposals** page (pending ones first; filter by status or check; the sidebar badge counts the pending ones,
a check's page shows a banner for its own), or in Telegram with **Approve** / **Reject** (and **Review**, which
opens the proposal in the web UI, when `outputs.telegram.web_url` is set). Approving applies the change through
the same checks as an edit of yours; a change that does not apply leaves the proposal `failed` with the
error. `GET /api/proposals[?status=]`, `GET /api/proposals/{id}`, `POST /api/proposals/{id}/approve|reject`.

### The pages

**Jobs** lists the checks (grouped by the part of the slug before the colon) and the summaries with their
last result, schedule, next run, notify and switch, and *Run now*; it filters from the address like the other
lists. A **check's page** has the script editor with
*Test run*, Write with AI, the parameters and secrets it declares (each secret shows *configured* or *not set*),
timeout, note, schedule, notify, charts of its numbers over the last day, its runs and its proposals. A
**run's page** shows the status, the findings, the numbers and the whole output, and **Fix with AI** when
the script failed. A **summary's page** shows its runs (the period each covered, how many chunk summaries were
reused and written), and its edit form has the list of checks, the instructions and the domains. The
**gallery** is `Jobs → Gallery`. The **Dashboard** has a card per summary and every check's and summary's runs
on a clock.

### In the chat

The chat has `checks_list` (every job with its schedule and latest status), `check_read` (a check's script, note,
parameters, latest runs and the whole latest output), `job_results` (the latest results of a job, or of every
enabled summary), `job_run` (run a check or a summary now and wait for it), `check_test` (run a draft script in
the sandbox) and `propose`. It cannot create or change a check except through a proposal.

### Rules

A rule acts on a check's results by itself, with no model call. It belongs to one check and is tested on each of
its runs once the run is stored. Its **conditions** all have to hold (none: every run): the status is one of
those ticked; a performance value compares (`<`, `<=`, `=`, `!=`, `>=`, `>`) with a number; the summary, the
output or the findings contain or do not contain a text. Its **actions** then run in order, and one that fails
does not stop the next:

- **Telegram**: a message to the allowed chats.
- **Pause LLM** / **Resume LLM**: the switch under Limits and switches. A pause asked for during a benchmark
  stays on after the benchmark ends.
- **Host command**: a command run as root on the host, recorded in the action log. Nobody is asked (you approved
  it by writing the rule), but `approvals.shell_changes` still decides: `off` refuses it, `approve` and `auto`
  run it.
- **MCP tool call**: one tool of an MCP server with its arguments, under that tool's policy: `suggest` only
  records it, `approve` and `auto` run it, and `mcp.dry_run` records it without sending it.

The texts of the Telegram, host command and MCP actions may name parts of the run: `{check}`, `{status}`,
`{summary}`, `{findings}` (one line each), `{output}` (the whole output) and `{perf.<label>}`. In a host command
they are never written into the command: each becomes a reference to an environment variable that holds the value
(`ASM_CHECK`, `ASM_STATUS`, `ASM_SUMMARY`, `ASM_FINDINGS`, `ASM_OUTPUT`, `ASM_PERF_1`...), written as
`"${ASM_OUTPUT}"` outside quotes, `${ASM_OUTPUT}` inside double quotes and here-documents and `'"${ASM_OUTPUT}"'`
inside single quotes, so the shell that reads the command never runs a value as code. What the command does with
it then is its own: handed to another shell (`ssh`, `bash -c`, `eval`, `xargs sh -c`) or read in arithmetic
(`$(( ))`, `[[ -eq ]]`, `let`), a value is code there. The command also gets `ASM_RULE` and `ASM_RUN`, and the whole
run (rule, check, run, status, summary, output, findings, perf) as one JSON document on stdin. Other text in braces
(`${VAR}`, awk's `{print $1}`) stays as written. A host command may be 4000 characters long, counted as it runs,
with the references; a value over about 128 KB is too long for the environment and the command fails to start.

**Rules** (`#/rules`, filtered by `?check=` and `?rule=`) lists the rules and their firings, each with the result
of every action. The editor's **Test** tries the rule on the check's latest run (or a run you pick) without running
anything: it shows which conditions hold and what each action would do, a host command with its variables. A
check's page lists its rules. In the chat, `rule_draft` writes a rule for you to save. Firings are pruned with the
check runs.

`GET /api/rules[?check=]`, `POST /api/rules`, `GET|PATCH|DELETE /api/rules/{id}`,
`GET /api/rules/firings[?rule=&check=&limit=]` (limit 1–200), `POST /api/rules/test` (`check_slug`,
`conditions`, `actions`, optional `run_id`). The stream sends `rule.fired` (`firing_id`, `rule_id`,
`check_slug`, `status`: running, ok or failed).

### Limits and switches

Settings → Jobs: `max_concurrent_runs` (how many **summary** runs may use the models at once; 1 = runs that come
due together wait for each other, right for one GPU) and `max_steps` (Advanced: the step guard of a summary
run). Check runs are scripts and are not limited by them. A summary run has no time limit: it ends when the
model makes no progress for its `no_progress_minutes` (Settings → Main model → Output and limits), or on Stop. Settings →
Scripts holds the secrets and the retention of check runs.

**Pause LLM** (the switch in the foot of the rail, or the phone bar; `/pause` and `/resume` in
Telegram) keeps the models from being used by themselves. While it is on, scheduled summaries do
not start and the scheduled summaries in flight are cancelled (stored as error "LLM paused");
every page shows an **LLM paused** notice with a **resume** button. Checks are scripts, so they keep
running on their schedule, and so do pruning, approval sweeps and approved commands waiting in the
queue. What you start keeps working: the chat, Explain, *Run now*, asking the model to write a
script and the Telegram bot. After **resume** a summary whose time passed meanwhile is not caught
up: it runs at its next scheduled time, and its period covers the gap. The switch survives a
restart. A benchmark run on a server with *Pause during benchmarks* on turns it on and keeps it on
until the run ends (see Benchmarks).
`GET /api/automation`, `POST /api/automation/pause|resume` (resume answers 409 during such a benchmark);
the switch is also in `/api/status`, and the stream sends `automation.changed`.

## MCP servers

Settings → **MCP servers** adds remote MCP servers (Streamable HTTP or the older HTTP+SSE; no
stdio programs; tools only). `transport: auto` is chosen by the URL: a path ending in `/sse` is
HTTP+SSE, anything else Streamable HTTP; nothing is tried first. **Load tools** (**Reload tools** once loaded) is the setup step of a server: it connects with the form
as it is, lists the tools with their whole descriptions and sorts new ones into domains; when it
fails it says what the server answered (`HTTP 401 Unauthorized to POST /mcp`, `HTTP 404 Not
Found …` with the path tried, connection refused, DNS lookup failed, TLS failed, no answer
before the timeout). While it runs, the line under the button names the step it is on (connecting, each
request to the server and its answer, the sorting of new tools) and counts the seconds; the **log** under the
result keeps every step with its time, also when the load fails. Tokens and keys are never in it. Before the
tools are loaded, the server's **Tools** group says how many are on; they are switched on and given their own
policy in the list that Load tools opens.

- **Sign in with OAuth** (Home Assistant's MCP Server integration, and any server that follows
  the MCP authorization spec): set **Auth** to `oauth` on the server, save, then press
  **Connect**. The browser goes to the server's login page; after you agree it comes back to
  Settings → MCP with the server shown as *Connected*. The app keeps the login in its database
  and refreshes it by itself; **Disconnect** forgets it. A login belongs to the saved URL: while
  the URL in the form is another one, the server says *url not saved* (and Load tools says
  whose the saved login is) until you save and press **Connect** for the new URL. The address the server sends the
  browser back to is the one your browser uses for this app (behind a TLS proxy the proxy must
  send `X-Forwarded-Proto` and `X-Forwarded-Host`). Over `https` the app identifies itself with
  a small client document it serves at `/oauth/mcp/client.json` (Home Assistant needs this);
  the **MCP server fetches that document itself, so a login proxy in front of the app must let
  `/oauth/mcp/client.json` through without a login**. Only `/oauth/mcp/callback` is opened by
  your own browser, which is already logged in at the proxy, so it needs no exemption. Over
  plain `http` the app registers itself at servers that allow that.
- **On / off and read / write**: only the tools you switch on are offered (in Settings or on
  the MCP tools page). A tool is *read* when the server marks it `readOnlyHint` and you did not
  override its kind; reads run at once. Everything else is a *write* under the server's policy
  (`suggest`, `approve`, `auto`; per-tool overrides; `mcp.dry_run`), see
  [Security model](#security-model).
- **Domains**: the main model sorts the tools into domains, areas you ask about (an app, a
  device), not servers. It sorts new tools after a Load tools, after a save, at the start of a run
  when a server lists new ones, and when you press **Sort into domains…** on the MCP tools page.
  Your own moves and domain texts stay unless you ask to redo them. Deleting a domain sends its
  tools back to sorting; a server renamed in Settings is sorted afresh (your placements under
  the old name are gone). A tool whose sorting failed is listed under *Not sorted* with the
  reason and is not offered.
- **Chat**: the decision model picks the domains each question needs; their tools are given to
  the main model, which can load any other domain during the answer (`load_capability`);
  domains loaded earlier in the conversation stay. The line under the answer says which
  domains it had, and which servers could not be reached.
- **Summaries**: a summary's edit form has **Domains** (with a **Classify** button) that set the domains it
  gets; a run gets exactly their enabled tools. When those are not enough the run ends as `error` with
  "missing tools: …". Checks have no domains: a script calls MCP read tools itself with `mcp`.
- **MCP tools page**: one card per domain with its tools (on/off, read/write, server, the whole
  description, *Move to…*), rename, describe or delete a domain, search and filters,
  **Select all** / **Deselect all** (under a search or filter: **Select shown** / **Deselect
  shown**, only the tools shown). Collapsed cards are remembered in your browser; a search or
  filter opens every card with matches.
- The model sees a tool as `<server>_<tool>` with its whole description; there is no token
  budget. A server that does not answer costs its timeout once per chat turn or job run (all
  servers are connected in parallel) and gives no tools for that run.

## Using it

- **Dashboard** — one card per enabled summary (its status, headline, finding counts, last and
  next run, *Run now*), every job's and summary's runs on a clock, and the findings of the summaries'
  latest runs. **Jobs** — the
  checks and summaries with their last results, a check's page (script, test run, numbers, runs),
  a run's page (status, findings, numbers, the whole output), the gallery and *Run now*.
  **Proposals** — what the model suggests, to approve or reject.
- **Explain** — on the Dashboard's summary cards and the run view of the Jobs page, the run as a
  whole and every finding have an *Explain* button. It opens a new chat in which the main model
  gets the run's source data (the job and what it checks, the run, its findings with their
  evidence, the commands it ran with their output, and for a check its script's output) and
  explains in detail what it means, why it matters, the likely causes, how to confirm it and
  what you can do. It may look at the current state with read-only commands; keep asking
  in the same chat. The result messages in Telegram have the same button.
- **Chats the app starts** (Explain, Write with AI, Fix with AI) are in the chat list at once, named
  like `Disk space Explanation 2026-12-06 14:05`, `Disk space Script …` or `Disk space Fix …`; after
  the first answer the main model gives the chat a proper name.
- **Chat** — ask about the server ("what is using the most disk?"). Answers stream in; each tool
  call is shown with its command and output. The model sees the whole conversation (see *Long
  conversations* below). Commands in an answer have a **Run** button: **Run** for a command
  marked `# [read-only]` (read-only shell), **Run (changes the server)** for `# [write]` and
  **Run (may change the server)** for an unmarked one (both run as root on that click, logged
  in Approvals). The model does not write these marks itself: one extra call of the decision model
  labels every command without a valid mark before the answer is stored, and a mark line the
  model put outside a code block (shown as a heading) is turned into plain text. When the model
  fails in the middle of a turn ("The language model failed: …"), the error is stored with the
  conversation after the tools it had run, so a reload and the history still show it; the model
  is not given it back as an answer.
- **Long conversations** — there is no setting for how many messages the model sees: the chat sends
  the whole stored conversation, and when a model request would fill more than 85 % of the
  model's context window, the app compacts it instead of cutting it off. Old tool results are
  cleared first (no model call); if that is not enough, the older messages are replaced by a
  summary the worker model writes (the first message and the most recent ones stay as they are).
  This applies to every agent run: the chat, the worker's sub-tasks and the summaries. The window is
  the *Context size* you type on the model's row in Settings → LLM servers (the window as it is set on your server,
  e.g. Ollama's `OLLAMA_CONTEXT_LENGTH` or the model's `num_ctx`, llama-server's `-c`). The app never
  reads it from the server. It is required once a model is set: without it the model counts as not
  configured, and Settings shows *Required* next to the field and refuses the save. The decision
  model needs none. One tool result may take at most
  a tenth of the window. A longer one is not cut: it is kept whole for the conversation (in a job
  run, for the run) under an id, `r1`, `r2`, …, and the model gets its size, its shape when it is
  JSON, its first part and the id. The model reads the rest by giving the id to `bash` as `stdin`
  (`jq`, `grep`, `awk`, `sed -n`, `python3`), or hands it to a `delegate` sub-task. The chat's
  instructions list the conversation's kept results, one line each, and the tool's row in the
  chat says "kept whole as r3 · 123,456 chars". A branch keeps the results kept up to where it
  branches, under the same ids. A long output of a command you run with an answer's run button is
  kept the same way, and an approved MCP call's result and an approved command's output are stored
  whole in the action's record. The summary lives only in the run
  (the stored conversation is not changed), so a long conversation is summarised again, with
  one worker-model call, on each turn that is over the limit. The room for the answer is the
  rest of the window: a *Max output tokens* near the window size leaves little for the
  conversation to grow into before it is compacted.
- **Questions from the chat model** — when the model needs a decision or a fact only you have
  ("which disk?"), it asks with the `ask_owner` tool (chat only; no job has it): one question per
  call, a single choice, a multiple choice or a free text (the tool's parameters are the flat
  `question`, `kind` and `options`); the choice questions also take an *own answer*. To ask
  several things the model calls the tool several times in one response, and every call is its own
  card. A card stands in the conversation and the run waits, for as long as it takes, and
  continues with your answers when you have answered every card. Answer in the web chat (**send
  answers**, enabled once the card has an answer) or in Telegram: the options are inline buttons
  (a multiple choice toggles them and ends with **Send**), a free text or an own answer is a reply
  to the card's message, and a single-choice or free-text card is answered by the tap or the
  reply. Answered in either place, the card is closed in
  both and shows what was answered and where. An open card and its waiting run survive a restart.
  When Telegram refuses the card (the bot was blocked, the chat is not found, no connection), the
  open web card says so in one line, "Not sent to Telegram: …", with Telegram's own error; the
  card stays answerable in the web chat, and the line goes away when a later send (after a
  restart) goes through.
- **Memory** — notes that outlive a conversation. The main model keeps them itself: in the chat
  and in a summary run that uses the main model it has `memory_list`, `memory_read`,
  `memory_write` (a new note, or an update of one it wrote) and `memory_delete` (its own notes
  only). The chat and a summary run see the titles of all notes in their instructions and open a
  note when they need it. The **Memory** page lists the
  notes (title, areas, when it changed) with a search and an area filter; a note shows its text,
  its areas, and the chat or run that wrote it as a link. You can edit a note (title, text, areas)
  or delete it. A note you edited is yours: the model can read it but not change or delete it.
  Nothing limits how many notes there are or how long they are, and retention does not remove
  them. `GET /api/memory`, `PUT /api/memory/{id}`, `DELETE /api/memory/{id}` (migration `0025`).
  Notes are kept in the database; the tool calls are in the chat audit.
- **Benchmarks** — tries models on the same scenarios against a fake server with invented data
  (never your server's) and tells which role each one fits. **New run**: tick models of the
  servers in Settings → LLM servers, each listed with what in the app uses it (the order you tick them
  is the run order), and start. The judge is a server and one of its models, picked in Settings →
  Benchmarks; a run with a chat model is refused (409) while the judge's server or model is not in
  Settings. Each chat model gets its **context size** beside it: the size its server gives the model in
  Settings → LLM servers, which you can override for the run (the scratch app is sized from it; a
  decision model needs none, and the page and the export show it). Models run one after another; the
  app unloads nothing between them. Per model the
  page shows a score per category (hard checks on commands, tool calls, cards and change requests, plus
  the judge's rating of the answers in the dialogs), speed (tokens/s, time to first token, wall
  time, requests) and a verdict **worker / main / change filing** with its reason: a role fits when
  every category it needs reaches the pass score (`benchmark.pass_score`); speed is not part
  of the verdict. **Thinking levels** (auto, none, low, medium, high; all ticked by default):
  every scenario is played at each level ticked, and every level has
  its own scores, speed and verdict (`reasoning_effort` is sent as the level; auto sends
  nothing). Every ticked level is played whether or not the model thinks. A table per level shows the score, the share of
  scenarios that pass, the median time of a scenario, tokens written, characters of reasoning
  and how many answers were empty, cut off by the output limit, or failed. A run from before
  levels shows as one level "as configured" (migration `0031`). **Attempts per scenario** (3 by
  default, 1 to 10): every scenario is played that many times at each level, one pass over all
  scenarios after the other, with the model not unloaded between them; the scores, the speed and the table per
  level show the median over the attempts with the lowest and highest in brackets (counts of
  empty, cut off and failed answers add up over all attempts), the verdict comes from the median,
  and a scenario opens into its attempts. A run from before attempts counts as played once
  (migration `0032`). Every result is kept per model and server, so a model run again is a new result
  beside the old one (migration `0040`). **Compare results**: the list shows the results per server and
  model, a result's run, status, start, levels, attempts and scenarios in a column each; ticking a model's
  row takes its newest result, and its older results are rows under it that its chevron opens, each with the model's
  name and server as its own row shows them.
  Two or more results show their setup, verdicts, scores per category, speed, levels and every scenario
  side by side, a column to each result at each level. Results are compared over the scenarios they all
  played, and the rest are listed apart; results with no scenario in common are refused (400 with
  `{"code": "NOTHING_SHARED", "message": ...}`). `GET /api/benchmarks/results`,
  `GET /api/benchmarks/compare?ids=1&ids=2` (result ids) and `GET /api/benchmarks/compare/export?ids=...`.
  A model opens to every scenario (under its level) with its checks, the judge's reason and the transcript.
  A run pauses the app only when one of its servers has *Pause during benchmarks* on (your own GPU
  servers, not cloud APIs): then the LLM is paused (**Pause LLM** is on, scheduled summaries wait),
  resume is off and the host's hardware is sampled while each level plays; when the run ends the switch
  goes back to what it was, also after a crash or restart. Nothing else is held back. `/api/automation`
  says whether the running benchmark pauses the app (`pauses` in its `benchmark` field). **Stop** ends a
  run at once, **Delete** removes it. The scenarios are YAML files in the repo
  (`backend/ai_server_monitor/benchmarks/`), not editable in the app. `GET /api/benchmarks/setup`,
  `/backends`, `/runs`, `/runs/{id}`, `/models/{id}`, `POST /api/benchmarks/runs` (answers 202; 409
  while a run is in flight, when the judge is not in Settings, or, for a run that pauses the app, while a
  chat answer or a summary run is in flight), `POST /runs/{id}/stop`, `DELETE /runs/{id}` (migration `0027`).
- **Approvals** — what waits for your decision, and the permanent audit log of every action
  (`GET /api/approvals`, `GET /api/actions`, one action at `GET /api/actions/{id}`).
- **Logs** — every request to a model exactly as sent and received (messages, tool definitions,
  answer, reasoning, token counts, timings), a timeline per chat question and per job run, and
  the app's own log with a live tail. Secrets are removed from what is stored; limits are in
  Settings → Logs.
- **Telegram** — write a plain question to chat. Commands: `/status` (the overall status, one
  line per enabled summary with its status and headline, then one line per job), `/jobs` (every
  job: on or off, next run), `/run <job>` (runs it and answers when it is done), `/summary`
  (buttons to pick an enabled summary to run now; `/summary health` or `/summary summary:health`
  runs that one and answers when it is done), `/approvals`
  (open requests with buttons), `/pause` and `/resume` (the **Pause LLM** switch), `/new` (fresh conversation), `/id` (this chat's id; works in any
  chat, also before it is allowed), `/help`. The result of a summary or of a check
  (status, headline, warnings) goes to every allowed chat as that job's **notify** says:
  `always`, `changed` (when the status or the warnings differ from its last run; for a check, the
  status or the titles of its findings; the default for a summary), `warn_crit` (status warn, crit
  or error; the default of a new check in the form) or `never` (the gallery's copies). A proposal is
  one message with **Approve** / **Reject** (and **Review** when `outputs.telegram.web_url` is set).
  Each approval is one message with **Approve all** / **Reject all** (and
  **Review** when `outputs.telegram.web_url` is set); it is edited to the outcome, also when you
  decide in the web UI. A conversation starts fresh after `outputs.telegram.new_session_after`
  (6 h) of silence or with `/new`.
- **Chat API** — `POST /api/chat` with `{"message": "...", "session_id": "..."}` answers as a
  server-sent-event stream (`POST /api/chat/explain` with `{"run_id": 12, "finding": 0}` starts an
  explain conversation the same way); `GET /api/chat/sessions[/{id}]`, `DELETE /api/chat/sessions/{id}`.
  `GET /api/chat/audit` lists the commands and MCP calls the chat made. `GET /api/status`,
  `GET /api/jobs`, `GET /api/jobs/{slug}/runs` give the job picture.

## Chat attachments

Files can be attached in the web chat (paperclip, drag and drop, paste) and in Telegram
(documents and photos; the caption is your message). Two kinds are taken, decided by the content,
not by the file name: **text** (UTF-8, SVG included) and **images** (PNG, JPEG, WebP, GIF).
Anything else is refused with the reason, before the model is asked. PDFs are not taken.

- **Where the files are kept:** `<data dir>/attachments/<chat id>/<attachment id>/<file name>`,
  with your message in the chat database. They are deleted with the chat (and with the chat
  retention prune, `storage.retention`, which also removes folders that belong to no chat).
- **What the model gets:** text that fits (one tool result's share of the context window) goes
  into the message whole, in a code fence. Longer text is never cut: the model is told the path
  and reads what it needs with the shell (`tail`, `grep`, `wc`, `sed -n`). Images go to the main
  model as images; if it cannot read them, the chat says so before sending. Tick **Reads images** on the
  model's row in Settings → LLM servers when it does (the app does not ask the server). Some servers take only PNG,
  JPEG and WebP, so a GIF may be answered with the server's own error.
- **Long text needs a data folder the shell can see.** The shell works in the host root
  (`/:/host:ro` in the compose file), so the data folder must be on a disk that shows there: the
  compose file's `./data:/data` is, and so is a named volume (Docker keeps it on the host's disk);
  a tmpfs is not. If the shell cannot see the stored files, a text too long for the message is
  refused with that reason.
- **Reverse proxy:** the upload is one request with the files in it, and the app sets no size
  limit of its own. A proxy may: nginx refuses bodies over 1 MB by default
  (`client_max_body_size`), so raise it there.
- **Telegram:** a bot can download files up to 20 MB; a bigger one is answered with what Telegram
  says. An album arrives as separate messages and each one is its own turn.

## Hardware meters

The sidebar of every page (at phone width, the top bar) shows the CPU use in %, the RAM in use
of the total, and for each NVIDIA GPU its use in % and its video memory (VRAM) in use of the
total; with several GPUs they are numbered from 0 as `nvidia-smi` numbers them. The page asks
every 5 seconds while it is visible.

- The values are read when the page asks and nothing is stored: there is no history and no
  log entry for them.
- CPU and RAM are the whole machine's: the container reads the kernel's figures, so a memory or
  CPU limit set on the container does not change them (checked with a container limited to
  512 MB and one CPU: it showed the machine's full RAM, and its CPU use rose when another
  container loaded the CPU).
- GPU meters appear only when `nvidia-smi` answers in the read-only host shell (the line
  `# gpus: all` in the [compose file](#the-compose-file)); without it there are no GPU meters
  and nothing else changes. NVIDIA only: other GPUs are not shown.
- `GET /api/hardware` gives the same reading as JSON: `cpu_percent`, `ram_used`, `ram_total`
  (bytes) and `gpus` (`name`, `util_percent`, `vram_used`, `vram_total`).

## Security model

**The read-only shell** (`bash`, used by the chat, the summaries and `delegate`; every check
script runs in the same sandbox) runs the host's own bash and programs on the read-only host
mount, as a dedicated uid (2147483000) that owns no host
process, with `no_new_privs` and at most the `DAC_READ_SEARCH` capability, under `prlimit` (CPU
time, 4 GiB address space, no file writes, at most 512 processes), `nice`/`ionice` and a time
limit (`chat.command_timeout`, the model may ask for up to its model's no-progress minutes).
Measured in a simulated host (Docker 29.8 on WSL2, `pid: host`, the compose file above; GPU commands were not
tested):

- It **can** read every file (with `DAC_READ_SEARCH`; without it, what the `adm` and
  `systemd-journal` groups may read), `journalctl`, `ps`/`top` over all host processes, the
  host's listening ports from `/proc/1/net/tcp`, and `docker ps/logs/inspect/stats/system df`
  and the registry digest of an image (`curl` to `/distribution/<image>/json`)
  through the proxy; pipes, subshells and redirection to `/dev/null` work. On systemd 257 or
  newer it reads the system state and the failed units from systemd's Varlink socket
  (`varlinkctl` on `/run/systemd/io.systemd.Manager`; measured on Ubuntu 26.04, systemd 259).
- It **cannot** write, delete or create any host file (read-only mount), signal any process
  (also not PID 1 or `nobody`'s), open the real Docker socket, change anything through the
  Docker proxy (403), write to devices, `/proc/sys` or `/sys`, enter other namespaces
  (`nsenter`, `unshare`) or see which process owns another user's socket (`ss -p` needs
  `SYS_PTRACE`, which the sandbox never has).
- It cannot use `systemctl`: the system D-Bus accepts the sandbox uid's authentication and
  then closes the connection at `Hello` (measured; the uid has no passwd entry on the host),
  and systemctl's direct socket `/run/systemd/private` is root-only. Giving the sandbox a
  uid with a passwd entry (`nobody`) would let it signal `nobody`'s processes, so the systemd
  checks use Varlink and the journal instead.
- The Varlink socket is open to every local user and also offers `Reload` and `Reexecute`.
  systemd guards those with polkit (`org.freedesktop.systemd1.reload-daemon`, which needs an
  administrator's authentication by default), which a sessionless sandbox cannot give; this
  was read in systemd's source, not tried on a live host. A host with a polkit rule granting
  that action to all users would let the read-only shell reload systemd (not change units).

Every command a chat runs is in `GET /api/chat/audit` and in the Logs page; a summary's commands are
in its run's trace, and a check's whole output is in its run.

**Approved changes** (`approvals.shell_changes`): only the main model in chat has `bash_write`,
never the summaries, the scripts or the worker model. With `approve` (default) every command waits for you on the
Approvals page and in Telegram, and expires after `approvals.approval_ttl` (1 day); with `auto`
it runs without asking; `off` removes the tool. An approved command runs **as root on the host**
(nsenter into PID 1's namespaces) and can do anything root can, so read it before you approve.
The approve button answers at once; the command runs (up to `chat.command_timeout`), its exit
code and output go into the permanent audit log, and the chat continues with them.

**MCP tools** ([MCP servers](#mcp-servers)): a tool
is *read* only if the server marks it `readOnlyHint` and you did not override it; reads run at
once. Everything else is a *write* under the server's policy: `suggest` (recorded, never run),
`approve` (default: waits for you) or `auto`, with per-tool overrides and the
`mcp.dry_run` switch. In a summary run a write call is only filed under that policy; the run
does not wait for it. A check's script can only call read tools (`mcp` refuses the others). The
calls of one chat answer wait as one approval: one card in the chat with **Approve all** /
**Deny all**, a checklist on the Approvals page. **Approve for this whole
answer** also approves every later call of the same tool the model makes until that answer is
finished (a model usually asks for a few at a time, so 180 removals are one click, not 180);
each call is still listed in the card and the audit log, and the next question asks again. A
call that failed shows the server's reason in the card.

**Untrusted text and secrets**: log lines, command output and tool results are passed to the
model as delimited data; a model can only *request* an action, and your settings decide what
happens. Configured secrets, secret-looking fields and common credential formats are scrubbed
from tool results and from stored logs. Keys and tokens are stored in clear text in `data/` and
shown as `********` in the UI and API. Telegram serves only the chat ids you list, and button
presses carry a signature.

## Settings reference

Generated from the code by `python scripts/gen_settings_docs.py --write` (`--check` fails when it
is out of date). Durations are written like `30s`, `5m`, `6h`, `30d`, `1h30m`. Defaults are the
values a fresh install starts with.

<!-- settings-reference:start (generated by scripts/gen_settings_docs.py) -->

### General (`general`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `general.log_level` | debug / info / warning / error | `info` | Log verbosity of the service. |
| `general.language` | string | `en` | Language of chat answers and Telegram messages. |
| `general.root_font_size` | number | `16` | Text size of the web UI in pixels: the root font size every text of the page is sized from (the big headings too). Applies on every device that opens the UI. |
| `general.docker_url` | string | empty | Docker API the shell's `docker` commands use, e.g. tcp://docker-proxy:2375 or unix:///var/run/docker.sock. Empty = $DOCKER_HOST (set by the compose file), else the local socket. |
| `general.timezone` | string | empty | Time zone of cron schedules, e.g. Europe/Berlin. Empty = the host's own time zone (its /etc/timezone or /etc/localtime), UTC when that cannot be read. |
| `general.instructions` | string | empty | Your standing instructions for the model, in your own words: how this server is run, what matters to you, how answers should look. Added after the built-in instructions of the chat, its worker and summaries. Empty = nothing is added. |

### LLM servers (`servers`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| **servers.servers** | list of groups | empty | Each server: its URL and key, and its models with their context size. |
| `servers.servers[].name` | string | required | A short name of your choice, unique among the servers; the roles pick a server by it. |
| `servers.servers[].base_url` | string | required | OpenAI-compatible API base URL, e.g. http://ollama:11434/v1, http://llama:8080/v1, https://api.anthropic.com/v1, https://openrouter.ai/api/v1. |
| `servers.servers[].api_key` | secret | empty | API key, if the server needs one. |
| `servers.servers[].timeout` | duration | `3m` | Per-request timeout. Local models on CPU can be slow. |
| `servers.servers[].max_retries` | integer (min 0, max 10) | `2` | How many times a failed model request is retried before giving up: no answer, a timeout, a temporary error of the server (HTTP 408, 409, 429, 5xx), or an answer that breaks off part-way. A tool call the model asked for is never run again because of it. When the chat's own answer breaks off after its first words are shown, the chat drops them and the answer starts again. |
| `servers.servers[].pause_during_benchmarks` | boolean | off | Pause the app's own use of the language model while a benchmark runs on this server, so the measurements have the server to themselves. On for your own GPU servers, off for cloud APIs. |
| **servers.servers[].models** | list of groups | empty | The models of this server the app uses, with their context size. The server's own list (GET /v1/models) is shown next to them; type a context size to add one. |
| `servers.servers[].models[].name` | string | required | Model name as the server lists it (GET /v1/models), e.g. qwen2.5:14b. |
| `servers.servers[].models[].context_size` | integer | empty | The model's context window in tokens, as configured on the server (Ollama: OLLAMA_CONTEXT_LENGTH or the model's num_ctx; llama-server: -c). The app never reads it from the server: it sizes compaction, tool results and Explain with it. A model without it cannot be picked for a role. |
| `servers.servers[].models[].reads_images` | boolean | off | Tick it if the model reads images (a vision model); the chat then takes image attachments when it is the main model. The app does not ask the server. |
| `servers.servers[].models[].structured_output` | json_schema / tool_call | `json_schema` | How the short helper calls get their structured answer from this model: picking the MCP domains a chat question needs, marking the commands of an answer read-only or write, sorting MCP tools into domains and the benchmark judge's ratings. json_schema = the request carries the JSON schema (response_format) and the server holds the model to it; tool_call = the model is asked to call a final_result tool, which small models sometimes skip by answering in prose. Pick tool_call if the server rejects response_format (the Test connection button says so). Chat answers and job runs are not affected. |

### Main model (`llm`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `llm.max_output_tokens` | integer (min 64) | `16384` | Maximum tokens per answer, counting a thinking model's reasoning too. Too low and a model that thinks long runs out before it writes the answer (shown as an error). |
| `llm.reasoning_effort` | auto / none / low / medium / high | `auto` | How much a thinking model reasons before answering chat questions, sent as the API's reasoning_effort (left out from then on if the endpoint rejects it). auto = not sent, the model decides; none = no thinking (fast, shallower); low / medium / high = as the model supports. Short helper calls (chat titles, tests) always ask for none. |
| `llm.temperature` | number or auto | `auto` | Randomness of answers: 0 is the most predictable, higher is more varied. auto = not sent, so the model's own default applies. |
| `llm.top_p` | number or auto | `auto` | Nucleus sampling: only the most likely words that together cover this share of the probability are considered. auto = not sent, the model's own default applies. |
| `llm.top_k` | integer or auto | `auto` | Only the this-many most likely words are considered at each step (0 = no limit). auto = not sent, the model's own default applies. Sent as `top_k` in the request body; a `top_k` written by hand in Extra body wins over this field. Not every endpoint honours it. |
| `llm.no_progress_minutes` | integer | `10` | How long a run may stay silent - no text, no thinking, no tool call and no tool result - before it is stopped, however far it has come (there is no step or time limit besides it, and the Stop button). A model still reading a long prompt counts as silent, and so does a tool that runs this long without a result. |
| `llm.extra_body` | map | empty | Extra provider-specific request fields (JSON), passed through verbatim. |
| `llm.server` | string | empty | The server the model runs on, from Settings → LLM servers. Empty = LLM not configured. |
| `llm.model` | string | empty | The model, one of the server's models with a context size. |

### Worker model (`worker`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `worker.max_output_tokens` | integer (min 64) | `16384` | Maximum tokens per answer, counting a thinking model's reasoning too. Too low and a model that thinks long runs out before it writes the answer (shown as an error). |
| `worker.reasoning_effort` | auto / none / low / medium / high | `auto` | How much a thinking model reasons before answering chat questions, sent as the API's reasoning_effort (left out from then on if the endpoint rejects it). auto = not sent, the model decides; none = no thinking (fast, shallower); low / medium / high = as the model supports. Short helper calls (chat titles, tests) always ask for none. |
| `worker.temperature` | number or auto | `auto` | Randomness of answers: 0 is the most predictable, higher is more varied. auto = not sent, so the model's own default applies. |
| `worker.top_p` | number or auto | `auto` | Nucleus sampling: only the most likely words that together cover this share of the probability are considered. auto = not sent, the model's own default applies. |
| `worker.top_k` | integer or auto | `auto` | Only the this-many most likely words are considered at each step (0 = no limit). auto = not sent, the model's own default applies. Sent as `top_k` in the request body; a `top_k` written by hand in Extra body wins over this field. Not every endpoint honours it. |
| `worker.no_progress_minutes` | integer | `10` | How long a run may stay silent - no text, no thinking, no tool call and no tool result - before it is stopped, however far it has come (there is no step or time limit besides it, and the Stop button). A model still reading a long prompt counts as silent, and so does a tool that runs this long without a result. |
| `worker.extra_body` | map | empty | Extra provider-specific request fields (JSON), passed through verbatim. |
| `worker.server` | string | empty | The server the worker model runs on, from Settings → LLM servers. Empty = the main model's server. |
| `worker.model` | string | empty | The worker model, one of that server's models; it needs a context size when the worker is on. Empty = the main model does the sub-tasks. |
| `worker.enabled` | boolean | off | Use the worker model. Off = the main model does the sub-tasks; the other fields here are kept and used once you switch it on. |

### Decision model (`decision`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `decision.max_output_tokens` | integer (min 64) | `16384` | Maximum tokens per answer, counting a thinking model's reasoning too. Too low and a model that thinks long runs out before it writes the answer (shown as an error). |
| `decision.reasoning_effort` | auto / none / low / medium / high | `auto` | How much a thinking model reasons before answering chat questions, sent as the API's reasoning_effort (left out from then on if the endpoint rejects it). auto = not sent, the model decides; none = no thinking (fast, shallower); low / medium / high = as the model supports. Short helper calls (chat titles, tests) always ask for none. |
| `decision.temperature` | number or auto | `auto` | Randomness of answers: 0 is the most predictable, higher is more varied. auto = not sent, so the model's own default applies. |
| `decision.top_p` | number or auto | `auto` | Nucleus sampling: only the most likely words that together cover this share of the probability are considered. auto = not sent, the model's own default applies. |
| `decision.top_k` | integer or auto | `auto` | Only the this-many most likely words are considered at each step (0 = no limit). auto = not sent, the model's own default applies. Sent as `top_k` in the request body; a `top_k` written by hand in Extra body wins over this field. Not every endpoint honours it. |
| `decision.no_progress_minutes` | integer | `10` | How long a run may stay silent - no text, no thinking, no tool call and no tool result - before it is stopped, however far it has come (there is no step or time limit besides it, and the Stop button). A model still reading a long prompt counts as silent, and so does a tool that runs this long without a result. |
| `decision.extra_body` | map | empty | Extra provider-specific request fields (JSON), passed through verbatim. |
| `decision.server` | string | empty | The server the decision model runs on, from Settings → LLM servers. Empty = the worker model's server when the worker model is on, else the main model's server. |
| `decision.model` | string | empty | The decision model, one of that server's models (it needs no context size). Empty = the worker model makes these calls (the main model when the worker model is off). |
| `decision.enabled` | boolean | off | Use the decision model. Off = the worker model makes these calls (the main model when the worker model is off); the other fields here are kept and used once you switch it on. |

### Chat (`chat`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `chat.command_timeout` | duration | `5m` | How long one shell command may run when the model does not ask for longer (it may ask for up to its model's no-progress limit, e.g. for a disk walk). |

### Jobs (`jobs`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `jobs.max_concurrent_runs` | integer (min 1, max 8) | `1` | How many summary runs may use the models at the same time. 1 suits one local GPU: runs that come due together wait for each other. Check runs are scripts and are not limited by this. |
| `jobs.max_steps` | integer (min 1, max 60) | `12` | Most tool-use rounds of one summary run: the only thing that ends a run that keeps working without ever finishing (a run that goes silent is stopped by the model's no-progress limit). Past it the model gets no more tools and must answer with what it has. |

### Data retention (`storage`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `storage.retention` | duration | `30d` | How long chat messages and job runs are kept. The action log is permanent. |
| `storage.prune_interval` | duration | `1h` | How often old data is deleted. |

### Logs (`logs`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `logs.llm_trace` | boolean | on | Record every request to the language model: what was sent, what came back, how long it took. Shown on the Logs page. Off = new calls are not recorded. |
| `logs.store_bodies` | boolean | on | Keep the full text of prompts, tool definitions, answers and reasoning. Off = only the numbers are kept (timings, token counts, status), and the page cannot show what was sent. Passwords, API keys and tokens are removed from stored text either way. |
| `logs.retention` | duration | `7d` | How long recorded calls and saved warnings stay. |
| `logs.max_total_mb` | integer (min 10, max 10000) | `200` | Upper limit for the recorded calls on disk; the oldest go first when it is exceeded. |
| `logs.keep_app_log` | boolean | on | Save warnings and errors of the app log in the database so they survive a restart. The Logs page always shows the newest few thousand lines since the last start. |

### Outputs (`outputs`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| **outputs.telegram** | group |  | The bot for chatting with the monitor. Which job and summary results it sends, and when, is set per summary and job on the Jobs page (notify). |
| `outputs.telegram.enabled` | boolean | off | Turn the Telegram bot on (needs a bot token and at least one allowed chat id). |
| `outputs.telegram.token` | secret | empty | Bot token from @BotFather. |
| `outputs.telegram.allowed_chat_ids` | list of integer | empty | Only these chats may talk to the bot. Don't know a chat id? Send /id to the bot: it answers in any chat. |
| `outputs.telegram.new_session_after` | duration | `6h` | Start a fresh chat after this long without a message in a Telegram chat (the old one stays in the Chat list on the web page). 0 = never: one chat until you send /new. |
| `outputs.telegram.api_url` | string | empty | Bot API server. Empty = https://api.telegram.org. |
| `outputs.telegram.web_url` | string | empty | Address of this web UI as you open it, e.g. https://monitor.example.com. Approval and proposal messages get a "Review" button that opens them there. Empty = no button. |

### MCP servers (`mcp`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| **mcp.servers** | list of groups | empty | MCP servers whose tools the chat may use (tools only: prompts and resources of a server are not used). |
| `mcp.servers[].name` | string | required | Short name shown in chat and in tool names, e.g. home-assistant. |
| `mcp.servers[].enabled` | boolean | on | Off = never connected, its tools are not offered. |
| `mcp.servers[].url` | string | required | MCP endpoint, e.g. http://homeassistant.local:8123/mcp_server/sse or https://grafana.example/mcp. Remote servers only (Streamable HTTP or the older HTTP+SSE); servers that run as a local program (stdio) are not supported. |
| `mcp.servers[].transport` | auto / streamable_http / sse | `auto` | auto = chosen by the URL: a path ending in /sse is the older HTTP+SSE, anything else Streamable HTTP (nothing is tried first). |
| `mcp.servers[].auth` | token / oauth | `token` | token = the bearer token and the headers below (none if both are empty); oauth = sign in at the server: save, then press Connect on this server (the token is not used). For OAuth the server fetches this app's client document at `/oauth/mcp/client.json` itself, so a login proxy in front of the app must let `/oauth/mcp/client.json` through without a login. |
| `mcp.servers[].token` | secret | empty | Bearer token sent as `Authorization: Bearer ...`, if the server needs one. |
| **mcp.servers[].headers** | list of groups | empty | Extra HTTP headers (for servers that want an API key header instead of a token). |
| `mcp.servers[].headers[].name` | string | required | Header name, e.g. X-Api-Key. |
| `mcp.servers[].headers[].value` | secret | required | Header value (kept secret, like the token). |
| `mcp.servers[].timeout` | duration | `30s` | Connect timeout and per-call timeout. |
| `mcp.servers[].tool_filter` | list of string | empty | The tools the agents may use. Empty = none: pick them after pressing Load tools. |
| `mcp.servers[].default_policy` | suggest / approve / auto | `approve` | For tools that change things: suggest = only record the request; approve = ask you first (UI / Telegram); auto = just do it. Read-only tools always run. |
| **mcp.servers[].tool_overrides** | list of groups | empty | Per-tool exceptions to the policy or to the read-only detection. |
| `mcp.servers[].tool_overrides[].name` | string | required | Tool name as the server calls it. |
| `mcp.servers[].tool_overrides[].policy` | inherit / suggest / approve / auto | `inherit` | inherit = the server's default policy; suggest / approve / auto as for the server (only used for tools that change things). |
| `mcp.servers[].tool_overrides[].kind` | auto / read / write | `auto` | auto = read-only only if the server says so; read / write = your own call. A tool treated as read runs immediately; a write goes through the action policy. |
| `mcp.dry_run` | boolean | off | Pretend: record write calls in the action log but send nothing to the servers. |

### Approvals (`approvals`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `approvals.approval_ttl` | duration | `1d` | Pending approvals expire after this. |
| `approvals.shell_changes` | off / approve / auto | `approve` | Commands that change the host, which the chat proposes when you ask for a change (restart a container, delete files): approve = each one waits for your approval (here or in Telegram) and the chat continues with the result; auto = they run without asking; off = the chat cannot change anything. They run as root on the host, which needs `cap_add: [SYS_ADMIN, SYS_PTRACE]` in compose.yaml (commented out in the example); without it the chat only reads, and the status says so. |

### Benchmarks (`benchmark`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| `benchmark.judge_server` | string | empty | The server of the judge model, which rates the quality of the answers in the dialog scenarios, from Settings → LLM servers. |
| `benchmark.judge_model` | string | empty | The judge model, one of its server's models. Empty = no judge: a benchmark cannot be started. Pick a model at least as capable as the ones it rates; it is called with the main model's sampling settings. |
| `benchmark.pass_score` | integer (min 1, max 100) | `80` | The score a category needs for a model to count as a fit for a role (0-100). A model fits as main, worker or change filing when every category the role needs reaches it. |

### Scripts (`scripts`)

| Setting | Type | Default | What it does |
|---|---|---|---|
| **scripts.secrets** | list of groups | empty | Secrets (API keys, tokens, passwords) that scripts can ask for by name. A script gets only the ones it declares with "# secret NAME", as environment variables, and never in a command line. Script output is scrubbed of them. |
| `scripts.secrets[].name` | string | required | The name a script declares with "# secret NAME description"; it gets the value in the environment variable of that name. Upper case letters, digits and _, not starting with ASM_. |
| `scripts.secrets[].value` | secret | required | The secret. Kept secret: never shown again, never sent to the model, and removed from the output of every script run. |
| `scripts.run_retention` | duration | `7d` | How long the runs of checks (their output and performance data) are kept; older ones are deleted. Summary runs and their chunk summaries are kept as long as Data retention says. |

<!-- settings-reference:end -->

## Upgrading from 0.6.x

0.7.0 replaces the code-based collection with LLM jobs. Your settings, chats, the action audit
log and the model call logs are kept; the rest of the old data is deleted by the upgrade.

**Removed** (and its stored data):

- the \*arr (Radarr, Sonarr, Whisparr, Prowlarr) and qBittorrent integration: its settings are
  dropped, its actions still waiting are closed as expired (finished ones stay in the audit log);
- model benchmarks and their tables;
- collectors, the health score, charts, the digest and the reports: collected samples and old
  reports are deleted; the Dashboard now shows the jobs;
- the query planner, and the chat's generic HTTP API tool (`api_call`);
- the settings that only these used, plus `chat.shell`, `llm.tool_mode` and the other knobs of
  the old LLM client. Moved for you: `report.language` → `general.language`,
  `collectors.docker.url` → `general.docker_url`, the *arr approval timeout →
  `approvals.approval_ttl`, the Telegram report switches → `outputs.telegram.send_summary`.

**Do this**:

- Add to the `ai-server-monitor` service in your `compose.yaml` (or take the new example file):

  ```yaml
      cap_add:
        - DAC_READ_SEARCH
        # - SYS_ADMIN     # only to allow approved changes
        # - SYS_PTRACE
  ```

  The old `pid: host`, `apparmor=unconfined`, mounts and Docker proxy stay as they are.
- **Models without native tool calling no longer work**: the JSON-in-text and no-tools modes
  are gone. Check with Settings → Main model → **Test**, and set a worker model if you have a
  smaller one.
- Telegram: `/report` is gone; `/status` now shows the overall status and one line per job; new
  are `/jobs`, `/run <job>` and `/summary`. Reports and alerts are replaced by the summary
  message (`outputs.telegram.send_summary`).

### 0.7.1

- Built-in jobs you never edited get the new prompts by themselves. If you edited one (above
  all `systemd`, whose old prompt used `systemctl`), press *Reset* on the Jobs page to get the
  new text.
- `systemctl` cannot work in the read-only shell. The `systemd` job reads systemd's Varlink
  socket instead, which needs systemd 257 or newer; on older systems it falls back to the
  journal of PID 1.
- Warn and crit findings now quote the command output they rest on. A quote that is not in
  the output is shown as "not confirmed by command output". A model that does not finish
  within its step limit gives a run with the error "The model did not finish within N steps"
  instead of a crash.

### 0.7.2

- New **Explain** button on the summary, on every job run and on every finding (also on the
  Telegram summary message): it opens a new chat in which the main model explains it in detail
  from the run's own data. Nothing to set up.
- The built-in jobs, the chat and the worker share one set of tested host commands, and the
  `journal` and `updates` jobs run one combined command. Built-in jobs you never edited get the
  new prompts by themselves; if you edited one, press *Reset* on the Jobs page to get them.

### 0.7.3

- Every command in a chat or Explain answer has a **Run** button. The answer marks each command
  `# [read-only]` or `# [write]`: **Run** runs a read-only command in the read-only shell;
  **Run (changes the server)** (a write command) and **Run (may change the server)** (a command
  without a mark) run it as root through the change shell on that one click, with an entry in
  the Approvals audit log (decided by `user:run-button`). The result goes into the chat and the
  model answers it at once.
- The summary lists every enabled topic job with its status and one line (Dashboard and
  Telegram).

### 0.7.4

- Jobs that start together no longer fail with a database transaction error; the MCP manager
  runs on Pydantic AI; Settings → MCP servers shows the tools of each server in a table.

### 0.7.5

- Commands the model shows without a valid mark get one: after the answer is final, one more
  call of the main model labels them read-only or write, and the mark is written into the
  stored answer (Logs: purpose `chat_marks`). If that call fails they stay unmarked and the app
  log says so.
- A topic job run must run at least one command: a result given before any command is sent
  back once; a run that still ran none is stored as `error` "ran no command". The summary is
  exempt.
- Settings → Main model: the connection test works again (it failed with HTTP 422); error
  messages of the API now name the field and the problem.

### 0.7.6

- The chat and Explain prompts no longer ask the model to mark commands (it wrote the marks
  as headings outside the code blocks instead); the extra `chat_marks` call marks every command
  without a valid mark, and stray mark headings outside code blocks become plain text.

### 0.8.0

- **MCP tools in domains.** The main model sorts the tools of your MCP servers into domains
  (after a Settings test or save, at the start of a run when new tools appear, and on demand);
  renaming a server sorts its tools afresh. Every chat request is classified by the worker
  model and gets only the tools of the picked domains; the model can load further domains
  during the turn. Every job has a domain list (Jobs → Domains, with a **Classify** button),
  gets exactly the enabled tools of those domains, and fails with "missing tools" when they
  are not enough. Builtin jobs start with no domains.
- New **MCP tools** page: one card per domain with its tools (on/off, read/write, server),
  rename, describe or delete a domain, move a tool to another domain, and *Sort into
  domains…*.
- Settings → Main model / Worker model → **Test** now runs the model like a real chat turn or
  topic job (streamed, the real instructions and tools, the saved settings) and asks it to run
  `echo` with `bash`; a model that writes its tool call as text fails it. Run the test again
  for the models you use.
- A chat answer that is only a tool call written as text is sent back once; written like that
  again it is stored with a note that the model cannot use tools reliably.

### 0.8.1

- MCP tools page: the opened menus are readable in dark mode (every dropdown list now uses the
  app's own colours).
- *Move to… → New domain…* and a domain's pencil open the app's own dialog (name and
  description together; the name rule and its 24-character limit are shown while typing).
- **Select all** / **Deselect all** in each domain card and next to the filters; with a search
  or filter active both switch only the tools shown, and the page-level pair says how many.

### 0.8.2

- Every chat turn, job run and the MCP domain classification now get the current date, time
  and time zone (Settings → General time zone, the host's by default); the summary's time is
  in that zone too.
- The chat model is told to look up facts that change with its tools (loading a domain when
  needed) instead of answering from memory, and to say so when nothing can look it up.
- The domain classification sees the names of each domain's tools next to its description.

### 0.8.3

- The write calls of one chat answer wait as one card (**Approve all** / **Deny all**) instead
  of one card per call. The card lists each call's arguments, and a failed call shows the
  server's reason (failed calls first).
- **Approve for this whole answer** (chat card and Approvals page) also approves the later
  calls of the same MCP tool until that answer is finished; each one is still listed and
  audited. Not offered for root commands.
- An answer is no longer stopped after 5 rounds of approved or `auto` write calls; the chat
  step limit ends it.

### 0.8.4

- Settings → MCP servers → **Test** (and the notes of a chat turn or job run) say what the
  server answered: `HTTP 401 Unauthorized to POST /mcp`, `HTTP 404 Not Found` with the path
  tried, connection refused, DNS lookup failed, TLS failed, or no answer before the timeout,
  instead of "Server returned an error response". A server that failed at once no longer reads
  "(after 0.0 s)".
- MCP tools page: the cards you collapse are remembered in your browser (new or renamed domains
  start open); **Collapse all** / **Expand all** is one toggle; under a search or filter every
  card with matches is open and your collapsed cards stay as they were. A filtered card reads
  "1 shown · 1 of 2 on in this domain" and its buttons say **Select shown** / **Deselect
  shown**.
- When the model does not mark the commands of an answer read-only or write (the extra
  labelling call fails), a line under the answer says so: those commands run with change rights.
- The model connection test gets the same date line as a real run.
- Approval cards show an empty argument as `""`.

### 0.8.5

- The short helper calls (picking the MCP domains a chat question needs, marking the commands of
  an answer read-only or write, sorting MCP tools into domains) get their answer by JSON schema
  (`response_format`), so a small model can no longer answer them in prose. "No domain needed"
  is an empty list.
- New setting **Structured output** under Settings → Main model and Worker model: `json_schema`
  (default) or `tool_call` (the way until 0.8.4), for an endpoint that rejects `response_format`.
- The model connection test also checks structured output and says when the endpoint rejects
  it, with the way back to `tool_call`.

### 0.9.0

- **New web UI.** Every page is rebuilt in one look (dark by default, light when the system
  asks for light) from one kit of components in `frontend/src/kit`. Nothing changes in the
  API, the settings or the data; no action is needed after the upgrade.
- **Dashboard:** the overall status as one word with the summary's headline, the count of
  findings by severity, and every job as a line of cells: its runs of the last 12 hours (one
  cell = 30 minutes, coloured by result) and the runs scheduled for the next 3 hours.
- **Pause automation** moved from the top of every page to the foot of the navigation; while
  paused, a notice with **resume** stays on top of every page.
- **Jobs:** a job's page shows the opened run beside the list of runs, each with a bar for how
  long it took; the editor previews when an interval schedule fires in the next 24 hours.
- **MCP tools:** the domains are a list on the left and the opened domains' tools are on the
  right; a domain's *select all*, *deselect all* and *rename* show when it is opened.
- **Logs:** the calls of a page are comparable by their bars (tokens in; total time with the
  time to the first token inside it); one call shows its turn as bars on one time axis.
- **Settings:** a choice of up to five values is a row of buttons instead of a dropdown.
- A command in a chat answer that is marked write, or not marked, has an amber **run** button.
- The fonts ship with the app; the UI loads nothing from other hosts.

### 0.9.1

- **Telegram formatting:** the model's answers, summaries and approval messages arrive
  formatted: code blocks, inline code, bold, lists; a heading is bold and underlined. Text that
  looks like a tag, such as `<none>`, is shown as written. A long message is split without
  breaking the formatting.
- **Copy** button on every code block of a chat answer; it copies exactly what **run** sends.
- New setting **Instructions** under Settings → General: your standing instructions for the
  model, added after the built-in instructions of the chat, its worker, topic jobs and
  summaries. Empty (the default) adds nothing.

### 0.10.0

Summaries are now queues (see [Jobs](#jobs)). On the first start the database is migrated:

- **Builtins:** the seven builtins of 0.9.1 (`docker`, `journal`, `resources`, `storage`,
  `systemd`, `updates`, `summary`) are replaced by the 14 smaller jobs and the summaries
  *Health* and *Daily*. Each new builtin starts with the MCP domains of the old builtin it came
  from.
  - An old builtin you had **not edited** is retired: it is gone from the job list and never
    runs again. Its past runs are kept (`GET /api/jobs/docker/runs` still lists them) until
    `storage.retention` removes them.
  - An old topic builtin you **had edited** stays as your own job: same slug, prompt, schedule,
    model and MCP domains, notify `never`, in no summary. It keeps running on its schedule
    beside the new builtins, so disable or delete it if the new ones cover it.
  - An old `summary` you **had edited** stays as your own summary, **disabled and without
    jobs**: add jobs and turn it on, or delete it.
- **Your own jobs** keep their schedule and everything else, with notify `never`, and are in no
  summary. In 0.9.1 the summary read every enabled topic job; now a summary reads only its own
  jobs, so **your own jobs no longer count in the overall status** and send nothing to
  Telegram. Add them to a summary (Jobs page, or `summary_member` in chat) to have them counted
  and reported, or give one a notify setting to have its own results sent. Summaries you
  created yourself keep their schedule and start without jobs.
- **`outputs.telegram.send_summary` is gone.** Its value becomes the notify setting of Health,
  Daily and every summary you already had: `every` → `always`, `changed` → `changed`, `never` →
  `never`, not set → `changed`. The setting is removed from the stored settings and from the
  settings backups.
- **Dashboard:** one card per enabled summary instead of one overall card; Telegram `/summary`
  asks which summary to run, `/status` lists every enabled summary.
- **Hardware meters** in the sidebar (see [Hardware meters](#hardware-meters)).

### 0.10.1

- **Model retries:** `max_retries` (Settings → Main model / Worker model) now also covers a
  model answer that breaks off part-way (in the model call log: HTTP 200, then `ReadError`),
  for job runs, the worker and the short helper calls. Only the model request is repeated, never
  a tool call; the log shows each repeat as attempt 2, 3, … of the same call. The chat's own
  answer, shown word by word, is still not retried once its first words are shown: it ends with
  "The language model failed: Connection error." as before.
- **Image update check (`docker:updates`) needs one compose line.** It now asks Docker itself
  for the registry's digest of each image (through the Docker proxy, read-only) instead of
  `docker buildx`, which failed on the read-only shell with `mkdir /.docker: read-only file
  system`. Add this line to the `environment:` of the `docker-proxy` service in your
  `compose.yaml`, next to `CONTAINERS: 1`, then `docker compose up -d`:

  ```yaml
        DISTRIBUTION: 1
  ```

  Without it every image shows as unknown with `403 Forbidden`. The check also needs `curl` on
  the host (installed on a stock Ubuntu server). An unedited `docker:updates` job takes the new
  command by itself on upgrade; if you edited it, press **reset to default** on its edit page
  to get it.

### 0.10.2

- **Image update check (`docker:updates`) counts for the model.** The command now prints the
  `newer` and `unknown` images first and ends with one line of counts (`counts: 32 current,
  5 newer, 4 unknown`) that the model copies, instead of counting some 40 lines itself (which
  could use up its whole output on thinking and end the run in `error`). *Updates: packages*
  prints the number of security updates the same way. An unedited job takes the new command by
  itself on upgrade; if you edited it, press **reset to default** on its edit page to get it.
- **A chat answer that breaks off starts again.** When the connection to the model drops while
  the chat's answer is being shown, the model request is made again (up to the model's
  **Max retries**, with the same wait as other retries) and the stream sends `retry`
  {attempt, of}: the client drops the text shown so far and the new answer follows. Tools
  already run are not run again; the trace shows the attempts as attempt 2, 3 of the same call.
  With **Max retries** 0, or once they are used up, the chat ends in `error` as before.
- **Docker status and resources sort and count for the model, too.** *Docker: status* prints
  the containers that need a look first (unhealthy, restarting, exited non-zero, then paused,
  dead or created ones) and ends with a line of counts; *Docker: resources* prints the
  containers sorted by CPU, then by memory % of their limit, and ends with the number above
  90 %. The model copies the counts instead of scanning every line. Unedited jobs take the new
  commands on upgrade; an edited one gets them with **reset to default**.
- **An approval's "why" cut at 300 characters no longer shows a stray backtick** in Telegram: a
  code span the cut would break is left out whole.
- Pages keep their header and actions in view under a compact sticky head, and lists and
  content scroll on their own in panes, now on Dashboard, Jobs, Approvals and Logs too.
- Small actions are icons with short hints instead of text buttons (run, copy, send, test,
  remove); command blocks carry their run and copy icons on their first line. MCP servers in
  Settings are collapsible cards, phones get the bottom bar back, and there is a new favicon
  from the kit's mark.
- Logs show every filter text whole in the page head, and fields that do not fit wrap to a
  further row; the App log and LLM calls tables are whole, and a card encloses its table when it
  is scrolled sideways. In Jobs a running job shows a lamp, and the table heading scrolls away
  with its rows. Hints stay inside their pane, and the MCP tools counters wrap on a narrow pane
  instead of making it scroll sideways.
- The Docker image and CI turn off the IBM telemetry that the Carbon icons' install step runs
  (`IBM_TELEMETRY_DISABLED=true`).

### 0.11.0

- **The chat model can ask you questions as a card.** See *Questions from the chat model* under
  *Using it*: web card and Telegram buttons, the run waits for the answer and survives a restart
  (migration `0024`). `POST /api/chat/cards/{id}/answer` takes `{"answers": [{"chosen": [...],
  "text": "..."}]}`; `GET /api/chat/sessions/{id}` lists the cards as `cards`. When Telegram
  refuses a card the web card says "Not sent to Telegram: …" with Telegram's error (migration
  `0026`, event `chat.card.telegram`); the card can still be answered in the web chat.
- **Settings sections have icons instead of letters.** Each section of the list (general, model,
  worker, decision, chat, jobs, storage, logs, approvals, outputs, MCP) shows an icon before its name.
- **Every cut text has a tooltip with the whole text.** Where the UI cuts a text with an ellipsis
  (chat names, job and call titles, the titles of folds and cards), resting the mouse on it or
  moving the keyboard focus onto it shows the whole text. A touch screen has no hover, so a phone
  gets no tooltip.
- **All text is sized in `rem`, and the root size is a setting.** The base text size is 16 px
  again (it was 14 px); the big headings keep the size they had. **Settings → general → root font
  size** sets it in pixels (16 by default, any positive number), on the server, so every device
  that opens the UI uses it.
- **The built-in Prometheus exporter and Grafana dashboard are removed.** There is no `/metrics`
  endpoint, no `outputs.metrics` setting and no dashboard file any more (stored values of the two
  settings are deleted on upgrade); Prometheus is reached through an MCP server now.
- **The 16 px text fits where it did at 14 px.** The LLM calls table keeps inside its pane (two long
  column names and the timing text may wrap) and the phone's bottom bar keeps its label size.
- **The image check (`docker:updates`) sorts every image into one of five classes and reports each
  one by name.** The check prints `newer`, `limited`, `unknown`, `local` and `current` lines and
  ends with `counts: 5 newer, 3 limited, 4 unknown, 2 local, 32 current`. An image built or loaded
  on the host (no registry digest) is `local`, "cannot be checked" and an info finding, and no
  registry is asked for it. A registry answer `toomanyrequests` (Docker Hub's anonymous rate
  limit) is `limited`, any other failure `unknown`; both are warn findings, "Not checked, ...:
  <image>", with the registry's text, and make the job's status warn. Nothing is retried or
  cached. The result ends with a line `docker hub: anonymous` or `docker hub: logged in as
  <user>`, so a rate-limit finding names its cause. Each finding carries its image in the title
  and the check's line as evidence (before, nine findings of a live run had an empty detail).
- **Optional Docker Hub login for the image check.** **Settings → general → Docker Hub user** and
  **Docker Hub token** (an access token; kept as a secret, never shown again, never sent to the
  model). When both are set, the image check asks Docker Hub for its images (not other registries)
  with that login, which lifts the anonymous rate limit; empty, it stays anonymous as before.
  The check is a tool of the `docker:updates` job (`docker_image_check`), run by the backend, not
  by the model's shell: the backend sends the login to the Docker daemon itself with each lookup
  (`X-Registry-Auth`), so the token is in no environment variable and no process argument, nothing
  is written to `~/.docker`, and neither the chat nor any other job has the tool. The check no
  longer needs `curl` on the host. An unedited `docker:updates` job takes the new prompt by itself
  on upgrade; if you edited it, press **reset to default** on its edit page.
- **The debug log no longer prints settings values.** At log level `debug` the SQLite library
  (`aiosqlite`) logged every SQL statement with its values, the write of Settings included, which
  holds every secret in clear (API keys, tokens, passwords). Its logger is now kept at warning.
- **The default of Daily is five jobs:** `docker:updates`, `updates:packages`, `updates:reboot`,
  `docker:status`, `docker:resources`, in this order (the last two are in Health too and have no
  schedule of their own). An unedited Daily takes this on upgrade, an edited one keeps its list
  until **reset to default**.
- **A finding with a field the schema does not have is sent back to the model** (Extra inputs
  are not permitted: `description`), instead of dropping the field without a word.
- **The summary lists what was not checked, and its headline states only what the findings
  show.** A check that could not look at some of what it covers (unchecked images, with the cause)
  is carried into the summary as a warn finding "not checked: ...", not only as a count in a topic
  line, and the headline no longer comments on the checks themselves ("now operational"). A
  topic's status in the summary input is a line of its own (`status: warn`, then `last run: 14 s
  ago`), and the schema says the model writes only that word. An unedited job takes the new
  prompts on upgrade; an edited one gets them with **reset to default**.

- **Memory.** The main model keeps notes that outlive a conversation, jobs read the notes of
  their area, and the new **Memory** page (between *MCP tools* and *Logs*) lists, edits and
  deletes them. See *Memory* under *Using it*. The page shows one pane at a time up to 760 px
  and the list beside the note above it. The sorter that places MCP tools in domains keeps a
  domain a note uses, and deleting a domain only unfiles its notes.

### 0.12.0

- **Benchmarks.** The new **Benchmarks** page (between *Memory* and *Logs*) rates the models of your backends
  on 22 scenarios in categories, one model after another, unloading each before the next: hard checks first,
  then a judge, a score per category and per scenario, and a speed measure (tokens per second, first token).
  A model fits as main, worker or change filing when every category the role needs reaches the pass score
  (**Settings → benchmarks**, 80 by default). Past runs are listed, a run can be stopped or deleted, and one
  model's scenarios open with what happened in each (migration `0027`, API under `/api/benchmarks`). While a
  run holds the models, scheduled jobs, manual runs, chat and Telegram wait, Pause and resume are off, and a
  notice in the sidebar and on every page says so; the lock is released after the run, also after a crash.
- **Emergency stop** next to Pause in the sidebar: it cancels every running job, chat answer and benchmark and
  refuses everything new, in the web app and in Telegram, until you release it. In Telegram it is `/stop` and
  `/release`.
- **Every connection test sits under the fields it tests** (Settings: models, MCP servers, Outputs). For an MCP
  server the test is the *Load tools* step of its setup.
- **The chat shows the model's thinking.** While the model thinks, a rolling preview of about ten lines follows the
  newest text; afterwards it stays as a closed fold on the answer, kept with the conversation (migration `0028`)
  and never sent back to the model. The text the model writes before a tool call stays above that call, and every
  tool call shows its arguments.
- **A chat turn the model failed keeps its error.** It is stored with the conversation, so a reload and the history
  show the same error line the live stream showed.
- **`ask_owner` sent as a string gets a plain error** that says an array of question objects is expected, and the
  tool description shows the array's shape, so the model calls again instead of giving up.
- **A tool call on a run where the MCP server's tools were not listed yet no longer breaks the chat answer**
  (`argument of type 'HttpSeen' is not iterable`), and a tool's read or write label is known as soon as the MCP
  servers are connected.
- **MCP sign-in** names Home Assistant's URL setting when the server sends invalid sign-in metadata.
- **Layout fixes.** The MCP server card's tool pickers show their whole value, its remove button stays on the title
  line on a phone, and a test's result stays beside its words. The sidebar's foot stays in view (the page list
  scrolls above the gauges and the automation box), the box fits a 320 px phone, and the stop notice has a clear
  red edge. On a phone the bottom bar no longer cuts its last labels ("benchmarks", "settings") or crowds
  "dashboard" against the edge: it scrolls sideways and opens with the current page in view. Benchmark tables
  show their column names and scroll inside their pane.

### 0.13.0

Models and limits: you no longer tune step counts, time limits or history sizes by hand.

- **Context size and draft tokens per model.** **Settings → Main model / Worker model / Decision model →
  Output** has **Context size** (Ollama's `num_ctx`) and **Draft tokens** (`draft_num_predict`, for speculative
  decoding) next to **Max output tokens**. On Ollama the app applies them by creating a model variant named
  `<model>-asm` (it shows in `ollama list`, is refreshed when you change a value and is evicted with the model by
  a benchmark); the plain `/v1` API ignores such options. Under the fields Settings shows the context the
  backend really has loaded ("Loaded context: 81,920 tokens"). llama-server takes both as launch parameters, so
  there the app only shows its `n_ctx` and says the rest cannot be set from here. Empty fields leave the backend
  as it was.
- **Limits are sized from the real context window.** The window is the typed *Context size*, else what the
  backend has loaded, else an assumed 200,000 tokens, and Settings says plainly when it is the assumed one.
  Long conversations are compacted at 85 % of it instead of cut (old tool results are cleared first, then the
  older messages are summarised by the worker model), the chat sends its whole stored history, and one tool
  result is capped at 10 % of the window (since 0.22.0 a longer one is not cut but kept whole, and the model reads
  it in parts: see *Context size* under Models). **Removed:** the chat's *history messages* and *max tool result
  characters* (an old settings file that has them still loads).
- **No step counts and no total time limits: a run ends when it makes no progress, or when you press Stop.**
  Every model has **Advanced → No progress for (minutes)** (default 10). When a model or a tool stays silent that
  long (no text, no thinking, no tool call, no tool result), the run ends: the chat says "No progress for N
  minutes - stopped.", a job run stores it as its error and a delegated sub-task hands it to the main model.
  **Removed:** chat *max steps*, *worker max steps*, *tool timeout*, the jobs *time limit* and the per-job time
  and step limits; Telegram and the write approvals no longer stop waiting before the run does. An old settings
  file or job that has them still loads (migration `0029`). **Settings → Jobs → Advanced → max steps** stays: it
  is the only thing that ends an unattended job that keeps working without finishing. A shell command can no
  longer be asked to run longer than the model's no-progress window.
- **What is left to tune by hand is under Advanced.** A model card is *Connection / Output / Sampling /
  Advanced* (no progress for, timeout, max retries, structured output, extra body), and Chat gets an Advanced
  group with the shell command timeout, like Jobs.
- **A third, optional model: the Decision model** (**Settings → Decision model**, with its own Test button). It
  makes the small internal yes/no and pick-one calls, not chat turns or approvals: choosing the MCP domains of a
  question, the Classify button of the job form, the read/write labels on commands and the sorting of MCP tools
  into domains. Empty, the worker model makes them, or the main model if the worker is empty too. That moves two
  calls that the main model made before, the read/write labels and the tool sorting, to the worker. The chat title,
  the chat turns, the questions to you and filing changes stay with the main model.
- **`ask_owner` asks one question per call.** Its arguments are flat (`question`, `kind`, `options`) instead of
  an array of questions; several calls in one turn give several cards, one answer each.
- **The benchmark and the models' unload are aware of the `-asm` variants**, and the benchmark ignores context
  size and draft tokens by design (it measures the model as the backend serves it).
- **Settings and chat polish.** The Chat card has a description like the other sections; the Decision model field
  says "worker model" while empty and its note follows what you typed; the llama-server note appears only for
  llama-server; the disabled Save button is readable in the light theme. The chat's thinking preview no longer
  shows a half-cut first line and fades deeper in the light theme, the second thinking fold stands as far from
  the line above as the first, and the phone bottom bar fits all nine labels at 390 px (labels are 10 px).

### 0.14.0

Benchmarks grow up: thinking levels, attempts, hardware readings, a compare view and saving a run as JSON or PDF.

- **Thinking levels.** A run can play every scenario at each level you tick (auto, none, low, medium, high); `auto`
  sends nothing, the others are sent as `reasoning_effort`. Each level has its own scores, speed, verdict and
  results table. A model that Ollama's `/api/show` says does not think is played once, at the first level ticked,
  and the run says so. Per attempt it records the level, the reasoning size and whether the reply was empty or cut
  off by the output limit (migration `0031`; old runs show as one level, "as configured").
- **Attempts per scenario** (default 3, at most 10). Scenarios are played pass-wise with the model loaded once.
  Scores and speed are the median over the attempts with the lowest-highest in brackets, the empty, limit and failed
  counts are pooled, and the verdict comes from the medians. The model page folds the attempts (migration `0032`;
  an old run counts as played once).
- **A compare view** (`#/benchmarks/compare`, or `GET /api/benchmarks/compare?ids=`) puts two or more runs side by
  side: setup, verdicts, scores, speed, levels and scenarios.
- **Hardware is watched while each level is played** (GPU, VRAM, power, CPU, RAM, every 2 s plus the start and
  end of the level; migration `0033`). The run page has a Hardware table, the model page a fold with a chart per
  level and the peaks. The model page also lists facts about the model: server and version, quantization,
  context and the sampling values with where each came from (from Ollama's `/api/show`, `/api/version` and
  `/api/ps`, and llama-server's `/props`).
- **Decision models are benchmarked on their own.** A pick is a chat model or a decision model. A decision model
  plays only the decision cases (chat domain choice, job Classify, read/write labels, MCP tool sorting; 53 invented
  cases) with no judge, and the score is the share of correct cases per category (migration `0030`). A run of
  decision models alone needs no judge. The chat category "Decisions" is now "Change requests" and the chat role
  "decision" is "change filing" (ids kept, stored verdict reasons migrated).
- **The emergency stop is ON while a run goes.** The run turns it on when it starts and puts it back to what it
  was when it ends (also after a crash, at the next start). Release is refused (409) during a run and its button
  says why; Telegram `/stop` and `/release` answer with the benchmark message. The run keeps going; stopping it
  stays its own Stop button.
- **Save a run or a comparison as JSON or PDF.** The PDF has the tables, the hardware and, for a comparison, the
  hardware and model info; every script is drawn (Noto fallback fonts). The charts in it are the page's own
  Recharts charts, drawn in the browser and posted with the export (`POST .../export`; `GET` gives the PDF without
  charts, with a note, and the JSON). A running run cannot be saved (409, the buttons are off).
- **Settings → Benchmarks:** the judge has a **Test connection** button like the model cards and its model field
  suggests from the model list.
- **MCP tools page:** no Domains side list; every domain, "Not sorted" and the empty domain is a collapsible
  section, closed by default, with a filter that forces matches open and expand/collapse all.
- **Image:** the backend source is mounted for the pip install instead of copied, and matplotlib is gone, so the
  image went from 849 MB to 643 MB. The Verdict table no longer squeezes the status letter by letter, and
  scenario names wrap instead of being cut.

### 0.15.0

Files in the chat: text and images, in the web chat and in Telegram (see [Chat attachments](#chat-attachments)).

- **Attach in the web chat** with the paperclip, by dropping files on the conversation or by pasting. The files
  wait as chips above the message (an image with its thumbnail) and can be removed before sending. In
  **Telegram**, send a document or a photo; the caption is your message.
- **Text and images only**, decided by the content: text in UTF-8 (SVG included) and PNG, JPEG, WebP or GIF.
  Anything else is refused with the reason before the model is asked.
- **Text is never cut.** Text that fits one tool result's share of the context window goes into the message
  whole; longer text is stored and the model is given the path its shell sees, to read with `tail`, `grep`,
  `wc` or `sed -n`.
- **Images go to the main model**, and only when it reads them. Ollama says so itself; for other servers tick
  the new **Reads images** in Settings → Main model. When it does not, the image chip turns red, the reason
  shows under it and send is off; nothing is dropped without a word.
- **After a reload** the thread shows the attachments and later turns send them again. The files live under
  `<data dir>/attachments/` and are deleted with their chat and by the retention prune.
- **Logs:** an LLM call stores image data as its `sha256` instead of the bytes, and the call shows the images
  that are still stored.
- New packages: `python-multipart` and `pillow` (backend), `react-dropzone` (frontend). The settings schema
  names the main model's section `MainLLMSettings`.

### 0.16.0

Numbers and labels open the list they count, and the model server is asked only through the OpenAI-compatible
`/v1` API, with the context window a number you type.

- **Click a number or a label** to open the list it counts, filtered. The filter is in the address
  (`#/logs/llm?status=error&model=...`), so back returns and a link can be shared; a set filter shows as a chip
  with a remove button, and on a phone the filters button shows how many are set. Linked text has a dotted
  underline, solid on hover and focus. A click adds a history entry; changing a filter or typing in a search
  box (after 350 ms) replaces it.
- **Dashboard:** the critical / warning / info counts open the summary's run filtered to that severity; the job
  name, "ran ... ago", "next in ...", the schedule, each lane line and the legend's status words open the job,
  its calls, its run or the jobs with that status. The headline and lane lines show bold text instead of `**`.
- **Lists that filter from the address:** LLM calls (purpose, status, model, day, chat or job), app log (level,
  logger, search), approvals (status, action, batch), MCP tools (on/off, kind, domain, tool), memory (area,
  domain), jobs (kind, summary, status, notify, group, origin), a job's runs (status, trigger), chat sessions
  (channel, a select in the chat head) and a benchmark model (thinking level, scenario).
- **Everywhere else:** the pending-approvals badge (sidebar and phone bar), the automation word, "N queued",
  call facts and timeline rows, app log levels and loggers, run status, trigger, finding counts and facts,
  queue members, approval counts, audit actions and batch ids, memory areas and domains, MCP counters, kinds
  and domains, the "server down" notice (to its log lines), chat tool names, domains, "running ..." and retry
  notes, and in Benchmarks the runs, models, levels, scores, Fit, Played and comparison cells.

- **No calls outside `/v1`.** Ollama's `/api/show`, `/api/ps`, `/api/version`, `/api/tags`, `/api/generate`,
  `/api/create` and llama-server's `/props` and `/models/unload` are no longer used; a test fails if the app
  asks anything else. Gone with them: the read-back lines under the model's Output group, the model variants
  `<model>-asm` (remove the old ones with `ollama rm`), **Draft tokens**, the unloading between benchmark
  models, and reading from the server whether a model thinks or sees images.
- **Context size is required.** **Settings → Main model / Worker model / Decision model → Output → Context size**
  is the window as set on your server. A main model without it, or a worker with a model of its own and no
  size, is not configured: the chat, uploads, jobs and Explain say so, and a save without it is refused with
  *Required* at the field. The decision model needs none.
- **Compaction and tool results** use the typed size. The model's family profile by name (`qwen3:8b`, `gemma4:e4b`,
  `llama3.1:8b`, ...) still comes from Pydantic AI; a `vendor/model` name gets the provider's default.
- **Top K** goes in the request body (`extra_body`); a `top_k` written by hand in **Extra body** wins.
- **Benchmarks:** a context size is typed for each chat model of a run (Start stays off until each has one) and
  shown in the model's facts, in the JSON and in the PDF. Every ticked thinking level is played. Runs from
  before keep their facts (server, quantization, context at the time) and their level notes.
- **Filters:** `GET /api/jobs/{slug}/runs` takes `status` and `trigger`; `GET /api/chat/sessions` takes `channel`.
- Migration `0035` adds the context size to a benchmark model.

### 0.16.1

Layout fixes.

- **Sidebar:** fits a 900 px high window. Items and buttons are 36 px and the gaps smaller, so every page, the
  gauges and the automation controls show. In a lower window only the page list scrolls: its top and foot show a
  soft edge where more pages wait, and the current page stays in view with part of the next one showing.
- **Benchmarks → Compare:** the models cell breaks between model names, not at their hyphens.
- **Wide tables** that scroll sideways inside their card (Compare on a phone, for example) show a soft edge on
  the side where more columns wait.
- **LLM calls:** the header stays on two lines where the list is wide, and "retry 2" stays together.
- **Tests:** the frontend coverage run no longer fails now and then on a busy machine. Unit tests stop the
  clock and run in at most 4 workers.

### 0.17.0

Script checks. The model no longer runs the monitoring jobs; scripts do, and the model reads what they printed.

- **Checks replace topic jobs.** A check is a script in the Nagios plugin format (exit code 0, 1, 2 or 3, a
  status line, `|` performance data, `CRITICAL:` / `WARNING:` / `INFO:` lines as findings). It runs in the
  read-only sandbox on its own schedule, with a timeout of its own, and no model runs for it. See [Jobs](#jobs).
- **What the upgrade does to your jobs.** Migration `0036` deletes every topic job with its runs, the ones you
  wrote too; their prompts are not kept. Summaries stay: schedule, notify, domains, runs and the list of checks
  they read (by slug, for the checks that exist after the next step). A summary you never edited gets the new
  instructions; one you edited keeps its text. Then the gallery's example checks are copied into your jobs once
  (below). A summary that listed a job that is now a check reads that check again.
- **Gallery of example checks.** Fourteen checks and the instructions of the Health and Daily summaries ship with
  the app. On a fresh install and on this upgrade they are copied once as your own jobs; after that you change or
  delete them and they do not come back. A copy whose example changed in a later release shows *newer version in
  the gallery* with an **Update** button that replaces the script and the note and keeps the schedule, values,
  notify and enabled switch. **Jobs → Gallery** adds more copies.
- **Summaries read every check run of their period.** The period runs from the start of the summary's previous
  run to now. The runs of each check are cut into chunks that fit half the main model's context size and each chunk
  is summarized with one model call; stored chunk summaries inside the period are reused, and several chunk
  summaries of one check are merged the same way. The summary agent gets one text per check, each check's latest
  status, how many runs ended in each status, and the previous summary.
- **Proposals.** The model never changes a check. The chat and a summary run can propose a better script, a new
  check, another schedule or switching a check off (`propose`); a script is proposed only after the model has
  test-run exactly that script (`check_test`). You approve or reject on the **Proposals** page (sidebar badge,
  a banner on the check's page) or in Telegram. Approving applies the change with the same checks as your own edit;
  a change that does not apply leaves the proposal `failed` with the error.
- **Write with AI and Fix with AI.** On a check, **Write with AI** drafts a script from your request; on a failed
  run, **Fix with AI** repairs the script from what that run printed. Both test-run the result and show the model's
  explanation, the test run and the diff to the script; nothing is saved until you save it.
- **Pages.** Jobs is now a list of checks and summaries, a check's page (script editor with a test run, params,
  secrets, schedule, notify, charts of its numbers, its runs and proposals), a run's page (status, findings,
  numbers, the whole output), a summary's page and the gallery. The Dashboard has a tile per check with its
  status and a sparkline per number. The editor is CodeMirror.
- **Settings → Scripts.** The secrets scripts may ask for and `scripts.run_retention` (7 days). The Docker Hub
  login moved here: `general.docker_hub_user` and `general.docker_hub_token` are gone, and values that were set
  become the secrets `DOCKER_HUB_USER` and `DOCKER_HUB_TOKEN` that the example check `docker:updates` declares.
  `jobs.max_concurrent_runs` and `jobs.max_steps` now count summary runs only.
- **Telegram.** A proposal is one message with **Approve** and **Reject**, edited to the outcome whoever
  decides; a check's result goes to Telegram as its notify says (`never` on the gallery's copies, `warn_crit`
  for a new check in the form). Both the proposal and the approval messages get a **Review** button when
  `outputs.telegram.web_url` is set; the proposal's opens `#/proposals/<id>`.
- **Benchmarks.** A new **Summary** category of five scenarios: invented checks with their runs of the last
  day, summarized the way the scheduler does it and scored on the status and the text. The main role now covers
  summaries. The invented server runs no scripts; a test run the model asks for gets the sandbox's kind of
  failure. Results of the old *Topic checks* category stay in old runs.
- **Chat tools.** `checks_list`, `check_read`, `job_results`, `job_run`, `check_test` and `propose` replace
  `jobs_list`, `job_save`, `job_delete` and `summary_member`; the chat changes a check only through a proposal.
  Explain on a check's run gets the script and its output.
- **API.** New: `POST /api/checks/test`, `POST /api/checks/draft`, `POST /api/jobs/{slug}/runs/{id}/fix`,
  `GET /api/jobs/{slug}/perf`, `GET /api/checks/tiles`, `GET /api/examples`, `POST /api/examples/{slug}/add`,
  `POST /api/jobs/{slug}/update-from-example`, `GET /api/proposals`, `GET /api/proposals/{id}` and
  `POST /api/proposals/{id}/approve|reject`; `/api/status` has `pending_proposals`. Changed:
  `PATCH /api/jobs/{slug}` replaces `PUT`; `POST /api/jobs/{slug}/reset` is gone, and jobs have no model, builtin or
  queue fields.
- **Migration `0036`**: `jobs.kind` is `check` or `summary`, checks have `script`, `note`, `timeout_s` and `params`;
  runs have the exit code, the output, the performance data, the duration and a summary's period; new tables
  `chunk_summaries` and `proposals`.
- **Web app.** Each page loads when it is first opened, and the script editor and the charts with the pages that
  use them, so the first screen loads less. On a phone a page head with a description keeps the title and its
  main buttons on one line and the description under them.

### 0.18.0

One switch for the LLM. Checks are scripts now, so nothing needs to be stopped to keep the models idle except the
summaries.

- **Pause LLM replaces Pause automation and the emergency stop.** While it is on, scheduled summaries do not start
  and the ones in flight are cancelled; checks, pruning, approval sweeps and queued approved commands keep running,
  and the chat, Explain, *Run now* and Telegram keep working. After resume a missed summary is not caught up: it
  runs at its next scheduled time. See [Limits and switches](#limits-and-switches).
- **What the upgrade does.** An emergency stop you left on becomes Pause LLM (on); pause automation that was on
  stays on as Pause LLM.
- **Benchmarks** turn Pause LLM on while they run and refuse resume until the run ends; the chat, manual runs and
  Telegram are no longer held back meanwhile. A benchmark can start while checks run (only a chat answer or a
  summary run in flight blocks it).
- **Telegram:** `/pause` and `/resume`; `/stop` and `/release` are gone.
- **API.** `GET /api/emergency` and `POST /api/emergency/stop|release` are gone, and no request is refused with
  `{"emergency": true}` any more. `/api/automation` has `paused`, `since`, `by` and `benchmark` (no `emergency`,
  `queued_actions` or job lists); a summary's `next_run` is `null` while the LLM is paused. `/api/info` jobs have
  no `paused` field.

### 0.19.0

Every conversation with the model happens in a chat; the worker and the decision model are off unless you switch
them on; the Dashboard's tiles move and resize.

- **Write with AI and Fix with AI are chats** with the main model, shown on the page that started them (the check's
  page, the run's page) and listed in Chat. Write with AI sends what you ask for and the script in the editor; Fix
  with AI sends the script and the failed run's output. The model test-runs its scripts in the sandbox; each script
  that passed has **use in the editor** on the check's page (your other edits stay) and **open in the editor** on a
  run's page and in Chat (the check's editor, a new check's when the chat is about none). Nothing is saved until you
  save it there; keep asking in the box under the conversation. The diff card on the check's page is gone.
- **Chats are named at once.** A chat the app starts is in the chat list as soon as it starts, named like
  `Disk space Explanation 2026-12-06 14:05`, `Disk space Script …` (`New check Script …`) or `Disk space Fix …`, in
  the host's time zone; after the first answer the main model names it properly (Explain chats too).
- **Worker and decision model: an on/off switch**, the first field of their Connection group, **off by default**.
  Off, the main model does the worker's sub-tasks and the worker (or the main model) makes the decision calls; the
  other fields are kept. **After the upgrade both are off**: switch them on in Settings if you use them. A worker
  that is off needs no Context size, and benchmarks offer its endpoint only while it is on.
- **Dashboard:** the check tiles are on a grid (react-grid-layout): drag a tile by its head, resize it from its
  bottom right corner; the places are kept in your browser. On a phone the tiles stand in one column.
- **Fix:** Settings → Main model → **Test connection** no longer fails with "reads_images: Extra inputs are not
  permitted".
- **API.** New `POST /api/chat/write-check` (`request`, `slug`, `name`, `script`) and `POST /api/chat/fix-run`
  (`run_id`) stream a chat like `POST /api/chat/explain`; their `session` event carries `author` (`label`, `source`,
  `check`, `name`). `POST /api/checks/draft` and `POST /api/jobs/{slug}/runs/{run_id}/fix` are gone. The `worker`
  and `decision` settings have `enabled`.

### 0.19.1

- **The Dashboard has no Checks section any more:** the check tiles with their sparklines, drag and resize are
  gone. Each check's numbers are on its page and its runs' pages.
- **Settings tests say what they are doing:** *Test connection* (models, judge, Telegram) and *Load tools*
  (MCP servers) name the step they are on with a seconds counter while they run, and keep a **log** of every
  step with its time under the result, so a slow or failed test shows where the time went. Secrets are never in
  the log.
- **Settings → MCP servers:** the typed *tool filter* and *tool overrides* fields are gone from the server
  form; the tool list that Load tools opens sets them. Until the tools are loaded, the Tools group says how
  many are on.
- **Fix:** a chat answer or summary that was running when Settings were saved no longer fails with "Cannot
  send a request, as the client has been closed": it finishes on the models it started with.
- **API.** `GET /api/checks/tiles` is gone. `POST /api/settings/test/{kind}` and
  `POST /api/settings/test-llm` with `Accept: text/event-stream` stream the test's steps (`log` events), then
  the result (`done`) or the error (`failed`); without that header they answer as before.
- The frontend no longer uses react-grid-layout. It uses eventsource-parser to read the streamed tests.

### 0.19.4

- **Write with AI writes the script in the editor.** On a check's page each script the model tests goes into the
  editor while the conversation runs, with its result under the editor; the *use in the editor* button is gone.
  When you have changed the script yourself, your next message takes it to the model. The model no longer offers
  to file the script as a proposal. Nothing is saved until you save.
- **API.** In the chat stream, the `tool_result` event of `check_test` carries the whole result as `text`.

## Troubleshooting

- **A check shows `error`** — open the run on the Jobs page: its error says why (`timed out after Ns`,
  `UNKNOWN: ...` when the script exited with 3, `exit code N`, `no output`, `no data: the script printed
  only its status line`, or the sandbox's own error such as a missing host tool). The whole output is on
  the run's page; **Fix with AI** asks the main model to repair the script. A check that needs a secret says so on its
  page when Settings → Scripts lacks it.
- **A summary shows `error`** — open the run on the Jobs page: its error says why (model unreachable,
  timed out, no result). Settings → Main model → **Test**. Thinking models need *Max output tokens* of
  4096 or more.
- **`mcp` in a script prints `mcp: the host has no curl`** — the `mcp` command uses the host's `curl`
  (7.55 or newer). Install it on the host.
- **"the host lacks setpriv" / root-only paths unreadable** — the sandbox uses the host's own
  util-linux tools (`setpriv`, `prlimit`, `ionice`); install them on the host. For root-only
  paths add `cap_add: [DAC_READ_SEARCH]`.
- **The chat cannot change anything** — `/api/status` → `change_shell.reason` says whether the
  policy is `off` or the `SYS_ADMIN` + `SYS_PTRACE` lines are missing.
- **Telegram does not answer** — your chat id must be in *Allowed chat ids*: send `/id` to the
  bot, and use *Send test message* under Settings → Outputs → Telegram. `docker logs` shows
  polling errors without the token.
- **An approved MCP write does nothing** — with `mcp.dry_run` on, approved calls are only
  recorded (status `dry_run`).
- **The page stops updating with many tabs open** — see the HTTP/1.1 note under
  [Quick start](#quick-start).

## Development

```bash
cd backend && python -m venv .venv && .venv/bin/pip install -e ".[dev]"   # Windows: .venv\Scripts\pip
.venv/bin/pytest && .venv/bin/ruff check . && .venv/bin/ruff format --check .
ASM_DATA_DIR=./data .venv/bin/python -m ai_server_monitor                 # API on :8080
cd ../frontend && npm install && npm run dev                                # UI on :5173, proxies /api
```

Local image: `docker build -f docker/Dockerfile -t ai-server-monitor:dev .`

After changing `backend/ai_server_monitor/config.py` run `python scripts/gen_settings_docs.py --write`.

### Frontend tests

Two layers, both run in CI (the *Frontend* job). Neither talks to a real server: one set of
[MSW](https://mswjs.io) handlers with invented data (`frontend/tests/mocks`) answers the API in both.

```bash
cd frontend
npm test                # Vitest + React Testing Library + happy-dom: pages and kit components, by role and label
npm run test:coverage   # the same with the line-coverage report of frontend/src; fails under 80 % lines (CI runs this one)
npm run test:e2e        # Playwright, real Chromium: layout rules at 390, 768 and 1280 px, dark and light
```

- **Behaviour (Vitest, `tests/unit`)**: rendering from API data, clicks, forms, filters, links, error and
  empty states. Fixtures are typed with the generated `src/api-types.ts`, so a changed API fails the
  compile. A test that needs another answer calls `server.use(http.get(...))`.
- **Layout (Playwright, `tests/e2e`)**: builds the app, serves it with `vite preview` and checks every page
  at the three widths in both colour schemes: no horizontal overflow, the page itself scrolls only on a
  phone (beside the rail the main part and its panes scroll), the head stays in view, cut text has a tooltip
  with the full text, the phone has its bottom bar, hints fit in the window; dialogs open inside the window
  and close with Esc. First run: `npx playwright install chromium`.
- On Windows run Playwright in the official image instead of installing a browser (the lockfile is generated
  on Windows, so Linux needs `npm install`, not `npm ci`):

```bash
cd frontend   # the named volumes keep the Linux node_modules and the build apart from the Windows ones
docker run --rm --ipc=host -v "${PWD}:/work" -v asm-e2e-modules:/work/node_modules -v asm-e2e-dist:/work/dist -w /work \
  mcr.microsoft.com/playwright:v1.65.0-noble \
  sh -c "IBM_TELEMETRY_DISABLED=true npm install --no-audit --no-fund && npm run test:e2e"
```

## Releasing

The version in `backend/pyproject.toml` is the release trigger.

```bash
python scripts/release.py patch     # or minor / major / X.Y.Z — also syncs frontend/package.json
git commit -am "Release vX.Y.Z" && git push
```

On push to `main`, the **Release** workflow checks whether the current version has a tag yet;
if not, it runs CI, publishes the image to GHCR and then tags `vX.Y.Z`. Pushes without a version
bump publish nothing. **CI** (lint, tests, frontend build) runs on every push and pull request.
