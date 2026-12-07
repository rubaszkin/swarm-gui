# swarm-monitor: standalone dashboard container (Python stdlib only)
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1000 --create-home swarm \
    && mkdir -p /data /repo /claude /agy /vibe && chown swarm:swarm /data
WORKDIR /app
COPY swarm_monitor.py swarmmon/ web/ board.example.json ./
USER swarm
# settings come from env (compose/.env), not CLI flags: avoids shell quoting in CMD
ENV PYTHONIOENCODING=utf-8 PYTHONDONTWRITEBYTECODE=1 \
    SWARM_TITLE="" SWARM_SLUG="" SWARM_HOURS=12 SWARM_AGENTS=1 SWARM_DISPATCH=0 \
    SWARM_PROJECT=/repo SWARM_DATA=/data CLAUDE_PROJECTS=/claude AGY_HOME=/agy VIBE_HOME=/vibe
EXPOSE 8377
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8377/api/health',timeout=4)"
# board.json and approvals.jsonl live in /data; /repo (git status) and the transcript
# homes (/claude, /agy, /vibe) are read-only mounts. Dispatch is off via SWARM_DISPATCH=0.
CMD ["sh", "-c", "[ -f /data/board.json ] || cp board.example.json /data/board.json; exec python swarm_monitor.py --host 0.0.0.0 --port 8377 --no-dispatch"]
