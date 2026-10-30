#!/usr/bin/env bash
# Stop the isolated sandbox stack (task T0.2).
#
# `compose down` removes the containers and the network but KEEPS every piece of state:
# infra/sandbox/data (hub DB + transmission config) and the bind-mounted
# /mnt/hdd_storage/anime-tracker-sandbox/{downloads,animes}. Deliberately no `-v`,
# no `--volumes`, no `rm -rf`: resetting is a separate, explicit step (docs/runbook.md).
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
SANDBOX_DIR="$REPO_ROOT/infra/sandbox"
COMPOSE_FILE="$SANDBOX_DIR/docker-compose.yml"
ENV_FILE="$SANDBOX_DIR/.env"

log() { printf '[sandbox-down] %s\n' "$*"; }

[ -f "$COMPOSE_FILE" ] || { printf '[sandbox-down] ERROR: missing %s\n' "$COMPOSE_FILE" >&2; exit 1; }

COMPOSE=(docker compose -f "$COMPOSE_FILE")
# The env file is optional here: without it compose falls back to the defaults baked
# into docker-compose.yml, and `down` works the same.
[ -f "$ENV_FILE" ] && COMPOSE+=(--env-file "$ENV_FILE")

log "docker compose down (state preserved)"
"${COMPOSE[@]}" down --remove-orphans

log "containers:"
docker ps -a --filter "label=com.docker.compose.project=anime-sandbox" --format '  {{.Names}}\t{{.Status}}' || true
log "kept: $SANDBOX_DIR/data and /mnt/hdd_storage/anime-tracker-sandbox"
