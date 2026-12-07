"""Other agent/model sources besides Claude Code transcripts:

- Antigravity CLI (agy) conversations: <AGY_HOME>/history.jsonl (prompts per conversation and workspace)
  + <AGY_HOME>/conversations/<id>.db (SQLite; its mtime says whether the conversation is live, the
  newest gen_metadata row names the model). The format is internal to agy and may change.
- Ollama: <OLLAMA_HOST>/api/ps (models loaded now) and /api/tags (installed).
- LLM proxy: any OpenAI-compatible base URL (SWARM_LLM_PROXY), /v1/models.

Network probes run in a background thread (status()) so /api/state never waits on them."""

import json
import os
import re
import sqlite3
import threading
import time
import urllib.request
from datetime import datetime, timezone

from . import config

ACTIVE_WINDOW_S = 120

# ---------------------------------------------------------------- agy
_model_cache = {}  # db path -> (mtime, model)
_MODEL_RE = re.compile(rb'((?:Gemini|Claude|GPT)[ -~]{1,40}?\((?:Low|Medium|High|XHigh|Thinking|Max)\))')


def _agy_model(db):
    try:
        mtime = os.path.getmtime(db)
    except OSError:
        return None
    hit = _model_cache.get(db)
    if hit and hit[0] == mtime:
        return hit[1]
    model = None
    try:
        con = sqlite3.connect(f'file:{db}?mode=ro', uri=True, timeout=0.5)
        try:
            for (data,) in con.execute('select data from gen_metadata order by idx desc limit 6'):
                m = _MODEL_RE.search(data or b'')
                if m:
                    model = m.group(1).decode('ascii', 'replace')
                    break
        finally:
            con.close()
    except sqlite3.Error:
        pass
    _model_cache[db] = (mtime, model)
    return model


_hist_cache = {}


def _parse_history(hist):
    try:
        st = hist.stat()
    except OSError:
        return {}
    key = (st.st_mtime, st.st_size)
    if _hist_cache.get('key') == key:
        return _hist_cache['convs']
    convs = {}
    try:
        with hist.open(encoding='utf-8', errors='replace') as fh:
            for line in fh:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                cid = ev.get('conversationId')
                if not cid or not re.fullmatch(r'[A-Za-z0-9-]{8,64}', cid):
                    continue
                c = convs.setdefault(cid, {'prompts': 0, 'task': None, 'last': None, 'ts': 0, 'ws': ev.get('workspace')})
                text = str(ev.get('display') or '').strip()
                c['ts'] = max(c['ts'], ev.get('timestamp') or 0)
                if ev.get('type') == 'slash_command' or not text:
                    continue
                c['prompts'] += 1
                if not text.startswith('/'):
                    c['task'] = c['task'] or text[:200]
                c['last'] = text[:120]
    except OSError:
        return {}
    _hist_cache.update(key=key, convs=convs)
    return convs


def agy_sessions():
    """Antigravity conversations in the same shape as sessions.parse_session_file()."""
    hist = config.AGY_HOME / 'history.jsonl'
    if not config.AGY or not hist.is_file():
        return []
    return _agy_rows(_parse_history(hist), time.time())


def _agy_rows(convs, now):
    out = []
    for cid, c in convs.items():
        db = config.AGY_HOME / 'conversations' / f'{cid}.db'
        try:
            mtime = db.stat().st_mtime
        except OSError:
            mtime = c['ts'] / 1000
        if now - mtime > config.HOURS * 3600 * 14:  # keep the list short: two weeks at the default 12 h
            continue
        tok = agy_tokens(cid)
        usage = {k: tok[k] for k in ('input', 'output', 'cache_read', 'cache_creation')} if tok else             {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0}
        out.append({
            'source': 'agy', 'session': cid, 'project': c['ws'] or '', 'cwd': c['ws'],
            'model': _agy_model(str(db)) if db.exists() else None,
            'usage': usage, 'task': c['task'], 'last_event': f"user: {c['last']}" if c['last'] else None,
            'last_ts': datetime.fromtimestamp(mtime, timezone.utc).isoformat().replace('+00:00', 'Z'),
            'messages': c['prompts'], 'mtime': mtime,
            'active': now - mtime < ACTIVE_WINDOW_S, 'idle_for_s': int(now - mtime),
            'total_tokens': sum(usage.values()), 'tokens_known': tok is not None,
        })
    return out


_tok_state = {}  # transcript path -> {'pos', 'size', 'usage'}


def agy_tokens(cid):
    """Token totals of one agy conversation, summed from the PLANNER_RESPONSE steps of
    brain/<cid>/.system_generated/logs/transcript.jsonl (read incrementally). agy has no cache-write count."""
    if not re.fullmatch(r'[A-Za-z0-9-]{8,64}', str(cid or '')):
        return None
    path = config.AGY_HOME / 'brain' / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
    try:
        size = path.stat().st_size
    except OSError:
        return None
    st = _tok_state.get(cid)
    if not st or size < st['size']:  # new or rewritten: start over
        st = {'pos': 0, 'size': 0, 'usage': {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0, 'calls': 0}}
    if size > st['pos']:
        try:
            with open(path, 'rb') as fh:
                fh.seek(st['pos'])
                chunk = fh.read(size - st['pos'])
        except OSError:
            return st['usage'] if st['pos'] else None
        end = chunk.rfind(10) + 1  # 10 = newline byte; only whole lines; the rest is read next time
        u = st['usage']
        for line in chunk[:end].splitlines():
            if b'PLANNER_RESPONSE' not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get('type') != 'PLANNER_RESPONSE':
                continue
            u['input'] += int(d.get('input_tokens') or 0)
            u['output'] += int(d.get('output_tokens') or 0)
            u['cache_read'] += int(d.get('cache_read_tokens') or 0)
            u['calls'] += 1
        st['pos'] += end
    st['size'] = size
    _tok_state[cid] = st
    return st['usage']


# ---------------------------------------------------------------- vibe
_vibe_cache = {}  # session id -> (fingerprint, row)
_VIBE_TEXT_RE = re.compile(chr(34) + "text" + chr(34) + r"\s*:\s*" + chr(34) + "([^" + chr(34) + "]{4,400})" + chr(34))


def _vibe_last_text(journal_dir, nbytes=65536):
    """Newest journal file's last text chunk, as the session's last_event."""
    try:
        files = sorted(journal_dir.glob('*.jsonl'), key=lambda p: p.stat().st_mtime)
    except OSError:
        return None
    if not files:
        return None
    try:
        with open(files[-1], 'rb') as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - nbytes))
            chunk = fh.read().decode('utf-8', 'replace')
    except OSError:
        return None
    matches = _VIBE_TEXT_RE.findall(chunk)
    for m in reversed(matches):
        t = m.encode().decode('unicode_escape', 'replace').strip()
        if len(t) > 20 and not t.startswith('{'):
            return t[:120]
    return None


def _vibe_unified_row(sdir):
    """One unified-store session: <VIBE_HOME>/logs/session/unified/<id>/."""
    sid = sdir.name
    ls_path = sdir / 'listing-summary.json'
    meta_path = sdir / 'meta.json'
    try:
        ls_st = ls_path.stat()
        meta_st = meta_path.stat()
        j_mtime = max((p.stat().st_mtime for p in (sdir / 'journal').glob('*.jsonl')), default=0)
    except OSError:
        return None
    mtime = max(ls_st.st_mtime, meta_st.st_mtime, j_mtime)
    fp = (ls_st.st_mtime, ls_st.st_size, meta_st.st_mtime, meta_st.st_size, j_mtime)
    hit = _vibe_cache.get(sid)
    if hit and hit[0] == fp:
        return hit[1]
    cwd = model = title = preview = status = None
    last_ts = None
    usage = {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0}
    tokens_known = False
    try:
        with open(ls_path, encoding='utf-8', errors='replace') as fh:
            ls = json.load(fh)
        entry = (ls.get('entry') or {})
        sess = entry.get('session') or {}
        meta = entry.get('metadata') or {}
        cwd = meta.get('cwd') or ''
        model = meta.get('active_model')
        title = sess.get('title')
        preview = sess.get('preview')
        status = (sess.get('status') or {}).get('type')
        stamp_ms = sess.get('updatedAt') or sess.get('createdAt')
        if stamp_ms:
            last_ts = datetime.fromtimestamp(stamp_ms / 1000, timezone.utc).isoformat().replace('+00:00', 'Z')
        tu = sess.get('tokenUsage') or {}
        usage['input'] = int(tu.get('inputTokens') or 0)
        usage['output'] = int(tu.get('outputTokens') or 0)
        usage['cache_read'] = int(tu.get('cachedInputTokens') or 0)
        tokens_known = bool(tu)
    except (OSError, ValueError):
        pass
    if not cwd or not model or not last_ts:
        try:
            with open(meta_path, encoding='utf-8', errors='replace') as fh:
                m = json.load(fh)
            cwd = cwd or (m.get('environment') or {}).get('working_directory') or ''
            model = model or (m.get('config') or {}).get('active_model')
            title = title or m.get('title')
            last_ts = last_ts or m.get('end_time') or m.get('start_time')
        except (OSError, ValueError):
            pass
    last_event = _vibe_last_text(sdir / 'journal')
    row = {
        'source': 'vibe', 'session': sid, 'project': cwd, 'cwd': cwd or None,
        'model': model, 'usage': usage, 'task': preview or title,
        'last_event': last_event or (f'vibe ({status})' if status else None),
        'last_ts': last_ts, 'messages': 0, 'mtime': mtime,
        'total_tokens': sum(usage.values()), 'tokens_known': tokens_known,
    }
    _vibe_cache[sid] = (fp, row)
    return row


def _vibe_legacy_row(d):
    """Old format: <VIBE_HOME>/logs/session/session_*/messages.jsonl + meta.json."""
    msg = d / 'messages.jsonl'
    meta = d / 'meta.json'
    try:
        m_st = meta.stat()
        g_st = msg.stat()
    except OSError:
        return None
    sid = d.name[len('session_'):]
    fp = (m_st.st_mtime, m_st.st_size, g_st.st_mtime, g_st.st_size)
    hit = _vibe_cache.get(sid)
    if hit and hit[0] == fp:
        return hit[1]
    model = cwd = title = last_ts = None
    usage = {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0}
    tokens_known = False
    try:
        with open(meta, encoding='utf-8', errors='replace') as fh:
            m = json.load(fh)
        model = (m.get('config') or {}).get('active_model')
        cwd = (m.get('environment') or {}).get('working_directory') or ''
        title = m.get('title')
        last_ts = m.get('end_time') or m.get('start_time')
        stats = m.get('stats') or {}
        usage['input'] = int(stats.get('session_prompt_tokens') or 0)
        usage['output'] = int(stats.get('session_completion_tokens') or 0)
        usage['cache_read'] = int(stats.get('session_cached_tokens') or 0)
        tokens_known = bool(stats)
    except (OSError, ValueError):
        pass
    task = last_event = None
    messages = 0
    try:
        with open(msg, encoding='utf-8', errors='replace') as fh:
            for line in fh:
                line = line.strip()
                if not line.startswith('{'):
                    continue
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                role = ev.get('role')
                if role == 'user':
                    messages += 1
                    text = ev.get('content')
                    text = text if isinstance(text, str) else ''
                    if task is None and text.strip():
                        task = text.strip()[:200]
                    last_event = 'user: ' + text[:120]
                elif role == 'assistant':
                    messages += 1
                    tools = [c.get('function', {}).get('name', '?') for c in (ev.get('tool_calls') or [])]
                    reasoning = (ev.get('reasoning_content') or '')[:120]
                    last_event = 'assistant: ' + (reasoning or (f"tools: {', '.join(tools)}" if tools else 'ok'))
                elif role == 'tool':
                    messages += 1
                    last_event = 'tool: ' + str(ev.get('name') or '')[:120]
    except OSError:
        pass
    row = {
        'source': 'vibe', 'session': sid, 'project': cwd, 'cwd': cwd or None,
        'model': model, 'usage': usage, 'task': task or title, 'last_event': last_event,
        'last_ts': last_ts, 'messages': messages, 'mtime': g_st.st_mtime,
        'total_tokens': sum(usage.values()), 'tokens_known': tokens_known,
    }
    _vibe_cache[sid] = (fp, row)
    return row


def vibe_sessions():
    """Mistral Vibe sessions (unified store + legacy session_* dirs), shaped like the other sources."""

    if not config.VIBE:
        return []
    base = config.VIBE_HOME / 'logs' / 'session'
    now = time.time()
    out = []
    try:
        unified = base / 'unified'
        if unified.is_dir():
            for d in unified.iterdir():
                if not d.is_dir() or d.name.startswith('.'):
                    continue
                row = _vibe_unified_row(d)
                if row and now - row['mtime'] <= config.HOURS * 3600 * 14:
                    row['active'] = now - row['mtime'] < ACTIVE_WINDOW_S
                    row['idle_for_s'] = int(now - row['mtime'])
                    out.append(row)
        for d in base.iterdir():
            if not (d.is_dir() and d.name.startswith('session_')):
                continue
            row = _vibe_legacy_row(d)
            if row and now - row['mtime'] <= config.HOURS * 3600 * 14:
                row['active'] = now - row['mtime'] < ACTIVE_WINDOW_S
                row['idle_for_s'] = int(now - row['mtime'])
                out.append(row)
    except OSError:
        return []
    return out


# ---------------------------------------------------------------- HTTP probes
def _get_json(url, key=None, timeout=2.0):
    req = urllib.request.Request(url, headers={'Accept': 'application/json'})
    if key:
        req.add_header('Authorization', f'Bearer {key}')
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - URLs come from local config only
        return json.loads(r.read(2_000_000).decode('utf-8', 'replace'))


def ollama_probe():
    base = config.OLLAMA_URL
    out = {'url': base, 'up': False, 'loaded': [], 'models': []}
    try:
        tags = _get_json(base + '/api/tags')
        out['models'] = sorted(m.get('name') for m in tags.get('models') or [] if m.get('name'))
        out['up'] = True
        ps = _get_json(base + '/api/ps')
        out['loaded'] = [{'name': m.get('name'), 'vram': m.get('size_vram') or 0, 'until': m.get('expires_at')}
                         for m in ps.get('models') or []]
    except Exception as e:  # noqa: BLE001 - down or unreachable is a normal state
        out['error'] = type(e).__name__
    return out


def proxy_base():
    """OpenAI-compatible base with /v1, or '' when no proxy is configured."""
    url = config.LLM_PROXY.rstrip('/')
    if not url:
        return ''
    return url if url.endswith('/v1') else url + '/v1'


def proxy_probe():
    base = proxy_base()
    out = {'url': config.LLM_PROXY, 'configured': bool(base), 'up': False, 'models': []}
    if not base:
        return out
    try:
        data = _get_json(base + '/models', key=os.environ.get('SWARM_LLM_PROXY_KEY'))
        out['models'] = sorted(m.get('id') for m in data.get('data') or [] if m.get('id'))
        out['up'] = True
    except Exception as e:  # noqa: BLE001
        out['error'] = type(e).__name__
    return out


_status = {'ollama': {'url': config.OLLAMA_URL, 'up': False, 'loaded': [], 'models': []},
           'proxy': {'url': config.LLM_PROXY, 'configured': bool(config.LLM_PROXY), 'up': False, 'models': []}}
_started = False


def _probe_once():
    _status['ollama'] = ollama_probe()
    _status['proxy'] = proxy_probe()


def start_prober(interval=10):
    global _started
    if _started:
        return
    _started = True

    def loop():
        while True:
            try:
                _probe_once()
            except Exception:  # noqa: BLE001
                pass
            time.sleep(interval)
    threading.Thread(target=loop, daemon=True).start()


def status():
    return dict(_status)


# ---------------------------------------------------------------- agy native swarm board
# One dir per swarm under the coordinator's conversation (see agy's builtin swarm_board sidecar README):
#   <AGY_HOME>/brain/<coordinatorConv>/.system_generated/swarm/{board.jsonl, members.json, plan.json}
#   <AGY_HOME>/brain/<memberConv>/.system_generated/logs/transcript.jsonl  (member's steps -> working/waiting)
_MENTION_RE = re.compile(r'(?<![A-Za-z0-9_])@([A-Za-z0-9_][A-Za-z0-9_-]*)')
_EFFORTS = {'low': 'Low', 'medium': 'Medium', 'high': 'High', 'xhigh': 'XHigh', 'max': 'Max', 'thinking': 'Thinking'}
POSTS_SHOWN = 100
_file_cache = {}  # (kind, path) -> ((mtime, size), value)


def _cached(kind, path, loader):
    try:
        st = os.stat(path)
    except OSError:
        return None
    key = (st.st_mtime, st.st_size)
    hit = _file_cache.get((kind, path))
    if hit and hit[0] == key:
        return hit[1]
    try:
        val = loader(path)
    except (OSError, ValueError):
        val = None
    _file_cache[(kind, path)] = (key, val)
    return val


def agy_model_name(mid):
    """gemini-4-neon-high -> 'Gemini 4 Neon (High)' (the name agy's own UI shows)."""
    if not mid:
        return ''
    parts = str(mid).split('-')
    effort = _EFFORTS.get(parts[-1].lower()) if len(parts) > 1 else None
    if effort:
        parts = parts[:-1]
    name = ' '.join(p if p[:1].isdigit() else p.capitalize() for p in parts)
    return f'{name} ({effort})' if effort else name


def _board_time_iso(t):
    """Board times are 'YYYY-MM-DD HH:MM:SS' in local time."""
    try:
        return datetime.strptime(str(t), '%Y-%m-%d %H:%M:%S').astimezone().isoformat()
    except ValueError:
        return None


def _load_board(path):
    posts = []
    with open(path, encoding='utf-8', errors='replace') as fh:
        for line in fh:
            try:
                p = json.loads(line)
            except ValueError:
                continue
            text = str(p.get('text') or '')
            posts.append({'seq': p.get('seq'), 'agent': p.get('agent') or '?', 'at': _board_time_iso(p.get('time')),
                          'text': text[:4000], 'mentions': sorted({m.lower() for m in _MENTION_RE.findall(text)})})
    return posts


def _load_json(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)


def _load_transcript_tail(path, nbytes=32768):
    """Newest steps of a member's transcript: is its run parked (waiting) and what is it doing."""
    with open(path, 'rb') as fh:
        fh.seek(0, os.SEEK_END)
        size = fh.tell()
        fh.seek(max(0, size - nbytes))
        lines = fh.read().decode('utf-8', 'replace').splitlines()[1 if size > nbytes else 0:]
    steps = []
    for line in lines:
        try:
            steps.append(json.loads(line))
        except ValueError:
            continue
    if not steps:
        return None
    last = steps[-1]
    content = str(last.get('content') or '')
    idle = ('Waiting for a message' in content
            or (last.get('type') == 'PLANNER_RESPONSE' and not last.get('tool_calls') and last.get('status') == 'DONE'))
    activity = ''
    for s in reversed(steps):
        if s.get('type') == 'PLANNER_RESPONSE' and s.get('tool_calls'):
            activity = ', '.join(c.get('name', '?') for c in s['tool_calls'][:3])
            break
    return {'idle': idle, 'activity': activity, 'steps': last.get('step_index'),
            'failed': last.get('type') == 'ERROR_MESSAGE' or last.get('status') == 'ERROR'}


def _same_path(a, b):
    try:
        return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))
    except (OSError, ValueError, TypeError):
        return False


def agy_swarm():
    """The agy native swarm for the monitored project (else the newest one), shaped for the UI, or None."""
    if not config.AGY:
        return None
    brain = config.AGY_HOME / 'brain'
    try:
        dirs = [d / '.system_generated' / 'swarm' for d in brain.iterdir() if d.is_dir()]
    except OSError:
        return None
    convs = _parse_history(config.AGY_HOME / 'history.jsonl')
    cands = []
    for sd in dirs:
        members = sd / 'members.json'
        if not members.is_file():
            continue
        board = sd / 'board.jsonl'
        mtime = max(members.stat().st_mtime, board.stat().st_mtime if board.is_file() else 0)
        ws = (convs.get(sd.parent.parent.name) or {}).get('ws') or ''
        cands.append((_same_path(ws, config.PROJECT) if ws else False, mtime, sd, ws))
    if config.PROJECT:  # a folder is selected: only its own swarm, never an unrelated one
        cands = [c for c in cands if c[0]]
    if not cands:
        return None
    _, mtime, sd, ws = max(cands, key=lambda c: (c[0], c[1]))
    now = time.time()
    if now - mtime > config.HOURS * 3600 * 14:
        return None
    roster = _cached('json', str(sd / 'members.json'), _load_json) or {}
    plan = _cached('json', str(sd / 'plan.json'), _load_json) or {}
    posts = _cached('board', str(sd / 'board.jsonl'), _load_board) or []
    head = max((p['seq'] or 0 for p in posts), default=0)
    last_post = {}
    for p in posts:
        last_post[p['agent']] = p['at']
    members = []
    for name, m in sorted((roster.get('members') or {}).items()):
        if not isinstance(m, dict):
            continue
        cid = str(m.get('conversation_id') or '')
        tr = None
        if re.fullmatch(r'[A-Za-z0-9-]{8,64}', cid):
            tpath = brain / cid / '.system_generated' / 'logs' / 'transcript.jsonl'
            tr = _cached('tail', str(tpath), _load_transcript_tail)
            try:
                t_mtime = tpath.stat().st_mtime
            except OSError:
                t_mtime = None
        else:
            t_mtime = None
        if m.get('killed'):
            status = 'killed'
        elif tr is not None:
            status = 'waiting' if tr['idle'] else 'working'
        else:
            status = 'waiting' if m.get('wake_mode') in ('mentions', 'anything') else 'working'
        model = m.get('applied_model') or m.get('model') or ''
        members.append({
            'name': name, 'role': m.get('role') or 'worker', 'conversation_id': cid, 'model': model,
            'model_name': agy_model_name(model), 'status': status, 'wake_mode': m.get('wake_mode'),
            'unread': max(0, head - int(m.get('last_read_seq') or 0)), 'last_post': last_post.get(name),
            'activity': (tr or {}).get('activity') if status == 'working' else '',
            'failed': bool((tr or {}).get('failed')), 'steps': (tr or {}).get('steps'),
            'active_at': datetime.fromtimestamp(t_mtime, timezone.utc).isoformat() if t_mtime else None,
            'task': (plan.get('tasks') or {}).get(name) if isinstance(plan.get('tasks'), dict) else None,
            'usage': agy_tokens(cid),
        })
    coord = next((m['name'] for m in members if m['role'] == 'coordinator'), None)
    done = bool(posts and coord and posts[-1]['agent'] == coord and posts[-1]['text'].lstrip().lower().startswith('[done]'))
    return {
        'id': sd.parent.parent.name, 'dir': str(sd), 'project': ws, 'title': roster.get('title') or '',
        'head': head, 'posts_total': len(posts), 'posts': posts[-POSTS_SHOWN:], 'members': members,
        'plan': plan if isinstance(plan, dict) else {}, 'done': done, 'mtime': mtime,
    }
