#!/usr/bin/env python3
"""Swarm Monitor — Python web GUI showing how swarm agents work together:
live Claude sessions (model, tokens, current task), the role roster, and a
task board (queued / running / done with per-task token usage).

Usage:  python swarm_monitor.py [--port 8377]
Env:    SWARM_PROJECT  working directory for dispatched tasks
"""

import argparse

from swarmmon.server import serve

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8377)
    args = ap.parse_args()
    serve(args.port)
