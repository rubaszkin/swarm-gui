"""Live view of Claude Code sessions: tails ~/.claude/projects/*/*.jsonl and
summarizes each session — model, token usage, current task, last activity."""

import json
import re
import os
import time

CLAUDE_HOME = os.path.expanduser('~/.claude')
PROJECTS_DIR = os.path.join(CLAUDE_HOME, 'projects')
ACTIVE_WINDOW_S = 120  # session considered "active" if touched within this window


def decode_project(dirname):
    r"""Claude names a project folder after its path with every non-alphanumeric char as '-'
    ("C:\Programming\swarm-gui" -> "C--Programming-swarm-gui"), so '-' may be a separator, '-', '_' or '.'.
    Match the words against the real folders on disk; unknown parts fall back to separators.
    Only a fallback: parse_session_file() prefers the transcript's own cwd."""
    if not (len(dirname) > 2 and dirname[1] == '-'):
        return dirname
    path = dirname[0] + ':' + os.sep
    words = dirname[2:].lstrip('-').split('-')
    i = 0
    while i < len(words):
        try:
            names = {re.sub(r'[^A-Za-z0-9]', '-', n).lower(): n for n in os.listdir(path)}
        except OSError:
            names = {}
        for j in range(len(words), i, -1):  # longest match first: "swarm-gui" before "swarm"
            real = names.get('-'.join(words[i:j]).lower())
            if real or j - i == 1:
                path, i = os.path.join(path, real or words[i]), j
                break
    return path


def _text_of(content):
    if isinstance(content, str):
        return content
    parts = []
    for block in content or []:
        if isinstance(block, dict):
            if block.get('type') == 'text':
                parts.append(block.get('text', ''))
            elif block.get('type') == 'tool_use':
                parts.append(f"[tool: {block.get('name')}]")
    return ' '.join(parts)


def _sum_usage(total, usage):
    if not isinstance(usage, dict):
        return
    total['input'] += usage.get('input_tokens', 0) or 0
    total['output'] += usage.get('output_tokens', 0) or 0
    total['cache_read'] += usage.get('cache_read_input_tokens', 0) or 0
    total['cache_creation'] += usage.get('cache_creation_input_tokens', 0) or 0


def parse_session_file(path):
    """Parse one .jsonl session file into a summary dict."""
    summary = {
        'session': os.path.splitext(os.path.basename(path))[0],
        'project': decode_project(os.path.basename(os.path.dirname(path))),
        'model': None,
        'cwd': None,
        'usage': {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0},
        'task': None,          # first user prompt = what this session is working on
        'last_event': None,    # short description of the most recent activity
        'last_ts': None,
        'messages': 0,
        'mtime': 0,
    }
    try:
        summary['mtime'] = os.path.getmtime(path)
    except OSError:
        return summary
    try:
        with open(path, encoding='utf-8', errors='replace') as fh:
            for line in fh:
                line = line.strip()
                if not line.startswith('{'):
                    continue
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue  # partial last line while Claude is writing
                etype = ev.get('type')
                if ev.get('cwd') and not summary['cwd']:
                    summary['cwd'] = ev['cwd']
                ts = ev.get('timestamp')
                if ts:
                    summary['last_ts'] = ts
                if etype == 'user':
                    summary['messages'] += 1
                    if summary['task'] is None:
                        text = _text_of(ev.get('message', {}).get('content'))
                        if text.strip():
                            summary['task'] = text.strip()[:200]
                    summary['last_event'] = 'user: ' + _text_of(ev.get('message', {}).get('content'))[:120]
                elif etype == 'assistant':
                    summary['messages'] += 1
                    msg = ev.get('message', {})
                    if msg.get('model'):
                        summary['model'] = msg['model']
                    _sum_usage(summary['usage'], msg.get('usage'))
                    content = msg.get('content')
                    texts = [b.get('text', '') for b in (content or []) if isinstance(b, dict) and b.get('type') == 'text']
                    tools = [b.get('name') for b in (content or []) if isinstance(b, dict) and b.get('type') == 'tool_use']
                    snippet = (' '.join(t for t in texts if t))[:120] or (f"tools: {', '.join(tools)}" if tools else '')
                    summary['last_event'] = ('assistant: ' + snippet) if snippet else 'assistant'
    except OSError:
        pass
    if summary['cwd']:
        summary['project'] = summary['cwd']  # exact path, unlike the decoded folder name
    return summary


_file_cache = {}  # path -> (mtime, size, summary)


def scan_sessions():
    """Return (sessions, fingerprint). Sessions sorted by last activity desc.
    Parses only files whose mtime/size changed since the last scan."""
    sessions = []
    if os.path.isdir(PROJECTS_DIR):
        for proj in sorted(os.listdir(PROJECTS_DIR)):
            pdir = os.path.join(PROJECTS_DIR, proj)
            if not os.path.isdir(pdir):
                continue
            for f in sorted(os.listdir(pdir)):
                if not f.endswith('.jsonl'):
                    continue
                path = os.path.join(pdir, f)
                try:
                    st = os.stat(path)
                except OSError:
                    _file_cache.pop(path, None)
                    continue
                key = (st.st_mtime, st.st_size)
                cached = _file_cache.get(path)
                if cached and cached[0] == key:
                    sessions.append(cached[1])
                else:
                    summary = parse_session_file(path)
                    _file_cache[path] = (key, summary)
                    sessions.append(summary)
    now = time.time()
    for s in sessions:
        s['active'] = (now - s['mtime']) < ACTIVE_WINDOW_S
        s['idle_for_s'] = int(now - s['mtime'])
        s['total_tokens'] = s['usage']['input'] + s['usage']['output'] + s['usage']['cache_read'] + s['usage']['cache_creation']
    sessions.sort(key=lambda s: (s['last_ts'] or ''), reverse=True)
    fingerprint = hash(json.dumps([{k: s[k] for k in ('session', 'usage', 'messages', 'mtime', 'last_event', 'model')} for s in sessions], sort_keys=True))
    return sessions, fingerprint
