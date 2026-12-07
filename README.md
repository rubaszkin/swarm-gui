# Swarm Monitor

A local web dashboard that shows what your AI coding agents are doing, all on one page.
It watches **Claude Code** and **Antigravity (agy)** sessions, including agy's built-in
**swarm**, and can send tasks to the `claude`, `agy`, `vibe`, `ollama` and `lms` CLIs,
or to any OpenAI-compatible LLM proxy.

It is a plain Python app (standard library only, no `pip install`). It only reads
the agents' own files. It never writes into your project or into the agents' folders.

> This folder also still holds the older Node.js "Sworm GUI" (`server.js`, port 3777).
> It is being replaced by this app; see [Old Node GUI](#old-node-gui-being-removed).

---

## Quick start

```bash
python swarm_monitor.py                 # open http://localhost:8377
```

To watch one project folder (recommended), say which one:

```bash
# Git Bash / Linux / macOS
SWARM_PROJECT='C:\Programming\Tenders' SWARM_TITLE=Tenders python swarm_monitor.py

# PowerShell
$env:SWARM_PROJECT='C:\Programming\Tenders'; $env:SWARM_TITLE='Tenders'; python swarm_monitor.py

# another port
python swarm_monitor.py --port 8400
```

Then open **http://localhost:8377** in a browser. The page updates by itself: it gets
live events from the server and also reloads its data every 5 seconds.
The server only listens on `127.0.0.1`, so other computers can't open it.

Requirements: Python 3.9 or newer. To *send* tasks you also need the CLIs you want to
use on your `PATH` (`claude`, `agy`, `vibe`, `ollama`, `lms`). Just watching needs none of them.

---

## What you see on the page

The page is laid out like a terminal diagram, read from top to bottom:

```
 TENDERS  ● live
 folder C:\Programming\Tenders · cli antigravity · Gemini 4 Neon · subagents 8 · running 1 · waiting 7
 ───────────────────────────────────────────────────────────────────────────────
 ■ gemini 4 neon · lead (antigravity)   ■ opus 5.5 · claude code      ← legend: colour = model family
 ┌ SWARM OVERVIEW ┐        ┌──── lead session ────┐
 │ goal, groups,  │        └──────────┬───────────┘
 │ who is working │        ┌──── DISPATCH layer ──┐
 │                │        └──────────┬───────────┘
 │                │     ┌──────┬──────┼──────┬──────┐
 │                │     card   card   card   card   card     ← subagents / swarm members / tasks
 │                │        ┌──── back to lead ────┐
 └────────────────┘        └──────────────────────┘
 posts            (agy swarm board, with the selected message on the right)
 session log      (latest events from every source)
 tokens           (token statistics)
 roster           (roles you can send tasks to)
 ~/Tenders $ swarm --role … --cli … --model … <task>  [send]   ← command line
 status line: lead · subagents · tasks · swarm · board · ollama · sessions · tokens
```

### Header

| Item | Meaning |
|---|---|
| **title** | `SWARM_TITLE`, or the project folder's name |
| **● live** (green) / **○ waiting** (brown) | Green when the lead session or any subagent, swarm member or task is working right now. Brown when everything is idle. |
| **folder** | The project folder being watched (`SWARM_PROJECT`) |
| **cli** | The tool and model of the main ("lead") session, e.g. `claude code · Opus 5.5` or `antigravity · Gemini 4 Neon` |
| **subagents** | Claude Code subagents + agy swarm members (the swarm coordinator is not counted, it is the lead) |
| **running** | Dispatched tasks running + subagents running + swarm members working |
| **waiting** | Dispatched tasks queued + swarm members waiting for work |
| **● connected** (top right) | The live event stream to the server is open; "reconnecting" means the server is gone |

Hover over the numbers to see what they are made of.

### Lead session (top box)

The main session for this folder: the newest **live** Claude Code or Antigravity session
whose folder is `SWARM_PROJECT` (or any live session if none is). It shows:
- its model and tool;
- the first prompt, i.e. what it was asked to do;
- its token count;
- whether it is live or how long it has been idle.

A session counts as **live** when its file changed in the last 2 minutes.
Click the box to see all sessions; pick one to run a new prompt inside it (resume).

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
| **claude · folder** / **agy · folder** | Other live sessions on this computer |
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
  - The bar counts members that are waiting (their part is handed back) out of all members in the group.
- **Otherwise:** the **TASK BOARD** from `<data>/board.json` (request, running, waiting,
  next, done, items to approve).

### Posts (only when an agy swarm exists)

The swarm's message board, as in agy's own Swarm pane:
- **left:** the latest 100 posts, as `#number  date time  author  text`, with `@mentions` highlighted;
- **right:** the full text of the selected post.

**[follow: on]** keeps the newest post selected. Click any post to read it, which turns
follow off. Click `[follow: off]` to turn it back on.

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

Rows:
- the lead;
- each swarm member;
- other live sessions;
- one row for earlier sessions in this folder (hover to list them);
- dispatched tasks per CLI;
- **all** at the bottom.

Each conversation is counted once. Counts are since each session started.

Where the numbers come from:
- **Claude Code:** the `usage` of every message in the session's `.jsonl`.
- **agy:** every model call in `brain/<conversation>/.system_generated/logs/transcript.jsonl`.
- **Dispatched tasks:**
  - `claude` and `agy`: their stream-json output;
  - `vibe`: its `export.json`;
  - `ollama` and `lms`: their stats;
  - proxy: the API's `usage`.

### Roster

The roles you can **send tasks to**, from `<project>/.claude/agents/*.md`. Each row shows
role, tier (design / implementation / mechanical), CLI and model. A `●` marks a role
with a task running.

Click a model to pick another one: the menu lists every model of every installed CLI.
Your choice is saved in `<data>/models.json`, on top of the defaults in `swarm/models.json`.
Your project's files are never changed. The next task for that role uses it.

The roster is **not** the agy swarm. Swarm members are shown on the 🐝 cards and can only
be watched, not changed, from here.

### Command line (bottom)

```
~/Tenders $ swarm  --role backend  --cli [claude agy vibe ollama lms proxy]  --model auto  <task>   [send ⏎]
```

1. Pick a **role** (or `orchestrator` = no role).
2. Tick one or more **CLIs**. With several ticked, the same task goes to each of them as
   separate tasks, which is handy to compare models.
3. Pick a **model**, or keep `auto` (the role's model from the roster, else the CLI's default).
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

`SWARM_DISPATCH=0` turns sending off, so the page only watches.

### Status line (very bottom)

Lead state · subagents running/total · tasks running/queued · swarm members working ·
board items to approve · Ollama models loaded · proxy up/down · **sessions** (click: list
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
- **Waiting vs working:**
  - **waiting:** the member's last step parked it in `swarm_wait` ("Waiting for a
    message…"), or its turn ended on a plain reply;
  - **working:** anything else;
  - **killed:** marked killed in the roster.
- **Model names:** agy ids like `gemini-4-neon-high` are shown as *Gemini 4 Neon (High)*.

---

## Where data comes from

| Source | Files / endpoints | Shown as |
|---|---|---|
| Claude Code | `~/.claude/projects/<folder>/*.jsonl` (`CLAUDE_PROJECTS`) | sessions, subagent cards, tokens |
| Antigravity | `~/.gemini/antigravity-cli/history.jsonl`, `conversations/<id>.db`, `brain/…` (`AGY_HOME`) | sessions, swarm, tokens |
| Ollama | `OLLAMA_HOST` (default `http://127.0.0.1:11434`): `/api/tags`, `/api/ps`, checked every 10 s | dispatch layer, status line, model menu |
| LLM proxy | `SWARM_LLM_PROXY` + `/v1/models`, checked every 10 s | dispatch layer, status line, model menu |
| Project | `<project>/.claude/agents/*.md` | roster |
| This app | `<data>/tasks.json`, `task-logs/`, `board.json`, `models.json` | tasks, board, model overrides |

Claude Code names its folders after the project path with every `\`, `:`, `_` and `.`
turned into `-`. To show the real path, Swarm Monitor uses the working directory written
in the session itself. If that is missing, it matches the folder name against the folders
on disk, e.g. `C--Programming-ai-agents` → `C:\Programming\AI_Agents`.

---

## Settings

All settings are environment variables:

| Variable | Default | What it does |
|---|---|---|
| `SWARM_PROJECT` | current folder | Project to watch; tasks run here; roles come from its `.claude/agents/` |
| `SWARM_TITLE` | folder name | Title at the top of the page |
| `SWARM_DATA` | `<this app>/data` | Where tasks, logs, board and model overrides are saved |
| `SWARM_HOURS` | `12` | How far back subagents are shown (agy sessions and swarms: 14 × this) |
| `SWARM_DISPATCH` | `1` | `0` = watch only, no sending |
| `SWARM_AGENTS` | `1` | `0` = don't read Claude Code subagents |
| `SWARM_AGY` | `1` | `0` = ignore Antigravity |
| `AGY_HOME` | `~/.gemini/antigravity-cli` | Antigravity data folder |
| `CLAUDE_PROJECTS` | `~/.claude/projects` | Claude Code transcripts folder |
| `SWARM_SLUG` | from `SWARM_PROJECT` | Claude Code folder name of the project, if it can't be derived (e.g. in a container) |
| `OLLAMA_HOST` | `127.0.0.1:11434` | Ollama server |
| `SWARM_LLM_PROXY` | off | Base URL of any OpenAI-compatible API (LiteLLM, vLLM, LM Studio server, OpenRouter…) |
| `SWARM_LLM_PROXY_KEY` | none | API key for the proxy. It is read from the environment only, never put on a command line. |
| `--port` (flag) | `8377` | Port of the web page |

Example with everything:

```bash
SWARM_PROJECT='C:\Programming\Tenders' SWARM_TITLE=Tenders \
SWARM_LLM_PROXY=http://localhost:4000 SWARM_LLM_PROXY_KEY=sk-... \
OLLAMA_HOST=127.0.0.1:11434 python swarm_monitor.py --port 8377
```

---

## HTTP API

| Method | Path | What |
|---|---|---|
| GET | `/api/state` | Everything the page shows: sessions, swarm, roster, tasks, board, agents, endpoints |
| GET | `/api/events` | Server-sent events: `sessions`, `swarm`, `roster`, `tasks`, `task` |
| GET | `/api/cli-models` | Models per CLI (refreshed in the background) |
| GET | `/api/tasks/<id>/log` | Log of one task |
| GET | `/api/health` | `{"ok": true}` |
| POST | `/api/tasks` | `{prompt, agent?, cli \| clis[], model?}` sends a task |
| POST | `/api/tasks/<id>/stop` | Stop a task |
| POST | `/api/sessions/<id>/run` | `{prompt, cli}` resumes a session with a new prompt |
| POST | `/api/models` | Change a role's CLI/model |

---

## Files

```
swarm_monitor.py        start here
swarmmon/config.py      settings (environment variables)
swarmmon/server.py      web server, API, live events
swarmmon/sessions.py    Claude Code sessions and tokens
swarmmon/agents.py      Claude Code subagent cards
swarmmon/sources.py     Antigravity sessions, swarm board and tokens; Ollama and proxy checks
swarmmon/tasks.py       sending tasks to the CLIs, their logs and tokens
swarmmon/llmcall.py     one streaming chat completion (proxy, Ollama without CLI)
swarmmon/roster.py      roles and their models
swarmmon/board.py       task board and approvals
swarmmon/project.py     git and project summaries
web/                    the page (index.html, app.js, styles.css)
swarm/models.json       default model per role
HANDOFF.md              work in progress and next steps
```

Smoke test: start the server, then `python test_monitor.py`.

---

## Troubleshooting

- **A session's folder looks wrong.** Restart the monitor after updating; paths come from
  the session's own working directory.
- **No swarm shown.** Is there a `members.json` under
  `~/.gemini/antigravity-cli/brain/*/.system_generated/swarm/`? Was the swarm active in the
  last week? Is `SWARM_AGY` not `0`?
- **ollama shows `○ down`.** Start Ollama (`ollama serve`) or set `OLLAMA_HOST`.
- **proxy shows `○ off`.** Set `SWARM_LLM_PROXY`. **`○ unreachable`**: check the URL and `SWARM_LLM_PROXY_KEY`.
- **"send" does nothing.** Check that the CLI is on `PATH` and that `SWARM_DISPATCH` is not `0`.
  The task's card or log shows the error.
- **Page changes don't show.** The server sends no-cache headers. Reload the page; if Python files
  changed, restart the server.

---

## Old Node GUI (being removed)

`server.js` (port 3777, `npm start`) is the earlier Node.js version: agent configs, a task
queue and live output for `claude` / `agy` / `vibe` / custom commands. Everything it did is
moving into Swarm Monitor; it and `src/`, `public/`, `package.json`, `test-e2e.mjs`,
`test-project.mjs` will be deleted (see `HANDOFF.md`).
