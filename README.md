# Swarm Monitor

A local web dashboard that shows what your AI coding agents are doing, all on one page.
It watches **Claude Code**, **Antigravity (agy)** and **Mistral Vibe** sessions — including
agy's built-in **swarm** — and can send tasks to the `claude`, `agy`, `vibe`, `ollama` and
`lms` CLIs, or to any OpenAI-compatible LLM proxy.

It is a plain Python app (standard library only, no `pip install`). It only reads
the agents' own files. It never writes into your project or into the agents' folders.

---

## Quick start

```bash
python swarm_monitor.py                 # open http://localhost:8377
```

No folder is needed at start: the dashboard opens independently and you pick the
folder to monitor from the **folder** dropdown in the header (folders with a live
LLM session get a green `●`). To preselect one:

```bash
# Git Bash / Linux / macOS
SWARM_PROJECT='C:\Programming\Tenders' SWARM_TITLE=Tenders python swarm_monitor.py

# PowerShell
$env:SWARM_PROJECT='C:\Programming\Tenders'; $env:SWARM_TITLE='Tenders'; python swarm_monitor.py

# another port, another bind address
python swarm_monitor.py --port 8400 --host 127.0.0.1
```

Then open **http://localhost:8377** in a browser. The page updates by itself: it gets
live events from the server and also reloads its data every 5 seconds.

Requirements: Python 3.9 or newer. To *send* tasks you also need the CLIs you want to
use on your `PATH` (`claude`, `agy`, `vibe`, `ollama`, `lms`). Just watching needs none of them.

### Background start (Windows)

```bat
start.cmd [repo path]          rem starts pythonw in the background and opens the page
install-autostart.cmd <repo>   rem same, at every Windows logon
stop.cmd                       rem stops the server
```

### Docker

```bash
cp .env.example .env           # adjust paths/port, keep SWARM_BIND=127.0.0.1
docker compose up -d --build   # or: ./deploy.sh   (local or: ./deploy.sh <ssh-host> [dir])
```

The container runs as uid 1000, read-only filesystem, all capabilities dropped,
`SWARM_DISPATCH=0`, healthcheck on `/api/health`. Data (`board.json`, `approvals.jsonl`,
tasks) lives in the `SWARM_DATA` volume; the repo and the transcript homes
(`CLAUDE_PROJECTS`, `AGY_HOME`, `VIBE_HOME`) are mounted read-only.

---

## Security model

The server binds `127.0.0.1` by default and every POST must carry the header
`X-Swarm-Token` with the per-process token, which the server injects into `index.html`
as `<meta name="swarm-token">` (the page sends it automatically). POSTs also need
`Content-Type: application/json`, an `Origin` matching `Host` when present, and a `Host`
on the allowlist (`localhost`, `127.0.0.1`, `[::1]`, plus `SWARM_ALLOWED_HOSTS`).
Violations get `403`. Keep the page on localhost: the token is readable by anything
that can open it.

---

## What you see on the page

The page is laid out like a terminal diagram, read from top to bottom:

```
 TENDERS  ● live
 folder C:\Programming\Tenders · cli vibe · Mistral Large · subagents 8 · running 1 · waiting 7
 ───────────────────────────────────────────────────────────────────────────────
 ■ green mistral · lead (vibe)   ■ opus 5.5 · claude code      ← legend: colour = model family
 ┌ SWARM OVERVIEW ┐        ┌──── lead session ────┐
 │ goal, groups,  │        └──────────┬───────────┘
 │ who is working │        ┌──── DISPATCH layer ──┐
 │                │        └──────────┬───────────┘
 │                │     ┌──────┬──────┼──────┬──────┐
 │                │     card   card   card   card   card     ← subagents / swarm members / tasks
 │                │        ┌──── back to lead ────┐
 └────────────────┘        └──────────────────────┘
 posts            (agy swarm board, with the selected message on the right)
 agents now       (subagent cards; idle over 5 min is flagged)
 project          (git, STATUS / REVIEW / DB_TASKS / HANDOFF)
 session log      (latest events from every source)
 tokens           (token statistics)
 swarm            (roles of this folder · click a model to change it)
 ~/Tenders $ swarm --role … --cli … --model … <task>  [send]   ← command line
 status line: lead · subagents · tasks · swarm · board · ollama · sessions · tokens
```

### Header

| Item | Meaning |
|---|---|
| **title** | `SWARM_TITLE`, or the project folder's name |
| **● live** (green) / **○ waiting** (brown) | Green only while a command from the orchestrator (a dispatched task with no role) is running or queued. Brown while waiting for one. |
| **folder** | Switcher for the watched folder: every folder that has sessions, newest first; a green `●` marks folders with a live LLM session right now. Pick one to switch (`POST /api/project`) — the lead, project panel, subagents and dispatch target follow. |
| **model** | Default model for tasks in the watched folder. Click it to pick from every model of every installed CLI (or `auto`); saved in `<data>/models.json` as `current`. Used when the chosen role names no model. |
| **cli** | The tool and model of the main ("lead") session, e.g. `vibe · Mistral Large` |
| **subagents** | Claude Code subagents + agy swarm members (the swarm coordinator is not counted, it is the lead) |
| **running** | Dispatched tasks running + subagents running + swarm members working |
| **waiting** | Dispatched tasks queued + swarm members waiting for work |
| **● connected** (top right) | The live event stream to the server is open; "reconnecting" means the server is gone |

Hover over the numbers to see what they are made of.

### Lead session (top box)

The main session for this folder: the newest **live** session (Claude Code, agy or Vibe)
whose folder is `SWARM_PROJECT` (or any live session if none is). It shows:
- its model and tool;
- the first prompt, i.e. what it was asked to do;
- its token count;
- whether it is live or how long it has been idle.

A session counts as **live** when its file changed in the last 2 minutes.
Click the box to see all sessions; pick one to run a new prompt inside it (resume in the
same tool — `claude -r`, `agy -r`, `vibe` continue).

### Dispatch layer

Tasks you send from the command line, per CLI: how many there are, how many are running,
and their tokens. Below that: `queued → running → done`, then the Ollama and LLM proxy
status (`● up` / `○ down` / `○ off`).

### Cards ("delegate to subagents")

One card per worker, working ones first:

| Card | Where it comes from |
|---|---|
| **subagent** (e.g. `Explore`) | Claude Code subagents of the lead session in the last `SWARM_HOURS` hours |
| **🐝 member** (e.g. `🐝 backend`) | agy swarm members; see [Antigravity swarm](#antigravity-swarm) |
| **claude · folder** / **agy · folder** / **vibe · folder** | Other live sessions of the current folder |
| **task name** | Tasks you dispatched; click the card to read its log |

Status line at the bottom of a card:
- `◐ …` (green): working. For a swarm member this shows the tools it is calling right now.
- `○ waiting`: parked until someone @mentions it.
- `stuck?`: says "working" but has made no progress for 10 minutes.
- `✓`: done.
- red text: the member's last step failed.

### Back to lead

How many results came back (finished tasks and subagents), and how many board items
wait for your approval.

### Left column: swarm overview / task board

- **When an agy swarm exists:**
  - **SWARM OVERVIEW** shows the board title and number of posts, then the goal from the
    coordinator's plan.
  - Then each **group of work** ("thread"), with a ■■□ bar and its members: `●` working,
    `○` waiting.
- **Otherwise:** the **TASK BOARD** from `<data>/board.json`: the request, then
  running / waiting / next / done. A waiting item with an approval message has an
  **approve** button; confirming records it on the board and appends to
  `<data>/approvals.jsonl`.

### Posts (only when an agy swarm exists)

The swarm's message board, as in agy's own Swarm pane:
- **left:** the latest 100 posts, as `#number  date time  author  text`, with `@mentions` highlighted;
- **right:** the full text of the selected post.

**[follow: on]** keeps the newest post selected. Click any post to read it, which turns
follow off. Click `[follow: off]` to turn it back on.

### Agents now

One card per Claude Code subagent of the newest project session: type, description,
model, tool-call count, what it is doing right now (current tool or its last note), and
its status. A subagent that is "running" but has been idle for more than 5 minutes is
flagged `⚠ idle 6m`.

### Project

The state of the watched repo: git branch, dirty count, last commits, then
`STATUS.md` stage progress, `REVIEW.md` approval counts, `DB_TASKS.md` todo count and
the open items from `HANDOFF_AGY.md`. Every part is optional.

### Session log

The last few events from every source:
- the lead's and other sessions' latest messages;
- subagent tool calls;
- task queued / started / finished;
- board approvals.

Click a task line to open its log.

### Tokens

Token use, as recorded by the agents themselves:

| Column | Meaning |
|---|---|
| **input** | New (not cached) input tokens |
| **output** | Tokens the model wrote |
| **cache r** (cache read) | Input served from the prompt cache, cheap |
| **cache w** (cache write) | Input written to the prompt cache. Claude only: agy does not report it. |
| **total** | All of the above |
| **hit** | cache read ÷ all input: how much of the input came from the cache |

The summary line adds **used (not cached)** = input + output + cache write, the part
billed at full price.

Rows: the lead; each swarm member; other live sessions; one row for earlier sessions
in this folder (hover to list them); dispatched tasks per CLI; **all** at the bottom.
Each conversation is counted once. Counts are since each session started.

Where the numbers come from:
- **Claude Code:** the `usage` of every message in the session's `.jsonl`.
- **agy:** every model call in `brain/<conversation>/.system_generated/logs/transcript.jsonl`.
- **Vibe:** `tokenUsage` in the session's `listing-summary.json` (or `stats` in the older
  `meta.json`).
- **Dispatched tasks:** `claude`/`agy` stream-json output; `vibe` export.json;
  `ollama`/`lms` stats; proxy API `usage`.

### Swarm (roles)

The panel opens with the agents defined for the current folder, per tool — `claude` (`.claude/agents/*.md`), `vibe` (`~/.vibe/agents/*.toml`), `agy` (the folder's swarm members). If none exist anywhere, it says so explicitly.

The roles you can **send tasks to**, from `<project>/.claude/agents/*.md`. Each row shows
role, tier (design / implementation / mechanical), CLI and model. A highlighted row has
a task running.

Click a model to pick another one: the menu lists every model of every installed CLI.
Your choice is saved in `<data>/models.json`, on top of the defaults in
`swarmmon/models.default.json`. Your project's files are never changed. The next task
for that role uses it.

### Command line (bottom)

```
~/Tenders $ swarm  --role backend  --cli [claude agy vibe ollama lms proxy]  --model auto  <task>   [send ⏎]
```

1. Pick a **role** (or `orchestrator` = no role).
2. Tick one or more **CLIs**. With several ticked, the same task goes to each of them as
   separate tasks, which is handy to compare models.
3. Pick a **model**, or keep `auto` (the role's model from the roster, else the folder's default model, else the CLI's default).
4. Type the task and press **Enter**.

The task runs in the project folder (`SWARM_PROJECT`). Its output and tokens are saved
under `<data>/`.

| CLI | What runs |
|---|---|
| claude | `claude -p <task> --output-format stream-json [--agent <role>] [--model M]` |
| agy | `agy -p <task> --output-format stream-json [--agent <role>] [--model M]` |
| vibe | `vibe -p <task> --output streaming --system-prompt-file <role.md> [--model M]` |
| ollama | `ollama run M <task> --verbose`. Without the ollama CLI it calls Ollama's API at `OLLAMA_HOST` instead. |
| lms | `lms chat M -p <task> -s <role.md> --stats -y` |
| proxy | One chat completion to `SWARM_LLM_PROXY` (OpenAI-compatible), with the role file as system prompt |

`SWARM_DISPATCH=0` turns sending off (the default in Docker), so the page only watches.

### Status line (very bottom)

Lead state · subagents running/total · tasks running/queued · swarm members working ·
board items to approve · Ollama models loaded · proxy up/down · **sessions** (click: list sessions of the current folder)
and resume sessions) · **tokens** (click: per-task token table).

---

## Antigravity swarm

agy's `/swarm` runs a team of agents that talk on a shared message board. Swarm Monitor
reads the same files agy's own Swarm pane reads. Nothing has to be enabled:

```
~/.gemini/antigravity-cli/brain/<coordinator conversation>/.system_generated/swarm/
    members.json   roster: name, model, role, wake mode, last read post
    board.jsonl    the posts, one per line: seq, agent, text, time
    plan.json      the coordinator's plan: goal, a task per member, groups (threads)
~/.gemini/antigravity-cli/brain/<member conversation>/.system_generated/logs/transcript.jsonl
    every step of that member; used for working/waiting, current tool and tokens
```

- **Which swarm is shown:** the one whose coordinator was started in `SWARM_PROJECT`,
  else the newest swarm. Swarms untouched for more than 14 × `SWARM_HOURS` (one week at the
  default) are hidden.
- **Waiting vs working:** waiting = last step parked in `swarm_wait` ("Waiting for a
  message…") or the turn ended on a plain reply; working = anything else; killed = marked
  killed in the roster.
- **Model names:** agy ids like `gemini-4-neon-high` are shown as *Gemini 4 Neon (High)*.

---

## Where data comes from

| Source | Files / endpoints | Shown as |
|---|---|---|
| Claude Code | `~/.claude/projects/<folder>/*.jsonl` (`CLAUDE_PROJECTS`) | sessions, subagent cards, tokens |
| Antigravity | `~/.gemini/antigravity-cli/history.jsonl`, `conversations/<id>.db`, `brain/…` (`AGY_HOME`) | sessions, swarm, tokens |
| Mistral Vibe | `~/.vibe/logs/session/unified/<id>/` (`listing-summary.json`, `meta.json`, `journal/`), legacy `session_*/messages.jsonl` (`VIBE_HOME`) | sessions, tokens |
| Ollama | `OLLAMA_HOST` (default `http://127.0.0.1:11434`): `/api/tags`, `/api/ps`, checked every 10 s | dispatch layer, status line, model menu |
| LLM proxy | `SWARM_LLM_PROXY` + `/v1/models`, checked every 10 s | dispatch layer, status line, model menu |
| Project | `<project>/.claude/agents/*.md`, git, STATUS/REVIEW/DB_TASKS/HANDOFF | roster, project panel |
| This app | `<data>/tasks.json`, `task-logs/`, `board.json`, `approvals.jsonl`, `models.json` | tasks, board, model overrides |

Claude Code names its folders after the project path with every `\`, `:`, `_` and `.`
turned into `-`. To show the real path, Swarm Monitor uses the working directory written
in the session itself. If that is missing, it matches the folder name against the folders
on disk, e.g. `C--Programming-ai-agents` → `C:\Programming\AI_Agents`.

---

## Settings

All settings are environment variables (the same names work as command-line flags):

| Variable / flag | Default | What it does |
|---|---|---|
| `SWARM_PROJECT` / `--project` | current folder | Project to watch; tasks run here; roles come from its `.claude/agents/` |
| `SWARM_TITLE` / `--title` | folder name | Title at the top of the page |
| `SWARM_DATA` / `--data` | `<this app>/data` | Where tasks, logs, board and model overrides are saved |
| `SWARM_HOURS` / `--hours` | `12` | How far back subagents are shown (agy/Vibe sessions and swarms: 14 × this) |
| `SWARM_DISPATCH` / `--no-dispatch` | `1` | `0` = watch only, no sending (403 on `/api/tasks`) |
| `SWARM_AGENTS` / `--no-agents` | `1` | `0` = don't read Claude Code subagents |
| `SWARM_AGY` / `--no-agy` | `1` | `0` = ignore Antigravity |
| `AGY_HOME` / `--agy-home` | `~/.gemini/antigravity-cli` | Antigravity data folder |
| `SWARM_VIBE` / `--no-vibe` | `1` | `0` = ignore Vibe sessions |
| `VIBE_HOME` / `--vibe-home` | `~/.vibe` | Vibe home folder |
| `CLAUDE_PROJECTS` / `--claude-projects` | `~/.claude/projects` | Claude Code transcripts folder |
| `SWARM_SLUG` / `--project-slug` | from `SWARM_PROJECT` | Claude Code folder name of the project, if it can't be derived (e.g. in a container) |
| `SWARM_ALLOWED_HOSTS` | none | Extra host names the page may be opened under (comma list) |
| `OLLAMA_HOST` | `127.0.0.1:11434` | Ollama server |
| `SWARM_LLM_PROXY` | off | Base URL of any OpenAI-compatible API (LiteLLM, vLLM, LM Studio server, OpenRouter…) |
| `SWARM_LLM_PROXY_KEY` | none | API key for the proxy. Read from the environment only, never put on a command line. |
| `--host` / `--port` | `127.0.0.1` / `8377` | Bind address and port of the web page |

Example with everything:

```bash
SWARM_PROJECT='C:\Programming\Tenders' SWARM_TITLE=Tenders \
SWARM_LLM_PROXY=http://localhost:4000 SWARM_LLM_PROXY_KEY=sk-... \
OLLAMA_HOST=127.0.0.1:11434 python swarm_monitor.py --port 8377
```

### Board from the command line

```bash
python swarm_monitor.py board show                 # print board.json
python swarm_monitor.py board request "ship it"    # set the request text
python swarm_monitor.py board set "task title" --status waiting --owner dba --approve "OK to proceed?"
python swarm_monitor.py board remove "task title"
python swarm_monitor.py board approvals [--pending]
```

---

## HTTP API

| Method | Path | What |
|---|---|---|
| GET | `/api/state` | Everything the page shows: sessions, swarm, roster, tasks, board, agents, endpoints, project_state |
| GET | `/api/board` | The task board |
| GET | `/api/events` | Server-sent events: `sessions`, `swarm`, `roster`, `tasks`, `task`, `board` |
| GET | `/api/cli-models` | Models per CLI (refreshed in the background) |
| GET | `/api/tasks/<id>/log` | Log of one task |
| GET | `/api/health` | `{"ok": true}` (Docker healthcheck) |
| POST | `/api/tasks` | `{prompt, agent?, cli \| clis[], model?}` sends a task (403 when dispatch is off) |
| POST | `/api/tasks/<id>/stop` | Stop a task |
| POST | `/api/sessions/<id>/run` | `{prompt, cli}` resumes a session with a new prompt |
| POST | `/api/models` | Change a role's CLI/model |
| POST | `/api/board/approve` | `{id}` approves a waiting board item once |
| POST | `/api/project` | `{path}` switches the monitored folder at runtime (the folder switcher) |
| POST | `/api/model-current` | `{model, cli}` sets the folder's default model (empty = auto) |

All POSTs require `X-Swarm-Token` (see [Security model](#security-model)).

---

## Files

```
swarm_monitor.py               start here (flags + board subcommand)
swarmmon/config.py             settings (environment variables)
swarmmon/server.py             web server, API, guards, live events
swarmmon/sessions.py           Claude Code sessions and tokens
swarmmon/sources.py            Antigravity + Vibe sessions, agy swarm board, Ollama/proxy checks
swarmmon/agents.py             Claude Code subagent cards
swarmmon/tasks.py              sending tasks to the CLIs, their logs and tokens
swarmmon/llmcall.py            one streaming chat completion (proxy, Ollama without CLI)
swarmmon/roster.py             roles and their models
swarmmon/models.default.json   default model per role (in git)
swarmmon/board.py              task board and approvals
swarmmon/project.py            git and project summaries
web/                           the page (index.html, app.js, styles.css)
Dockerfile, docker-compose.yml, deploy.sh, .env.example   container deployment
start.cmd, stop.cmd, install-autostart.cmd               Windows background start
board.example.json             seed for <data>/board.json
test_monitor.py                unittest suite (server on a free port, temp data dir)
```

Run the tests: `python -m pytest test_monitor.py` (or `python test_monitor.py`).

---

## Troubleshooting

- **A session's folder looks wrong.** Restart the monitor after updating; paths come from
  the session's own working directory.
- **No Vibe sessions shown.** Is `SWARM_VIBE` not `0`? Are sessions under
  `~/.vibe/logs/session/` (or `VIBE_HOME`)? Vibe sessions older than 14 × `SWARM_HOURS`
  are hidden.
- **No swarm shown.** Is there a `members.json` under
  `~/.gemini/antigravity-cli/brain/*/.system_generated/swarm/`? Was the swarm active in the
  last week? Is `SWARM_AGY` not `0`?
- **ollama shows `○ down`.** Start Ollama (`ollama serve`) or set `OLLAMA_HOST`.
- **proxy shows `○ off`.** Set `SWARM_LLM_PROXY`. **`○ unreachable`**: check the URL and `SWARM_LLM_PROXY_KEY`.
- **"send" gets 403.** The page's token meta is stale (reload), `SWARM_DISPATCH=0`, or the
  `Origin`/`Host` headers don't match — open the page via `http://localhost:8377`.
- **Page changes don't show.** The server sends no-cache headers. Reload the page; if Python files
  changed, restart the server.
