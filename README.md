# Sworm GUI

Two apps live here (all changes stay in this folder; nothing is written to Tenders):

1. **Sworm GUI** (Node.js, port 3777) — dispatch/manage agent tasks via claude/agy/vibe CLIs.
2. **Swarm Monitor** (Python stdlib, port 8377) — web dashboard showing how agents
   work together: live Claude sessions, swarm roster, task board with token usage.

A local web dashboard to show and manage a swarm of AI agents running through
the `claude`, `agy`, and `vibe` CLIs (plus custom commands). Zero npm
dependencies — plain Node.js (>= 20).

## Run

```bash
npm start          # or: node server.js
# open http://localhost:3777   (PORT env var to change)
```

## What it does

- **Agents** — each agent is a named config: CLI type (`claude` / `agy` / `vibe` / `custom`),
  optional model, working directory, and an auto-approve toggle. Agents are
  persisted in `data/agents.json`.
- **Tasks** — dispatch a prompt from the top composer (auto-assigned to an idle
  agent, round-robin) or from an agent card directly (Ctrl+Enter to send).
  A FIFO queue holds tasks while all agents are busy.
- **Live output** — every agent run streams stdout/stderr and parsed
  stream-json events to the GUI over Server-Sent Events; full logs are appended
  to `data/logs/<agent-id>.log`.
- **Control** — stop a running agent (kills the process tree), clear its log,
  remove the agent.

## How tasks run

Each task spawns a headless one-shot process:

| CLI    | command                                                            |
|--------|--------------------------------------------------------------------|
| claude | `claude -p <prompt> --output-format stream-json [--model M] [--dangerously-skip-permissions]` |
| agy    | `agy -p <prompt> --output-format stream-json [--model M] [--dangerously-skip-permissions]`    |
| vibe   | `vibe -p <prompt> --output streaming [--model M] [--auto-approve]`                            |
| custom | your template with `{prompt}` substituted, run via `cmd /c`       |

## Swarm display (Tenders-style projects)

Point the app at a repo with a `.claude/agents/` roster (default
`C:/Programming/Tenders`, override with `SWARM_PROJECT` env var):

```bash
SWARM_PROJECT="C:/path/to/repo" npm start
```

The top **Swarm** panel shows the live project state:

- **Roster** — roles parsed from `.claude/agents/*.md` frontmatter (name,
  model, description); each role is auto-registered as an agent (click a chip
  to jump to its card).
- **Git** — current branch, uncommitted changes, recent commits.
- **Stages (STATUS.md)** — progress bar and per-stage done/open counts.
- **Reviews (REVIEW.md)** — approved vs open (`PENDING`/`CHANGES_REQUESTED`).
- **DB tasks (DB_TASKS.md)** — TODO count and list.
- **Open items (HANDOFF_AGY.md)** — numbered open items.

Dispatching a task to a role agent runs the CLI with `--agent <role>` in the
project directory, e.g. `claude -p <brief> --output-format stream-json --agent qa`.

## API

- `GET /api/agents` · `POST /api/agents` · `PATCH/DELETE /api/agents/:id`
- `POST /api/agents/:id/run` `{prompt}` · `POST /api/agents/:id/stop`
- `GET /api/tasks` · `POST /api/tasks` `{prompt, agentId?}`
- `GET /api/events` — SSE stream of `agent.status`, `agent.output`, `task.*`

## Swarm Monitor (Python web GUI, port 8377)

```bash
python swarm_monitor.py --port 8377     # open http://localhost:8377
SWARM_PROJECT="C:/path/to/repo" python swarm_monitor.py   # tasks run in that repo
```

Shows, live over SSE:

- **Live Claude sessions** — every `~/.claude/projects/*/*.jsonl` session: project,
  model, active/idle, first prompt (what it's working on), last event, and token
  usage (input / output / cache read / cache write / total).
- **Swarm roster** — roles parsed from `swarm/agents/*.md` (copied from
  Tenders `.claude/agents/`), each showing its Claude tier and the suitable
  **Mistral model** (`swarm/models.json`); roles with a running task are highlighted.
- **Task board** — dispatch a task to a role (runs `claude|agy|vibe -p … --agent <role>`
  in `SWARM_PROJECT`); columns queued / running / done / error with per-task token
  counts parsed from stream-json usage events, per-task log viewer, stop button.

### Mistral model per role (`swarm/models.json`)

Tasks dispatched with the **vibe** CLI default to the role's Mistral model
(`vibe -p <task> --agent <role> --model <mistral-alias>`), following the Tenders
tier rule — mechanical → small, implementation/review → medium, hard design → large:

| role | tier | model (vibe alias) |
|---|---|---|
| architect, dba, backend, frontend, scraper, qa | design / implementation | `mistral-large-4-0` (only registered Mistral alias) |
| devops, tech-writer | mechanical | `zai-glm-5-3-flash` (cheapest registered alias) |

Registered in the local vibe keyring: `mistral-large-4-0`, `deepseek-v4-1-flash-1017`, `zai-glm-5-3`, `zai-glm-5-3-flash`. Per-task token usage for vibe runs is read from the `export.json` that `vibe --output-dir` writes on exit. The model can be overridden per task in the composer dropdown.

Smoke test: `python test_monitor.py` (server must be running).

Notes:

- All runtime data (`tasks.json`, `task-logs/`, `agent-prompts/`) is stored in the
  app's own folder (`sworm-gui/data/`), no matter which directory you start it from.
- The **Task board** panel has two tabs: *Task board* (queued/running/done/error cards)
  and *Tokens used* — per-task and total input / output / cache-read / cache-write tokens.
- `swarm/agent-descriptions.md` — full prepared briefs for every role per runtime:
  claude (`--agent <role>`), mistral/vibe (`--system-prompt-file` + `--model <alias>`),
  and the antigravity swarm spec.

## Smoke test (Node GUI)

```bash
node server.js &   # then in another shell:
node test-e2e.mjs  # creates an echo agent, runs a task, checks SSE + logs
```
