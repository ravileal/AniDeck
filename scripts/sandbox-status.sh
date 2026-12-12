#!/usr/bin/env bash
# Report the isolated sandbox state (task T0.2): per-service state, hub health and the
# topic count. Read-only — it never starts, stops or writes anything.
# Exits non-zero when the hub is not answering (usable in a gate).
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
SANDBOX_DIR="$REPO_ROOT/infra/sandbox"
COMPOSE_FILE="$SANDBOX_DIR/docker-compose.yml"
ENV_FILE="$SANDBOX_DIR/.env"

[ -f "$COMPOSE_FILE" ] || { printf '[sandbox-status] ERROR: missing %s\n' "$COMPOSE_FILE" >&2; exit 1; }

COMPOSE=(docker compose -f "$COMPOSE_FILE")
[ -f "$ENV_FILE" ] && COMPOSE+=(--env-file "$ENV_FILE")

env_get() {
	local key="$1" fallback="$2" value
	if [ -f "$ENV_FILE" ]; then
		value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
		printf '%s' "${value:-$fallback}"
	else
		printf '%s' "$fallback"
	fi
}

HUB_PORT=$(env_get HUB_PORT 8495)
HUB_BIND=$(env_get HUB_BIND 127.0.0.1)
HUB_URL="http://${HUB_BIND}:${HUB_PORT}"

echo "== services =="
# `docker ps` (not `compose ps`) so the status column carries the healthcheck verdict.
docker ps --filter "label=com.docker.compose.project=anideck-sandbox" \
	--format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'

echo
echo "== plex =="
PLEX_BIND=$(env_get PLEX_BIND 0.0.0.0)
PLEX_PORT=$(env_get PLEX_PORT 8497)
PLEX_SECTION=$(env_get PLEX_SECTION anime2)
plex_url="http://127.0.0.1:${PLEX_PORT}"
plex_state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
	anideck-sandbox-plex 2>/dev/null || true)
echo "container: anideck-sandbox-plex ${plex_state:-absent} (${PLEX_BIND}:${PLEX_PORT})"
# /identity is public; /library/sections is not, so an unclaimed or unlinked server still reports
# its claim state here and the section line says why it could not be read.
identity=$(curl -fsS --max-time 3 "$plex_url/identity" 2>/dev/null || true)
if [ -n "$identity" ]; then
	# Read both attributes from the MediaContainer line: the XML declaration itself carries a
	# version="1.0", so an unanchored pattern would report that one instead of the server's.
	plex_line=$(printf '%s' "$identity" | grep -o '<MediaContainer[^>]*>' | head -1)
	echo "identity: claimed=$(printf '%s' "$plex_line" | sed -n 's/.*claimed="\([^"]*\)".*/\1/p') version=$(printf '%s' "$plex_line" | sed -n 's/.* version="\([^"]*\)".*/\1/p')"
else
	echo "identity: $plex_url/identity did not answer"
fi
plex_token=$(env_get PLEX_TOKEN "")
if [ -n "$plex_token" ]; then
	echo "token: PLEX_TOKEN present in $ENV_FILE"
	sections_xml=$(curl -fsS --max-time 5 -H "X-Plex-Token: $plex_token" \
		"$plex_url/library/sections" 2>/dev/null || true)
	if [ -z "$sections_xml" ]; then
		echo "sections: $plex_url/library/sections did not answer"
	else
		# One <Directory ... title="..." ...> per library section; title1 on the container is the
		# server name, not a section, so only Directory lines are read.
		sections=$(printf '%s' "$sections_xml" | sed -n 's/.*<Directory[^>]*title="\([^"]*\)".*/\1/p')
		if [ -n "$sections" ]; then
			echo "sections:"
			printf '%s\n' "$sections" | sed 's/^/  - /'
		else
			echo "sections: none (expected \"$PLEX_SECTION\")"
		fi
	fi
else
	echo "token: PLEX_TOKEN absent in $ENV_FILE (the local server answers 401 without it)"
	echo "sections: unknown until the server is claimed (bash scripts/sandbox-up.sh does it)"
fi

echo
echo "== player =="
PLAYER_BIND=$(env_get PLAYER_BIND 0.0.0.0)
PLAYER_PORT=$(env_get PLAYER_PORT 8498)
PLAYER_PUBLIC_URL=$(env_get PLAYER_PUBLIC_URL "http://127.0.0.1:$PLAYER_PORT")
player_state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
	anideck-sandbox-player 2>/dev/null || true)
echo "container: anideck-sandbox-player ${player_state:-absent} (${PLAYER_BIND}:${PLAYER_PORT})"
# Which release is up: the image tag the container was created from (registry release or the local
# `liveplay:source` build) plus what /health reports — they should name the same version.
player_image=$(docker inspect -f '{{.Config.Image}}' anideck-sandbox-player 2>/dev/null || true)
echo "image: ${player_image:-absent}"
echo "url: $PLAYER_PUBLIC_URL"
player_health=$(curl -fsS --max-time 3 "$PLAYER_PUBLIC_URL/api/health" 2>/dev/null || true)
echo "health: ${player_health:-$PLAYER_PUBLIC_URL/api/health did not answer}"
# /api/torrents is behind the token gate, so its status code IS the verdict: 200 means the player
# is running with no token at all (the sandbox-up.sh never leaves it empty), 401 with a token
# configured, 000 that nothing is listening.
player_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
	"$PLAYER_PUBLIC_URL/api/torrents" 2>/dev/null || true)
player_token=$(env_get PLAYER_TOKEN "")
if [ -z "$player_token" ]; then
	echo "gate: PLAYER_TOKEN absent in $ENV_FILE -> the player answers 200 to everyone (no auth)"
elif [ "$player_code" = "401" ]; then
	echo "gate: PLAYER_TOKEN present, /api/torrents answers 401 without the header (expected)"
else
	echo "gate: PLAYER_TOKEN present but /api/torrents answered ${player_code:-nothing}"
fi
# /api/session is the descriptor the web reads before embedding: it reports the translator mode the
# player was started with (http = it asks the translator service, local = model inside the image).
player_session=$(curl -fsS --max-time 4 -H "X-Player-Token: $player_token" \
	"$PLAYER_PUBLIC_URL/api/session" 2>/dev/null || true)
if [ -n "$player_session" ]; then
	echo "session: $player_session"
	case "$player_session" in
	*'"translator_mode": "http"'*) echo "translator: http (POST /cues on the translator service)" ;;
	*) echo "translator: not http — live translation would not use the translator service" ;;
	esac
elif [ -n "$player_token" ]; then
	echo "session: $PLAYER_PUBLIC_URL/api/session did not answer with the token"
fi
# The api is the only thing that talks to the player from the stack, so its own verdict matters
# more than the raw port: `player_disabled` means the api was booted without PLAYER_ENABLED=1.
api_player=$(curl -s --max-time 4 "http://127.0.0.1:$(env_get API_PORT 8481)/api/v1/queue/00000000-0000-4000-8000-000000000000/playback" 2>/dev/null || true)
case "$api_player" in
*player_disabled*) echo "api: player_disabled (api has PLAYER_ENABLED=0 — restart it after the .env change)" ;;
*not_found*) echo "api: playback route enabled (answered not_found for a made-up queue id)" ;;
*player_unavailable* | *502*) echo "api: enabled but the player did not answer (502) — check the container above" ;;
*) echo "api: ${api_player:-the api did not answer}" ;;
esac

echo
echo "== hub $HUB_URL =="
if health=$(curl -fsS --max-time 3 "$HUB_URL/health" 2>&1); then
	echo "health: $health"
else
	echo "health: FAILED ($health)"
	echo
	echo "sandbox stack is not healthy"
	exit 1
fi

topics_json=$(curl -fsS --max-time 5 "$HUB_URL/topics")
python3 - "$topics_json" <<'PY'
import json
import sys

topics = json.loads(sys.argv[1])
print(f"topics: {len(topics)}")
for topic in topics:
    subscribers = topic.get("subscribers") or []
    names = ", ".join(f"{s.get('name')} ({s.get('kind')})" for s in subscribers) or "-"
    print(f"  - {topic.get('name')}: {names}")
PY

echo
echo "== hub activities =="
# A hub without the activities route (pre-1.4.0) must not fail the whole status: the body is
# empty and the block reports `activities: 0`.
activities_json=$(curl -fsS --max-time 5 "$HUB_URL/activities" 2>/dev/null || true)
python3 - "$activities_json" <<'PY'
import json
import sys

raw = sys.argv[1] if len(sys.argv) > 1 else ""
try:
    payload = json.loads(raw) if raw.strip() else {}
except ValueError:
    payload = {}

if isinstance(payload, dict):
    activities = payload.get("activities") or []
elif isinstance(payload, list):
    activities = payload
else:
    activities = []


def every(schedule):
    kind = (schedule or {}).get("kind") or "?"
    if kind == "interval":
        # `interval_seconds` is the sub-minute cadence (piso 15 s); the field is absent on hubs
        # older than the one that introduced it, hence the fallback to minutes.
        seconds = schedule.get("interval_seconds")
        if seconds:
            return f"every {seconds} s"
        return f"every {schedule.get('interval_minutes')} min"
    if kind == "once":
        return f"once at {schedule.get('once_at')}"
    if kind == "daily":
        return f"daily at {schedule.get('at_time')}"
    if kind == "weekly":
        return f"weekly on {schedule.get('weekday')} at {schedule.get('at_time')}"
    if kind == "monthly":
        return f"monthly on day {schedule.get('day_of_month')} at {schedule.get('at_time')}"
    return kind


print(f"activities: {len(activities)}")
for activity in activities:
    status = activity.get("status") or "active"
    next_run = activity.get("next_run_at") or "-"
    print(
        f"  - {activity.get('slug')}: {activity.get('name')}, "
        f"{every(activity.get('schedule'))}, next run {next_run}, {status}"
    )
PY

echo
echo "== hub db =="
db="$SANDBOX_DIR/data/hub/event-hub.db"
if [ -f "$db" ]; then
	echo "$db ($(du -h "$db" | cut -f1))"
else
	echo "$db: absent"
fi

echo
echo "== listening sandbox ports =="
ss -ltnp 2>/dev/null | grep -E ":(${HUB_PORT}|$(env_get TRANSMISSION_RPC_PORT 8491)|${PLEX_PORT}|${PLAYER_PORT})\b" || echo "none of the sandbox ports are listening"
