#!/usr/bin/env python3
"""Swarm Monitor — Python web GUI showing how swarm agents work together:
live Claude/agy/Vibe sessions (model, tokens, current task), the role roster,
the task board with approvals, and a task dispatch queue.

Usage:
  python swarm_monitor.py [--host 127.0.0.1] [--port 8377] [--project DIR] [options]
  python swarm_monitor.py board show|request|set|remove|approvals [--pending] [options]

Env (same names work in Docker): SWARM_PROJECT, SWARM_DATA, CLAUDE_PROJECTS, SWARM_SLUG,
SWARM_AGENTS, SWARM_DISPATCH, SWARM_HOURS, SWARM_TITLE, AGY_HOME, SWARM_AGY, VIBE_HOME, SWARM_VIBE.
"""

import argparse
import json
import os
import sys


def _set_env(args):
    """Flags become env vars before swarmmon.config is imported (it reads env at import time)."""
    m = {
        '--project': ('SWARM_PROJECT', args.project),
        '--data': ('SWARM_DATA', args.data),
        '--claude-projects': ('CLAUDE_PROJECTS', args.claude_projects),
        '--project-slug': ('SWARM_SLUG', args.project_slug),
        '--title': ('SWARM_TITLE', args.title),
        '--hours': ('SWARM_HOURS', str(args.hours) if args.hours is not None else None),
        '--agy-home': ('AGY_HOME', args.agy_home),
        '--vibe-home': ('VIBE_HOME', args.vibe_home),
    }
    for _flag, (key, val) in m.items():
        if val:
            os.environ[key] = val
    if args.no_agents:
        os.environ['SWARM_AGENTS'] = '0'
    if args.no_dispatch:
        os.environ['SWARM_DISPATCH'] = '0'
    if args.no_agy:
        os.environ['SWARM_AGY'] = '0'
    if args.no_vibe:
        os.environ['SWARM_VIBE'] = '0'


def _board_cmd(args):
    from swarmmon import board
    if args.board_cmd == 'show' or args.board_cmd is None:
        print(json.dumps(board.load(), ensure_ascii=False, indent=1))
    elif args.board_cmd == 'request':
        board.set_request(args.text or '')
        print('request set:', board.load().get('request', ''))
    elif args.board_cmd == 'set':
        t = board.set_task(args.title, status=args.status, owner=args.owner,
                           approve_msg=args.approve, tid=args.id)
        print(json.dumps(t, ensure_ascii=False))
    elif args.board_cmd == 'remove':
        board.remove(args.title)
        print('removed:', args.title)
    elif args.board_cmd == 'approvals':
        rows = board.approvals(pending=args.pending)
        for r in rows:
            print(json.dumps(r, ensure_ascii=False))
        if not rows:
            print('(none)' if not args.pending else '(no pending approvals)')
    return 0


def main():
    ap = argparse.ArgumentParser(prog='swarm_monitor', description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--host', default='127.0.0.1', help='bind address (default 127.0.0.1)')
    ap.add_argument('--port', type=int, default=8377, help='port (default 8377)')
    ap.add_argument('--project', help='project repo to watch/dispatch in (SWARM_PROJECT)')
    ap.add_argument('--data', help='runtime data dir for board/tasks (SWARM_DATA)')
    ap.add_argument('--claude-projects', help='Claude Code transcripts dir (CLAUDE_PROJECTS)')
    ap.add_argument('--project-slug', help='Claude project folder slug (SWARM_SLUG)')
    ap.add_argument('--no-agents', action='store_true', help='hide subagent cards (SWARM_AGENTS=0)')
    ap.add_argument('--no-dispatch', action='store_true', help='disable dispatching from the page (SWARM_DISPATCH=0)')
    ap.add_argument('--no-agy', action='store_true', help='hide Antigravity sessions (SWARM_AGY=0)')
    ap.add_argument('--agy-home', help='Antigravity data dir (AGY_HOME)')
    ap.add_argument('--no-vibe', action='store_true', help='hide Vibe sessions (SWARM_VIBE=0)')
    ap.add_argument('--vibe-home', help='Vibe home dir (VIBE_HOME)')
    ap.add_argument('--title', help='page title (SWARM_TITLE)')
    ap.add_argument('--hours', type=int, help='show subagents/sessions active within N hours (SWARM_HOURS, default 12)')
    sub = ap.add_subparsers(dest='board_cmd')
    b = sub.add_parser('board', help='edit the task board without starting the server')
    bsub = b.add_subparsers(dest='board_cmd2')
    bsub.add_parser('show', help='print board.json')
    br = bsub.add_parser('request', help='set the board request text')
    br.add_argument('text', nargs='?', default='')
    bs = bsub.add_parser('set', help='add/update a board task')
    bs.add_argument('title')
    bs.add_argument('--status', choices=['running', 'next', 'waiting', 'done'])
    bs.add_argument('--owner')
    bs.add_argument('--approve', help='approval message; waiting task gets an approve button')
    bs.add_argument('--id')
    bsub.add_parser('remove', help='remove a task by title').add_argument('title')
    ba = bsub.add_parser('approvals', help='list approvals')
    ba.add_argument('--pending', action='store_true', help='only waiting, not yet approved')
    args = ap.parse_args()

    if args.board_cmd == 'board':
        args.board_cmd = getattr(args, 'board_cmd2', None) or 'show'
        if args.board_cmd == 'request':
            args.text = getattr(args, 'text', '')
        if args.board_cmd == 'set':
            for k in ('title', 'status', 'owner', 'approve', 'id'):
                setattr(args, k, getattr(args, k, None))
        if args.board_cmd == 'remove':
            pass  # title already on args
        if args.board_cmd == 'approvals':
            args.pending = getattr(args, 'pending', False)
        _set_env(args)
        return _board_cmd(args)

    _set_env(args)
    from swarmmon.server import serve
    serve(args.port, args.host)
    return 0


if __name__ == '__main__':
    sys.exit(main())
