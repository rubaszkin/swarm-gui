# HANDOFF: swarm-gui — unified Python swarm monitor (COMPLETE)

Goal (user request 2026-12-05): one Python app (stdlib only) replacing both the Node
"Sworm GUI" (port 3777) and `swarm-live`, running locally (pythonw) and in Docker,
with the security issues from review fixed.

Status: done and merged to `main` (see README.md for the full guide).

- Watches Claude Code, Antigravity (agy) and Mistral Vibe sessions + agy native swarms.
- Task board with approvals (`board` CLI subcommand + approve button in the UI),
  agents-now cards, project panel, dispatch to claude/agy/vibe/ollama/lms/proxy.
- Security: 127.0.0.1 default, `X-Swarm-Token` on every POST, Origin/Host allowlist,
  JSON-only POSTs. `SWARM_DISPATCH=0` (Docker default) makes the page watch-only.
- Docker: `Dockerfile`, `docker-compose.yml`, `deploy.sh`, `.env.example`;
  Windows: `start.cmd` / `stop.cmd` / `install-autostart.cmd`.
- Tests: `python -m pytest test_monitor.py` — 11 unittests, all passing.

If you pick this up again: run the tests, then `python swarm_monitor.py` and open
http://localhost:8377. Settings are env vars / CLI flags — see the README table.
