"""Task board kept by people and agents (Running / Next / Waiting / Done) with approvals.

board.json: {"request": "...", "tasks": [{"title", "owner", "status", "approve"?, "approved"?, "approved_at"?, "id"?}]}
A waiting task with an "approve" message gets an approve button; approving records
approved/approved_at on the task and appends a line to approvals.jsonl next to board.json."""

import hashlib
import json
import threading
from datetime import datetime, timezone

from . import config

STATUSES = ('running', 'next', 'waiting', 'done')
_LOCK = threading.Lock()


def task_id(t):
    return t.get('id') or hashlib.sha1(t.get('title', '').encode('utf-8')).hexdigest()[:10]


def load():
    try:
        board = json.loads(config.board_file().read_text(encoding='utf-8'))
    except (OSError, ValueError):
        board = {'request': '', 'tasks': []}
    if not isinstance(board, dict):
        board = {'request': '', 'tasks': []}
    if not isinstance(board.get('tasks'), list):
        board['tasks'] = []
    for t in board['tasks']:
        if isinstance(t, dict):
            t.setdefault('status', 'next')
            t.setdefault('title', '')
            t['id'] = task_id(t)
    return board


def save(board):
    path = config.board_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(board, ensure_ascii=False, indent=1), encoding='utf-8')
    tmp.replace(path)


def approvals_file():
    return config.board_file().with_name('approvals.jsonl')


def approve(tid):
    """Approve a waiting task once. Returns the task, or None if there is nothing to approve."""
    with _LOCK:
        board = load()
        for t in board.get('tasks', []):
            if t['id'] == tid and t.get('status') == 'waiting' and t.get('approve') and not t.get('approved'):
                stamp = datetime.now(timezone.utc).isoformat(timespec='seconds')
                t['approved'] = True
                t['approved_at'] = stamp
                save(board)
                rec = {'id': tid, 'title': t.get('title', ''), 'owner': t.get('owner', ''),
                       'approve': t.get('approve', ''), 'approved_at': stamp}
                with approvals_file().open('a', encoding='utf-8') as fh:
                    fh.write(json.dumps(rec, ensure_ascii=False) + '\n')
                return t
    return None


def set_task(title, status=None, owner=None, approve_msg=None, tid=None):
    with _LOCK:
        board = load()
        tasks = board.setdefault('tasks', [])
        t = next((x for x in tasks if x.get('title') == title or (tid and x.get('id') == tid)), None)
        if t is None:
            t = {'title': title, 'owner': '', 'status': 'next'}
            tasks.append(t)
        for key, val in (('status', status), ('owner', owner), ('approve', approve_msg), ('id', tid)):
            if val is not None:
                t[key] = val
        if approve_msg is not None or (status and status != 'waiting'):
            t.pop('approved', None)
            t.pop('approved_at', None)
        save(board)
        return t


def set_request(text):
    with _LOCK:
        board = load()
        board['request'] = text
        save(board)


def remove(title):
    with _LOCK:
        board = load()
        board['tasks'] = [x for x in board.get('tasks', []) if x.get('title') != title]
        save(board)


def approvals(pending=False):
    tasks = [x for x in load().get('tasks', []) if x.get('approve')]
    if pending:
        return [x for x in tasks if x.get('status') == 'waiting' and not x.get('approved')]
    return [x for x in tasks if x.get('approved')]
