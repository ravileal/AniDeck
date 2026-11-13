#!/usr/bin/env bash
# Boot the isolated sandbox stack (task T0.2).
#
# Idempotent: safe to run any number of times. Creates infra/sandbox/.env from
# .env.example on first run, seeds the host data directories and the transmission
# settings file, brings the stack up with compose, then waits for the hub /health.
# No sudo, nothing is installed on the host.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
SANDBOX_DIR="$REPO_ROOT/infra/sandbox"
COMPOSE_FILE="$SANDBOX_DIR/docker-compose.yml"
ENV_FILE="$SANDBOX_DIR/.env"
ENV_EXAMPLE="$SANDBOX_DIR/.env.example"
COMPOSE=(docker compose -f "$COMPOSE_FILE")

log() { printf '[sandbox-up] %s\n' "$*"; }
die() { printf '[sandbox-up] ERROR: %s\n' "$*" >&2; exit 1; }

[ -f "$COMPOSE_FILE" ] || die "missing $COMPOSE_FILE"

# --- .env -------------------------------------------------------------------------
if [ ! -f "$ENV_FILE" ]; then
	cp "$ENV_EXAMPLE" "$ENV_FILE"
	log "created $ENV_FILE from .env.example"
fi
COMPOSE+=(--env-file "$ENV_FILE")

# Read one key from .env without sourcing it (the file is config, not a script).
env_get() {
	local key="$1" fallback="$2" value
	value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
	printf '%s' "${value:-$fallback}"
}

HUB_PORT=$(env_get HUB_PORT 8495)
HUB_BIND=$(env_get HUB_BIND 127.0.0.1)
# --- commands directory of the executor --------------------------------------------
# The executor image carries no script: the hub mounts this HOST directory read-only at
# /scripts, so plugging a new command is writing a file. Order: shell env > .env > the
# media-stack checkout (where the commands live in git).
MEDIA_STACK_DIR="${MEDIA_STACK_DIR:-$HOME/projects/media-stack}"
HUB_SCRIPTS_DIR="${HUB_SCRIPTS_DIR:-$(env_get HUB_SCRIPTS_DIR "$MEDIA_STACK_DIR/executor/scripts")}"
export HUB_SCRIPTS_DIR HUB_EXECUTOR_SCRIPTS="$HUB_SCRIPTS_DIR"
[ -d "$HUB_SCRIPTS_DIR" ] ||
	die "executor commands dir '$HUB_SCRIPTS_DIR' does not exist (set MEDIA_STACK_DIR or HUB_SCRIPTS_DIR)"
# recorded in .env so a bare `docker compose up` in this directory mounts the same directory
if grep -q '^HUB_EXECUTOR_SCRIPTS=' "$ENV_FILE"; then
	sed -i "s|^HUB_EXECUTOR_SCRIPTS=.*|HUB_EXECUTOR_SCRIPTS=$HUB_SCRIPTS_DIR|" "$ENV_FILE"
else
	printf '\n# host directory with the executor commands (mounted read-only at /scripts)\nHUB_EXECUTOR_SCRIPTS=%s\n' \
		"$HUB_SCRIPTS_DIR" >>"$ENV_FILE"
fi
TRANSMISSION_BIND=$(env_get TRANSMISSION_BIND 127.0.0.1)
TRANSMISSION_RPC_PORT=$(env_get TRANSMISSION_RPC_PORT 8491)
API_PORT=$(env_get API_PORT 8481)
JELLYFIN_BIND=$(env_get JELLYFIN_BIND 127.0.0.1)
JELLYFIN_PORT=$(env_get JELLYFIN_PORT 8496)
# Plex listens on all interfaces by default: the point of the sandbox Plex is reaching it from
# the LAN, and 8497 never collides with prod (32400).
PLEX_BIND=$(env_get PLEX_BIND 0.0.0.0)
PLEX_PORT=$(env_get PLEX_PORT 8497)
PLEX_SECTION=$(env_get PLEX_SECTION anime2)
WEB_PORT=$(env_get WEB_PORT 8480)
SANDBOX_DOWNLOADS=$(env_get SANDBOX_DOWNLOADS /mnt/hdd/anime-tracker-sandbox/downloads)
SANDBOX_LIBRARY=$(env_get SANDBOX_LIBRARY /mnt/hdd/anime-tracker-sandbox/animes)

# --- host directories (created once, outside the repo) ------------------------------
for dir in "$SANDBOX_DOWNLOADS/anime" "$SANDBOX_DOWNLOADS/complete" "$SANDBOX_DOWNLOADS/incomplete" "$SANDBOX_LIBRARY"; do
	mkdir -p "$dir"
done
mkdir -p "$SANDBOX_DIR/data/hub" "$SANDBOX_DIR/data/transmission" "$SANDBOX_DIR/data/api" "$SANDBOX_DIR/data/jellyfin"
# Plex and its transcode scratch live next to the other config: `rm -rf infra/sandbox/data` stays
# a complete reset, and the mount owner exists before the container starts.
mkdir -p "$SANDBOX_DIR/data/plex" "$SANDBOX_DIR/data/plex-transcode"

# The linuxserver image only copies its defaults when settings.json is absent, so this
# template must land before the first boot. Later boots keep the live file (transmission
# rewrites it on shutdown) — `rm -rf infra/sandbox/data` is the documented reset.
if [ ! -f "$SANDBOX_DIR/data/transmission/settings.json" ]; then
	cp "$SANDBOX_DIR/transmission/settings.template.json" "$SANDBOX_DIR/data/transmission/settings.json"
	log "seeded data/transmission/settings.json from transmission/settings.template.json"
fi

# --- images the sandbox does not build itself --------------------------------------
# The translator image comes from the media-stack checkout (Argos model baked in); build it only
# when the tag is absent so a routine `sandbox-up.sh` stays fast.
log "ensuring the translator image exists"
TRANSLATOR_IMAGE=$(env_get TRANSLATOR_IMAGE translator:latest) \
	bash "$SCRIPT_DIR/sandbox-translator.sh" auto

# --- bring the stack up ------------------------------------------------------------
log "docker compose up -d"
"${COMPOSE[@]}" up -d

# --- wait for the hub -------------------------------------------------------------
log "waiting for hub health on http://${HUB_BIND}:${HUB_PORT}/health"
deadline=$((SECONDS + 90))
until curl -fsS --max-time 2 "http://${HUB_BIND}:${HUB_PORT}/health" >/dev/null 2>&1; do
	if [ "$SECONDS" -ge "$deadline" ]; then
		"${COMPOSE[@]}" ps >&2 || true
		"${COMPOSE[@]}" logs --tail 40 hub >&2 || true
		die "hub did not become healthy within 90s"
	fi
	sleep 2
done

TOPICS=$(curl -fsS --max-time 5 "http://${HUB_BIND}:${HUB_PORT}/topics" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')

log "hub healthy with ${TOPICS} topics"

# --- every `command` the topology declares must exist in the commands directory ------
# The allowlist of a `command` subscriber is the DIRECTORY the hub mounts at /scripts, not the
# image: a command declared in events.json with no file in that directory fails every delivery
# with exit 64 while the hub looks perfectly healthy. Fail here, before the E2E.
log "checking the executor commands directory against the topology"
HUB_EXECUTOR_IMAGE=$(env_get HUB_EXECUTOR_IMAGE hub-executor:local)
docker image inspect "$HUB_EXECUTOR_IMAGE" >/dev/null 2>&1 ||
	die "executor image '$HUB_EXECUTOR_IMAGE' is missing — run 'bash scripts/sandbox-executor.sh build'"
mapfile -t COMMANDS < <(python3 - "$SANDBOX_DIR/events.json" <<'PY'
import json
import sys

topology = json.load(open(sys.argv[1], encoding="utf-8"))
for topic in (topology.get("topics") or {}).values():
    for subscriber in topic.get("subscribers") or []:
        if subscriber.get("kind") == "command" and subscriber.get("command"):
            print(subscriber["command"])
PY
)
if [ "${#COMMANDS[@]}" -gt 0 ]; then
	# Ask the runner what it dispatches in THAT directory instead of guessing extensions here:
	# the runner's own resolution is the source of truth, so a bash, python or node command all
	# pass — and it proves the same bind mount the hub will use.
	mapfile -t AVAILABLE < <(docker run --rm --entrypoint python3 -v "$HUB_SCRIPTS_DIR:/scripts:ro" \
		"$HUB_EXECUTOR_IMAGE" /runner.py --list 2>/dev/null)
	[ "${#AVAILABLE[@]}" -gt 0 ] ||
		die "no command found in '$HUB_SCRIPTS_DIR' — the hub would dispatch nothing ('bash scripts/sandbox-executor.sh ls')"
	for command in "${COMMANDS[@]}"; do
		printf '%s\n' "${AVAILABLE[@]}" | grep -qxF "$command" ||
			die "command '$command' is declared in events.json but there is no file for it in $HUB_SCRIPTS_DIR"
	done
	log "commands dir carries all ${#COMMANDS[@]} command(s) the topology declares"
fi

# --- Jellyfin: admin, library and API key (the `jellyfin-refresh` command needs the key) -----
bash "$SCRIPT_DIR/sandbox-jellyfin.sh"

# Plex: o MESMO provisionador do media-stack, parametrizado. Sem script paralelo aqui: o
# mecanismo (claim, biblioteca, prefs, PLEX_TOKEN -> .env) mora num lugar só.
PLEX_PROVISION="$MEDIA_STACK_DIR/scripts/plex-provision.sh"
if [ -f "$PLEX_PROVISION" ]; then
	PLEX_BIND=$(env_get PLEX_BIND 0.0.0.0)
	PLEX_PORT=$(env_get PLEX_PORT 8497)
	PLEX_SECTION=$(env_get PLEX_SECTION anime2)
	PLEX_CONFIG_DIR="$SANDBOX_DIR/data/plex" PLEX_CONTAINER=anime-sandbox-plex \
	PLEX_PORT="$PLEX_PORT" PLEX_SECTION="$PLEX_SECTION" \
	PLEX_URL="http://127.0.0.1:$PLEX_PORT" PLEX_ENV_URL="http://plex:32400" ENV_FILE="$ENV_FILE" \
	PLEX_COMPOSE="$COMPOSE_FILE" PLEX_SERVICE=plex \
	bash "$PLEX_PROVISION" || log "Plex pendente (claim?) — veja a mensagem acima"
	# O Plex lê PLEX_URL/PLEX_TOKEN na criação do container do hub: recria se o token apareceu.
	if grep -q '^PLEX_TOKEN=.\+' "$ENV_FILE"; then
		"${COMPOSE[@]}" up -d --force-recreate hub >/dev/null 2>&1 \
			|| log "aviso: nao recriei o hub (rode: docker compose up -d --force-recreate hub)"
	fi
else
	log "aviso: $PLEX_PROVISION nao encontrado — Plex nao provisionado"
fi

# --- wait for the library consumers ------------------------------------------------
log "waiting for jellyfin, plex and translator health"
for service in jellyfin plex translator; do
	deadline=$((SECONDS + 180))
	until [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
		"anime-sandbox-$service" 2>/dev/null)" = "healthy" ]; do
		if [ "$SECONDS" -ge "$deadline" ]; then
			"${COMPOSE[@]}" logs --tail 30 "$service" >&2 || true
			die "$service did not become healthy within 180s"
		fi
		sleep 3
	done
done
cat <<EOF
[sandbox-up] stack is up:
  hub           http://${HUB_BIND}:${HUB_PORT}          (health, /topics, /deliveries)
  transmission  http://${TRANSMISSION_BIND}:${TRANSMISSION_RPC_PORT}  (RPC, no auth)
  api           http://${HUB_BIND}:${API_PORT}           (/health, /config, /api/v1/*, and the web bundle at /)
  jellyfin      http://${JELLYFIN_BIND}:${JELLYFIN_PORT}          (library "Animes" -> /animes; admin from .env)
  plex          http://${PLEX_BIND}:${PLEX_PORT}          (biblioteca "${PLEX_SECTION}" -> /animes; claim: https://plex.tv/claim)
  translator    -                                (container anime-sandbox-translator: en->pt-BR on media.imported)
  web           -                                (single ingress: served by the api; WEB_PORT ${WEB_PORT} is reserved for the Vite dev server)
  downloads     ${SANDBOX_DOWNLOADS}
  library       ${SANDBOX_LIBRARY}
  hub db        ${SANDBOX_DIR}/data/hub/event-hub.db
EOF
