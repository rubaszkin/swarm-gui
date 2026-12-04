# Prepared agent descriptions — claude / mistral / antigravity

Ready-to-use briefs for every swarm role, per agent runtime. Role definitions live in
`swarm/agents/*.md` (copied from the Tenders project); model mapping in `swarm/models.json`.

---

## 1. Claude agents (`claude -p <brief> --agent <role> --output-format stream-json`)

Run in the project directory (e.g. `C:/Programming/Tenders`), where `.claude/agents/` defines the roles.

| role | model tier | zone (only this role may edit) |
|---|---|---|
| architect | sonnet (opus for hard design) | `/infra`, `/scripts`, `/docs`, `docker-compose*.yml`, `Makefile`, `AGENTS.md`, `CONTRACTS.md`, `.env.example`, `/backend/app/models`, Alembic, `frontend/src/types/api.ts` |
| backend | sonnet | `/backend/app/api`, `/backend/app/services`, `/backend/app/core` |
| frontend | sonnet | `/frontend` (except `src/types/api.ts`) |
| scraper | sonnet | `/backend/app/ingestion`, `/backend/app/matching` |
| qa | sonnet | `/tests`, `/backend/scripts/seed.py` — fresh-context review only, MUST approve before any commit |
| dba | sonnet (opus for hard design) | `DB_TASKS.md`, `docs/db/`; prod DB read-only; designs, architect applies models/migrations |
| devops | haiku | git commit/push, CI, deploys to `docker-lab` per `AGENTS.md` §3 — ONLY after QA APPROVED + explicit user approval |
| tech-writer | haiku | `README.md`, `STATUS.md`, user/ops guides |

**Prepared brief template (claude):**

```
You are the `<role>` agent of the Tender Monitor swarm. Read AGENTS.md, CONTRACTS.md,
STATUS.md and git status first. Work ONLY in your zone (see table above). Follow the
Grounding Rule (use docs/fixtures, never invent API fields), keep files under ~300 lines,
and finish with a Handoff report: Changed files / Verification (exact commands + exit codes) /
Contracts affected / Review requested from / Next-Blockers.
Task: <task>
```

---

## 2. Mistral agents (vibe — `vibe -p <brief> --system-prompt-file swarm/agent-prompts/<role>.md --model <alias>`)

The Swarm Monitor dispatches vibe with the role's markdown as `--system-prompt-file`
(vibe does not read `.claude/agents/`). Registered model aliases in the local vibe
keyring: `mistral-large-4-0`, `deepseek-v4-1-flash-1017`, `zai-glm-5-3`, `zai-glm-5-3-flash`.

| role | tier | model alias | why |
|---|---|---|---|
| architect | design | `mistral-large-4-0` | API/DB schema and infra decisions need the strongest reasoning |
| dba | design | `mistral-large-4-0` | storage design, migrations, backfill plans |
| backend | implementation | `mistral-large-4-0` | FastAPI endpoints/services (only registered Mistral alias) |
| frontend | implementation | `mistral-large-4-0` | Next.js/TS UI against a fixed OpenAPI contract |
| scraper | implementation | `mistral-large-4-0` | connector parsing/normalization needs reliable grounding |
| qa | implementation | `mistral-large-4-0` | fresh-context review of diffs and contracts |
| devops | mechanical | `zai-glm-5-3-flash` | mechanical commit/push/deploy steps once QA approved |
| tech-writer | mechanical | `zai-glm-5-3-flash` | STATUS.md/README doc edits |
| (no role) | orchestrator | `mistral-large-4-0` | default |

**Prepared brief template (mistral/vibe):**

```
You are the `<role>` agent of the Tender Monitor swarm running on Mistral via the vibe CLI.
Read AGENTS.md, CONTRACTS.md, STATUS.md and `git status` first. Work ONLY in your zone.
Grounding Rule: use docs/fixtures and real command output, never invent API fields or test
results; if data is missing, stop and report BLOCKED instead of guessing. Keep files under
~300 lines. Finish with a Handoff report: Changed files / Verification (commands + exit codes) /
Contracts affected / Review requested from / Next-Blockers.
Task: <task>
```

---

## 3. Antigravity swarm (from `antigravity_swarm.md` spec)

Antigravity runs the swarm as an **orchestrator + specialized agents** with zero hidden memory:
all context lives in repo markdown files (`AGENTS.md`, `CONTRACTS.md`, `STATUS.md`, `REVIEW.md`).

| agent | responsibility |
|---|---|
| agent-architect | repo skeleton, contracts (`docs/openapi.yaml`, fixtures), DB models + Alembic, docker-compose, Makefile, Debian scripts (`setup_debian.sh`, `backup.sh`, `restore.sh`) |
| agent-ingestion | connectors BZP (rate limit 30 req/min, page size 100), TED (POL), Baza Konkurencyjności; normalization, dedup on `(source_name, external_id)`, Matching Engine (CPV prefix, Polish morphology, minus-words, voivodeship, budget) |
| agent-backend | JWT auth, CRUD API strictly per `openapi.yaml`, tender statuses, CPV autocomplete, SMTP notifications via Celery + `notifications` table |
| agent-frontend | Next.js App Router + TS strict + Tailwind + lucide, full Polish UI (`locales/pl.json`): login/register, tender dashboard, tender details, alerts, notification history |
| agent-qa | pytest suite, `make verify-contracts` (exported OpenAPI vs `docs/openapi.yaml`), `make check-stubs` (no TODO/FIXME/pass in prod code), `seed.py`, E2E scenario, backup/restore checks |

**Operating rules (antigravity):** strict file ownership per agent (no merge conflicts);
contract changes only via architect/orchestrator; every task accepted only on objective
exit-code-0 gates (`ruff`, `mypy`, `pytest`, `eslint`, `tsc --noEmit`, `docker compose config`);
cross-review matrix — every change reviewed by the consumer agent in fresh context, verdicts
`APPROVED` / `CHANGES_REQUESTED` recorded in `REVIEW.md`; escalate to orchestrator after 2 rounds;
standardized Handoff report after each subtask; all config via `.env` (12-factor), no cloud
vendor services, PostgreSQL + named Docker volumes, auto `alembic upgrade head` on start.

**Prepared brief template (antigravity):**

```
You are <agent> in the Antigravity swarm for the Tender Monitor project.
Read AGENTS.md, CONTRACTS.md, STATUS.md, REVIEW.md and `git status` first — that is your
entire context (zero hidden memory). Edit ONLY files in your ownership zone. Ground every
external API call in docs/fixtures samples. Acceptance = objective gates exit code 0, not your
word. Report via Handoff: Changed files / Verification / Contracts affected / Review requested
from / Next-Blockers. If blocked, set STATUS.md to BLOCKED and say what fact is missing.
Task: <task>
```
