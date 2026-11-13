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
docker ps --filter "label=com.docker.compose.project=anime-sandbox" \
	--format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'

echo
echo "== plex =="
PLEX_BIND=$(env_get PLEX_BIND 0.0.0.0)
PLEX_PORT=$(env_get PLEX_PORT 8497)
PLEX_SECTION=$(env_get PLEX_SECTION anime2)
plex_url="http://127.0.0.1:${PLEX_PORT}"
plex_state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
	anime-sandbox-plex 2>/dev/null || true)
echo "container: anime-sandbox-plex ${plex_state:-absent} (${PLEX_BIND}:${PLEX_PORT})"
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
ss -ltnp 2>/dev/null | grep -E ":(${HUB_PORT}|$(env_get TRANSMISSION_RPC_PORT 8491)|${PLEX_PORT})\\b" || echo "none of the sandbox ports are listening"
