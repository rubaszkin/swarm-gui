"""Claude Code subagent cards: what each subagent of the newest project session is doing now.

Reads <CLAUDE_PROJECTS>/<project-slug>/<session>/subagents/agent-*.jsonl (+ .meta.json).
The transcript format is internal to Claude Code and may change between versions."""

import json
import re
import time
from datetime import datetime, timezone

from . import config


def _ts(value):
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00'))
    except Exception:
        return None


def describe(tool):
    name = tool.get('name') or '?'
    inp = tool.get('input') or {}
    detail = (inp.get('description') or inp.get('file_path') or inp.get('pattern')
              or inp.get('url') or inp.get('query') or inp.get('prompt') or '')
    cmd = inp.get('command')
    if cmd:
        lines = [ln.strip() for ln in str(cmd).splitlines()
                 if ln.strip() and not ln.strip().startswith(('cd ', '#', 'import ', 'from '))]
        if lines:
            detail = (f'{detail} · ' if detail else '') + '$ ' + lines[0]
        urls = list(dict.fromkeys(re.findall(r"https?://[^\s'\"<>)]+", str(cmd))))
        if urls:
            detail += ' → ' + ', '.join(u[:90] for u in urls[:3])
    return name, str(detail)[:200]


def subagents_dir():
    """Newest session folder of the project that has subagents (re-checked on every call)."""
    if not config.AGENTS or not config.PROJECT:
        return None
    root = config.CLAUDE_PROJECTS / config.project_slug()
    try:
        candidates = [d for d in root.glob('*/subagents') if d.is_dir()]
        if not candidates:
            return None
        return max(candidates, key=lambda d: max((f.stat().st_mtime for f in d.iterdir()), default=0))
    except OSError:
        return None


def _parse(meta_path, now):
    log = meta_path.with_name(meta_path.name.replace('.meta.json', '.jsonl'))
    if not log.exists() or time.time() - log.stat().st_mtime > config.HOURS * 3600:
        return None
    meta = json.loads(meta_path.read_text(encoding='utf-8'))
    first = last = phase_since = None
    tools, last_tool, finished, recent = 0, ('', ''), False, []
    note, result, phase = '', '', 'starting'
    for line in log.read_text(encoding='utf-8', errors='replace').splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        t = _ts(d.get('timestamp') or '')
        if t:
            first = first or t
            last = t
        content = (d.get('message') or {}).get('content') or []
        if d.get('type') == 'user' and isinstance(content, list):
            for c in content:
                if isinstance(c, dict) and c.get('type') == 'tool_result':
                    body = c.get('content')
                    if isinstance(body, list):
                        body = ' '.join(x.get('text', '') for x in body if isinstance(x, dict))
                    result = ' '.join(str(body or '').split())[:220]
                    phase, phase_since = 'thinking', t
        if d.get('type') != 'assistant' or not isinstance(content, list):
            continue
        for c in content:
            if isinstance(c, dict) and c.get('type') == 'text' and c.get('text', '').strip():
                note = ' '.join(c['text'].split())[:260]
        uses = [c for c in content if isinstance(c, dict) and c.get('type') == 'tool_use']
        if uses:
            phase, phase_since = 'running tool', t
        for u in uses:
            tools += 1
            last_tool = describe(u)
            recent.append({'at': t.isoformat() if t else None, 'tool': last_tool[0], 'detail': last_tool[1]})
        finished = not uses and (d.get('message') or {}).get('stop_reason') == 'end_turn'
    idle = (now - last).total_seconds() if last else 1e9
    if finished or last_tool[0] == 'SubagentHandback':
        status = 'done'
    elif idle > 600:
        status = 'stalled?'
    else:
        status = 'running'
    return {
        'desc': meta.get('description', ''), 'type': meta.get('agentType', ''),
        'model': meta.get('pickedEffortModel') or meta.get('model', ''),
        'status': status, 'tools': tools, 'tool': last_tool[0], 'detail': last_tool[1],
        'start': first.isoformat() if first else None, 'idle_s': int(min(idle, 1e9)),
        'elapsed_s': int((last - first).total_seconds()) if first and last else 0,
        'recent': recent[-6:][::-1], 'note': note, 'result': result, 'phase': phase,
        'phase_s': int((now - phase_since).total_seconds()) if phase_since else 0,
    }


def rows():
    sub = subagents_dir()
    if not sub:
        return {'session': None, 'agents': []}
    now = datetime.now(timezone.utc)
    out = []
    for meta_path in sub.glob('agent-*.meta.json'):
        try:
            r = _parse(meta_path, now)
        except (OSError, ValueError):
            r = None
        if r:
            out.append(r)
    out.sort(key=lambda r: (r['status'] != 'running', -(_ts(r['start'] or '') or now).timestamp()))
    return {'session': sub.parent.name, 'agents': out}
