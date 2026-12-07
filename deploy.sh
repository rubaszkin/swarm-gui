#!/usr/bin/env bash
# Deploy swarm-monitor as a Docker container.
#   ./deploy.sh                 build and start on this machine (needs docker compose)
#   ./deploy.sh <ssh-host> [dir] copy to <ssh-host>:<dir> (default /opt/swarm-monitor) and start there
# Keeps an existing .env and data/ on the target. Ends with a health check.
set -euo pipefail
cd "$(dirname "$0")"
FILES="Dockerfile docker-compose.yml .env.example swarm_monitor.py swarmmon web board.example.json README.md"
HOST="${1:-}"; DIR="${2:-/opt/swarm-monitor}"

remote_steps='set -e
cd "$DIR"
[ -f .env ] || cp .env.example .env
envget() { v=$(grep -E "^$1=" .env | tail -1 | cut -d= -f2-); echo "${v:-$2}"; }
SWARM_DATA=$(envget SWARM_DATA ./data); SWARM_PORT=$(envget SWARM_PORT 8377); SWARM_BIND=$(envget SWARM_BIND 127.0.0.1)
mkdir -p "${SWARM_DATA:-./data}" ./empty-repo ./empty-claude ./empty-agy ./empty-vibe
$SUDO chown 1000:1000 "${SWARM_DATA:-./data}" 2>/dev/null || true
$SUDO docker compose up -d --build
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${SWARM_PORT:-8377}/api/health" >/dev/null 2>&1; then
    echo "swarm-monitor is up on ${SWARM_BIND:-127.0.0.1}:${SWARM_PORT:-8377}"; $SUDO docker compose ps; exit 0; fi
  sleep 1
done
echo "health check failed" >&2; $SUDO docker compose logs --tail 30; exit 1'

if [ -z "$HOST" ]; then
  echo "$remote_steps" | DIR="$PWD" SUDO="" bash -s
else
  tar czf - $FILES | ssh "$HOST" "sudo mkdir -p '$DIR' && sudo chown \$(id -u):\$(id -g) '$DIR' && tar xzf - -C '$DIR'"
  echo "$remote_steps" | ssh "$HOST" "DIR='$DIR' SUDO=sudo bash -s"
fi
