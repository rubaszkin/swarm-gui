"""Runtime settings, shared by all modules. Set once by swarm_monitor.main() from
command-line flags and environment variables (the same names work locally and in Docker)."""

import os
import re
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

# project repository: roles (.claude/agents), STATUS/REVIEW/DB_TASKS/HANDOFF, git, task cwd.
# Empty = start independently; the user picks a folder in the UI (folder switcher).
PROJECT = os.environ.get('SWARM_PROJECT') or ''
# runtime data: board.json, approvals.jsonl, tasks.json, task-logs/, models.json overrides
DATA_DIR = Path(os.environ.get('SWARM_DATA') or BASE_DIR / 'data')
# Claude Code transcripts (~/.claude/projects)
CLAUDE_PROJECTS = Path(os.environ.get('CLAUDE_PROJECTS') or Path.home() / '.claude' / 'projects')
# transcript folder of the project (default: derived from PROJECT); needed in a container
SLUG = os.environ.get('SWARM_SLUG') or ''
# read Claude Code transcripts (sessions + subagent cards)
AGENTS = os.environ.get('SWARM_AGENTS', '1') != '0'
# allow starting CLI tasks from the page (off in Docker: no CLIs in the image)
DISPATCH = os.environ.get('SWARM_DISPATCH', '1') != '0'
# show subagents active within N hours
try:
    HOURS = int(os.environ.get('SWARM_HOURS') or 12)
except ValueError:
    HOURS = 12
# the folder the process was started with (CLI --project / SWARM_PROJECT); the folder
# switcher may change PROJECT at runtime, this one stays
INITIAL_PROJECT = PROJECT
TITLE = os.environ.get('SWARM_TITLE') or ''
# extra host names the page may be opened under (comma list); localhost names always allowed
ALLOWED_HOSTS = {h.strip().lower() for h in (os.environ.get('SWARM_ALLOWED_HOSTS') or '').split(',') if h.strip()}
# Antigravity CLI (agy) data folder: history.jsonl + conversations/*.db; SWARM_AGY=0 hides agy sessions
AGY_HOME = Path(os.environ.get('AGY_HOME') or Path.home() / '.gemini' / 'antigravity-cli')
AGY = os.environ.get('SWARM_AGY', '1') != '0'
# Mistral Vibe sessions: ~/.vibe/logs/session/session_*/; SWARM_VIBE=0 hides them
VIBE_HOME = Path(os.environ.get('VIBE_HOME') or Path.home() / '.vibe')
VIBE = os.environ.get('SWARM_VIBE', '1') != '0'


def _ollama_url(raw):
    raw = (raw or '127.0.0.1:11434').strip().rstrip('/')
    if '://' not in raw:
        raw = 'http://' + raw
    return raw.replace('://0.0.0.0', '://127.0.0.1')


# Ollama server (same variable the ollama CLI reads)
OLLAMA_URL = _ollama_url(os.environ.get('OLLAMA_HOST'))
# any OpenAI-compatible endpoint (LiteLLM, vLLM, LM Studio server, OpenRouter...); '' = off.
# Its key, if needed, goes in SWARM_LLM_PROXY_KEY.
LLM_PROXY = (os.environ.get('SWARM_LLM_PROXY') or '').strip()
# per-process secret: every POST must carry it (X-Swarm-Token header)
TOKEN = secrets.token_urlsafe(24)


def project_slug():
    """Claude Code names a project folder after its path: each non-alphanumeric char becomes '-'."""
    return SLUG or re.sub(r'[^A-Za-z0-9]', '-', str(Path(PROJECT).resolve()))


def set_project(path):
    """Switch the watched project at runtime (the folder switcher in the UI)."""
    global PROJECT, SLUG
    PROJECT = str(path)
    SLUG = ''  # re-derive from the new path


def board_file():
    return DATA_DIR / 'board.json'


def title():
    return TITLE or (Path(PROJECT).name if PROJECT else 'swarm monitor')


# Windows: a console program started from pythonw.exe opens a visible console window.
# Pass creationflags=NO_WINDOW to every subprocess call.
import subprocess as _sp
NO_WINDOW = getattr(_sp, 'CREATE_NO_WINDOW', 0)
