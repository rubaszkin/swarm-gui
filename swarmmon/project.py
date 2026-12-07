"""Project state of a repo structured like Tenders: git, STATUS.md stages, REVIEW.md verdicts,
DB_TASKS.md tasks and HANDOFF_AGY.md open items. Every part is optional."""

import re
import subprocess
from pathlib import Path

from . import config


def _read(rel):
    try:
        return (Path(config.PROJECT) / rel).read_text(encoding='utf-8')
    except OSError:
        return None


def _git(*args):
    try:
        r = subprocess.run(['git', '-c', 'safe.directory=*', '-C', str(config.PROJECT), *args],
                           capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=5, creationflags=config.NO_WINDOW)
        return r.stdout.strip() if r.returncode == 0 else None
    except Exception:
        return None


def git_state():
    if not config.PROJECT:
        return {'branch': None, 'is_repo': False, 'dirty': 0, 'dirty_files': [], 'commits': []}
    branch = _git('branch', '--show-current') or _git('rev-parse', '--short', 'HEAD')
    dirty = _git('status', '--porcelain') or ''
    log = _git('log', '-5', '--oneline') or ''
    files = [x for x in dirty.splitlines() if x]
    return {'branch': branch, 'is_repo': branch is not None, 'dirty': len(files),
            'dirty_files': files[:20], 'commits': log.splitlines()}


def stages():
    text = _read('STATUS.md') or ''
    out, cur = [], None
    for line in text.splitlines():
        h = re.match(r'^##\s+(.+)$', line)
        if h:
            cur = {'title': h.group(1).strip(), 'done': 0, 'open': 0}
            out.append(cur)
        elif cur and re.match(r'^-\s+\[x\]', line, re.I):
            cur['done'] += 1
        elif cur and re.match(r'^-\s+\[\s\]', line):
            cur['open'] += 1
    return out


def reviews():
    text = _read('REVIEW.md') or ''
    rows = []
    for line in text.splitlines():
        if not line.startswith('|') or '---' in line:
            continue
        cells = [c.strip() for c in line.strip('|').split('|')]
        if len(cells) < 4 or not cells[0] or cells[0].lower().startswith(('изменение', 'change')):
            continue
        rows.append({'change': cells[0][:120], 'status': cells[3]})
    return {'approved': sum(bool(re.search('APPROVED', r['status'], re.I)) and not
                            re.search('CHANGES', r['status'], re.I) for r in rows),
            'open': [r for r in rows if re.search('PENDING|CHANGES_REQUESTED', r['status'], re.I)][:10]}


def db_tasks():
    text = _read('DB_TASKS.md') or ''
    tasks, cur = [], None
    for line in text.splitlines():
        h = re.match(r'^#{3,4}\s+(DB-\S+)\s*(.*)$', line)
        if h:
            cur = {'id': h.group(1), 'title': h.group(2).strip()[:120], 'status': 'UNKNOWN'}
            tasks.append(cur)
            continue
        s = re.match(r'^-\s+\**Status:?\**:?\s*(.+)$', line, re.I)
        if s and cur:
            cur['status'] = s.group(1).strip()[:80]
    return {'todo': [t for t in tasks if t['status'].upper().startswith('TODO')][:15], 'total': len(tasks)}


def handoff():
    text = _read('HANDOFF_AGY.md') or ''
    m = re.search(r'##\s+\d+\.\s*Otwarte sprawy.*?(?=\n##?\s|\Z)', text, re.S | re.I)
    items = []
    for line in (m.group(0).splitlines() if m else []):
        i = re.match(r'^\d+\.\s+(.+)$', line)
        if i and len(items) < 10:
            items.append(i.group(1).replace('**', '').strip()[:140])
    return items


def state():
    return {'path': str(config.PROJECT), 'git': git_state(), 'stages': stages(), 'review': reviews(),
            'db_tasks': db_tasks(), 'handoff': handoff()}
