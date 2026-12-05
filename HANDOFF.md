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

## Remaining steps (in order)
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
