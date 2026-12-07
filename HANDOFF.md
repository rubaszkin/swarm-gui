# HANDOFF: unify swarm-gui + swarm-live (branch `drubaszkin/unified`, work in progress)

Goal (user request 2026-12-05): one Python app (stdlib only) that replaces both the Node "Sworm GUI"
(port 3777) and `swarm-live` (branch `swarm` of rubaszkin/tenders), runs locally (pythonw) and in Docker,
and fixes the security issues found in review.

## Done on this branch
- `swarmmon/config.py`: all paths/flags from env (`SWARM_PROJECT`, `SWARM_DATA`, `CLAUDE_PROJECTS`, `SWARM_SLUG`,
  `SWARM_AGENTS`, `SWARM_DISPATCH`, `SWARM_HOURS`, `SWARM_ALLOWED_HOSTS`), per-process `TOKEN`, `NO_WINDOW`.
- `swarmmon/board.py`: board.json (running/next/waiting/done) + approve -> approvals.jsonl (ported from swarm-live).
- `swarmmon/agents.py`: Claude Code subagent "Now" cards (ported from swarm-live).
- `swarmmon/project.py`: git + STATUS/REVIEW/DB_TASKS/HANDOFF summaries (ported from Node `src/project.js`).
- `swarmmon/roster.py`: roles read from `<project>/.claude/agents/*.md`; models = `swarm/models.json` defaults
  overlaid by `<data>/models.json` (UI edits no longer touch the tracked file); schema `{tier, cli, model, why}`
  (old `mistral` key still read); tech-writer fixed to agy/haiku.
- `swarmmon/tasks.py`: paths via config, `SWARM_DISPATCH=0` blocks dispatch, role/session/model validation.
- Every subprocess uses `creationflags=config.NO_WINDOW` (no console windows popping up under pythonw).
- Branch `drubaszkin/swarm-look` (on top of this one): `web/` redone after `swarm-example.png`. It has a terminal-style
  diagram with these parts: lead session, dispatch layer, subagent fan-out, back to lead, the board as the left rail,
  the session log, and a prompt line with a status bar. The board is shown read-only there; approving still waits on step 1.
- `swarmmon/sources.py`: Antigravity (agy) conversations from `AGY_HOME` (default `~/.gemini/antigravity-cli`:
  `history.jsonl` + `conversations/<id>.db` mtime/model; agy records no token counts; `SWARM_AGY=0` hides them),
  merged into the sessions list (`source: 'agy'|'claude'`). It also checks Ollama (`OLLAMA_HOST`, `/api/tags`, `/api/ps`)
  and an OpenAI-compatible LLM proxy (`SWARM_LLM_PROXY`, key in `SWARM_LLM_PROXY_KEY`) every 10 s and puts both
  into `/api/state.endpoints`.
- `swarmmon/llmcall.py`: streams one chat completion. It is used by the new `proxy` CLI and by `ollama` when no
  ollama binary is on PATH. `cli-models` lists `agy models`, Ollama and the proxy's `/v1/models`.

- agy native swarm (`sources.agy_swarm()`, in `/api/state.swarm` + SSE `swarm`): reads
  `<AGY_HOME>/brain/<coordinatorConv>/.system_generated/swarm/{members.json,board.jsonl,plan.json}` and each member's
  `brain/<conv>/.system_generated/logs/transcript.jsonl` tail (parked in `swarm_wait` / ended on a reply = waiting).
  It picks the swarm whose coordinator workspace is `SWARM_PROJECT`, else the newest one. The UI shows the plan Overview in the rail,
  members as fan cards, and a posts list plus the selected message. Claude session paths are now decoded against the disk
  (`sessions.decode_project`) and taken from the transcript `cwd`.

## Remaining steps
All steps done on `drubaszkin/swarm-look` (merged to main):
1. server.py: 127.0.0.1 default, X-Swarm-Token on every POST (injected as <meta name="swarm-token">),
   Content-Type: application/json, Origin == Host, Host allowlist (+SWARM_ALLOWED_HOSTS),
   GET /api/board, POST /api/board/approve {id}, board/agents/project_state in /api/state,
   403 on dispatch when disabled.
2. web/: Board panel with approve button + confirm dialog; Agents "Now" cards (warn after 5 min idle);
   Project panel.
3. swarm_monitor.py: --host --port(8377) --project --data --claude-projects --project-slug --no-agents
   --no-dispatch --no-agy --agy-home --no-vibe --vibe-home --title --hours;
   subcommand `board show|request|set|remove|approvals [--pending]`.
4. Node app deleted (server.js, src/, public/, package.json, test-e2e.mjs, test-project.mjs, swarm/);
   roster defaults moved to swarmmon/models.default.json.
5. Dockerfile, docker-compose.yml, .env.example, deploy.sh, start.cmd/stop.cmd/install-autostart.cmd,
   board.example.json, .gitattributes, .gitignore (from branch `swarm` of rubaszkin/tenders).
6. test_monitor.py rewritten as unittest: 11 tests (state, token injection, approve, 403s,
   dispatch disabled, _build_cmd) — all pass.
7. README rewritten.

## Old remaining steps (in order)
1. `server.py`: bind 127.0.0.1 by default; every POST needs header `X-Swarm-Token` == `config.TOKEN`
   (inject into index.html as `<meta name="swarm-token">`), `Content-Type: application/json`, Origin == Host;
   Host allowlist (localhost, 127.0.0.1, [::1] + `SWARM_ALLOWED_HOSTS`); add `GET /api/board`,
   `POST /api/board/approve {id}`; put `board`, `agents`, `project` into `/api/state`; 403 on dispatch when disabled.
2. `web/`: Board panel with approve button + confirm dialog showing the message; Agents "Now" cards
   (warn after 5 min idle); Project panel; `api()` sends the token header.
3. `swarm_monitor.py`: flags `--host --port(8765) --project --data --claude-projects --project-slug --no-agents
   --no-dispatch --title --hours`; subcommand `board request|set|remove|approvals [--pending]`.
4. Delete the Node app (`server.js`, `src/`, `public/`, `package.json`, `test-e2e.mjs`, `test-project.mjs`)
   and the copied `swarm/agents/`.
5. Docker + local: Dockerfile (python:3.12-slim + git, uid 1000, healthcheck `/api/health`), docker-compose.yml
   (127.0.0.1 port, volumes data rw / repo ro / ~/.claude ro, read_only, cap_drop ALL, no-new-privileges,
   `SWARM_DISPATCH=0`), `.env.example`, `deploy.sh` (local or ssh host; read .env with grep, not `source`),
   `start.cmd`/`stop.cmd`/`install-autostart.cmd`, `board.example.json`, `.gitattributes`, `.gitignore`.
   Reference implementation of all of these: branch `swarm` of rubaszkin/tenders.
6. Tests: rewrite `test_monitor.py` as unittest (server on a free port + temp data dir): state, approve,
   403s (bad token, cross-origin, bad Host, wrong content type), dispatch disabled, `_build_cmd`.
7. README rewrite last; then merge to `main`.

Smoke check: `SWARM_PROJECT=<tenders> SWARM_DATA=<tmp> python -c "from swarmmon import roster, agents, project; print(roster.read_roster())"`.
