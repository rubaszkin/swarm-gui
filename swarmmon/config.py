"""Runtime settings, shared by all modules. Set once by swarm_monitor.main() from
command-line flags and environment variables (the same names work locally and in Docker)."""

import os
import re
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

# project repository: roles (.claude/agents), STATUS/REVIEW/DB_TASKS/HANDOFF, git, task cwd
PROJECT = os.environ.get('SWARM_PROJECT') or os.getcwd()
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
HOURS = int(os.environ.get('SWARM_HOURS') or 12)
TITLE = os.environ.get('SWARM_TITLE') or ''
# extra host names the page may be opened under (comma list); localhost names always allowed
ALLOWED_HOSTS = {h.strip().lower() for h in (os.environ.get('SWARM_ALLOWED_HOSTS') or '').split(',') if h.strip()}
# per-process secret: every POST must carry it (X-Swarm-Token header)
TOKEN = secrets.token_urlsafe(24)


def project_slug():
    """Claude Code names a project folder after its path: each non-alphanumeric char becomes '-'."""
    return SLUG or re.sub(r'[^A-Za-z0-9]', '-', str(Path(PROJECT).resolve()))


def board_file():
    return DATA_DIR / 'board.json'


def title():
    return TITLE or f'{Path(PROJECT).name} swarm'


# Windows: a console program started from pythonw.exe opens a visible console window.
# Pass creationflags=NO_WINDOW to every subprocess call.
import subprocess as _sp
NO_WINDOW = getattr(_sp, 'CREATE_NO_WINDOW', 0)
