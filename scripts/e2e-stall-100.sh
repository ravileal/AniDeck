#!/usr/bin/env bash
# ============================================================================
# Spec 22 — deterministic E2E of the "stuck at 100%" stall and its recovery.
#
# Externalized plan (status updated in the same action that produces it):
#   [done] P1 preflight + boot sandbox + rebuild api image from THIS worktree
#   [done] P2 baseline + divergent HUB_SUBSCRIBER_SECRET on the api container only
#   [done] P3 SQL-seeded series/release + POST /queue -> published + pause watchdog
#   [done] P4 local 100% torrent -> download.completed -> permanent_failure (5 tries)
#   [done] P5 ANTES measured (positive + negative, SQL/HTTP only — no queue read)
#   [done] P6 DURANTE measured (one queue read, live `importing` sampler, watchdog paused)
#   [done] P7 DEPOIS measured (imported + file + exactly one media.imported + no republish/no swap)
#   [done] P8 trap: restore secret + watchdog + remove fixture + health, always
#
# The trap is the only writer of the rollback: every exit path restores the api
# subscriber secret and the watchdog activity, even on an early failure.
# No apps/infra/hub/nginx source is edited; no anime2 stack is touched.
# Usage: bash scripts/e2e-stall-100.sh
# ============================================================================
set -uo pipefail

# Known-good images for this sandbox. The pinned values in infra/sandbox/.env are
# stale (a hub without `interval_seconds` support and a removed player tag), so
# the script exports working defaults before sandbox-up.sh runs. A shell value
# still wins, so `HUB_IMAGE=... PLAYER_VERSION=... bash scripts/e2e-stall-100.sh`
# keeps working as an explicit override.
export HUB_IMAGE=${HUB_IMAGE:-event-hub:local}
export PLAYER_VERSION=${PLAYER_VERSION:-v0.6.13}

STAMP=$(date +%s)
LOG_FILE="/tmp/opencode/stall100-$STAMP.log"
mkdir -p /tmp/opencode
exec > >(tee -a "$LOG_FILE") 2>&1

ORIGINAL_PWD=$PWD
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null) || {
	printf 'E2E: FAIL root (not inside a git worktree)\n' >&2
	exit 1
}
cd "$REPO_ROOT"

SANDBOX_DIR="$REPO_ROOT/infra/sandbox"
ENV_FILE="$SANDBOX_DIR/.env"
COMPOSE_FILE="$SANDBOX_DIR/docker-compose.yml"
COMPOSE=(docker compose -f "$COMPOSE_FILE")
[ -f "$COMPOSE_FILE" ] || {
	printf 'E2E: FAIL config (missing %s)\n' "$COMPOSE_FILE" >&2
	exit 1
}

env_get() {
	local key=$1 fallback=$2 value=
	if [ -f "$ENV_FILE" ]; then
		value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
	fi
	printf '%s' "${value:-$fallback}"
}
url_host() { [ "$1" = "0.0.0.0" ] && printf '127.0.0.1' || printf '%s' "$1"; }

HUB_PORT=$(env_get HUB_PORT 8495)
HUB_BIND=$(env_get HUB_BIND 127.0.0.1)
TRANSMISSION_RPC_PORT=$(env_get TRANSMISSION_RPC_PORT 8491)
API_PORT=$(env_get API_PORT 8481)
API_BIND=$(env_get API_BIND 127.0.0.1)
HUB_URL="http://$(url_host "$HUB_BIND"):$HUB_PORT"
API_URL="http://$(url_host "$API_BIND"):$API_PORT"
SANDBOX_DOWNLOADS=$(env_get SANDBOX_DOWNLOADS /mnt/hdd/anime-tracker-sandbox/downloads)
SANDBOX_LIBRARY=$(env_get SANDBOX_LIBRARY /mnt/hdd/anime-tracker-sandbox/animes)
HUB_DB="$SANDBOX_DIR/data/hub/event-hub.db"
API_DB="$SANDBOX_DIR/data/api/anime-tracker.db"
TRANSMISSION_CONTAINER=anime-sandbox-transmission
API_CONTAINER=anime-sandbox-api
WATCHDOG_SLUG=torrent-watchdog-tick

# `.mkv` matters: the importer's one file filter is the extension (VIDEO_EXTENSIONS),
# and a `.bin` torrent ends in `no_video_files` before any import can happen.
FIXTURE_NAME="stall100-$STAMP.mkv"
FIXTURE_CONTAINER_FILE="/downloads/anime/$FIXTURE_NAME"
FIXTURE_HOST_FILE="$SANDBOX_DOWNLOADS/anime/$FIXTURE_NAME"
TORRENT_CONTAINER_FILE="/tmp/stall100-$STAMP.torrent"
TRACKER_URL="http://127.0.0.1:$TRANSMISSION_RPC_PORT/announce"
# 256 MiB keeps the `importing` window wide enough for a 5 ms SQL sampler;
# it is built inside the sandbox container and removed by the trap.
FIXTURE_MB=256
# Unique per run: a prior attempt may already own the episode's library path, and the
# importer correctly refuses to overwrite a different file there (`target_exists`).
ANILIST_ID=$STAMP
SERIES_TITLE="Yagate Kimi ni Naru $STAMP"
RELEASE_GUID="e2e:t22:stall100-$STAMP"
DIVERGENT_SECRET="stall100-wrong-$STAMP"
ORIGINAL_SECRET=$(env_get HUB_SUBSCRIBER_SECRET sandbox-secret)
BASELINE_EVENT_ID=0
INFO_HASH=
QUEUE_ID=
SERIES_ID=
RELEASE_ID=
SECRET_CHANGED=0
WATCHDOG_CHANGED=0
WATCHDOG_INITIAL_STATUS=unknown
WATCHDOG_INITIAL_NEXT=unknown
FIXTURE_CREATED=0
READ_PID=
SAMPLE_PID=
TMP_DIR=$(mktemp -d /tmp/opencode/stall100-tmp.XXXXXX)
START_MS=$(date +%s%3N)

ok() { printf 'ok: %s\n' "$*"; }
log() { printf '[stall100] %s\n' "$*"; }
fail() {
	local step=$1
	shift
	printf 'E2E: FAIL %s (%s)\n' "$step" "$*" >&2
	exit 1
}
now_ms() { date +%s%3N; }
elapsed() { printf '%d ms' "$(( $(now_ms) - START_MS ))"; }

api_sql() { sqlite3 "$API_DB" "$1"; }
hub_sql() { sqlite3 "$HUB_DB" "$1"; }

wait_url() {
	local url=$1 label=$2 timeout=$3 deadline=$((SECONDS + $3)) code=
	while [ "$SECONDS" -lt "$deadline" ]; do
		code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "$url" 2>/dev/null || true)
		[ "$code" = 200 ] && return 0
		sleep 1
	done
	printf 'last_http=%s' "${code:-none}"
	return 1
}

# "status|next_run_at" of one hub activity; accepts a list or an object wrapper.
activity_state() {
	local slug=$1
	curl -fsS --max-time 5 "$HUB_URL/activities" 2>/dev/null | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(1)
rows = data if isinstance(data, list) else (data.get("activities") or data.get("items") or [])
for row in rows:
    if row.get("slug") == sys.argv[1]:
        print("%s|%s" % (row.get("status"), row.get("next_run_at")))
        break
else:
    sys.exit(1)
' "$slug"
}

set_activity() {
	local slug=$1 action=$2 code
	code=$(curl -sS -o "$TMP_DIR/activity-$action.json" -w '%{http_code}' \
		--max-time 10 -X POST "$HUB_URL/activities/$slug/$action" 2>/dev/null || true)
	case "$code" in 200 | 202 | 204) return 0 ;; esac
	printf 'http=%s body=%s' "$code" "$(head -c 200 "$TMP_DIR/activity-$action.json" 2>/dev/null)"
	return 1
}

# First event id on a topic whose payload field matches, above a baseline id.
hub_event_id() {
	local topic=$1 field=$2 value=$3 baseline=$4
	python3 - "$HUB_DB" "$topic" "$field" "$value" "$baseline" <<'PY'
import json, sqlite3, sys
db, topic, field, value, baseline = sys.argv[1:6]
connection = sqlite3.connect("file:%s?mode=ro" % db, uri=True)
rows = connection.execute(
    "SELECT e.id, e.payload FROM events e JOIN topics t ON t.id=e.topic_id "
    "WHERE t.name=? AND e.id>? ORDER BY e.id", (topic, int(baseline))
).fetchall()
for event_id, payload in rows:
    try:
        data = json.loads(payload)
    except Exception:
        continue
    if field == "*" or str(data.get(field, "")).lower() == value.lower():
        print(event_id)
        break
PY
}

# Count of matching events on a topic above a baseline id.
hub_event_count() {
	local topic=$1 field=$2 value=$3 baseline=$4
	python3 - "$HUB_DB" "$topic" "$field" "$value" "$baseline" <<'PY'
import json, sqlite3, sys
db, topic, field, value, baseline = sys.argv[1:6]
connection = sqlite3.connect("file:%s?mode=ro" % db, uri=True)
rows = connection.execute(
    "SELECT e.payload FROM events e JOIN topics t ON t.id=e.topic_id "
    "WHERE t.name=? AND e.id>?", (topic, int(baseline))
).fetchall()
count = 0
for (payload,) in rows:
    try:
        data = json.loads(payload)
    except Exception:
        continue
    if field == "*" or str(data.get(field, "")).lower() == value.lower():
        count += 1
print(count)
PY
}

# "status|attempts|last_error" of one webhook delivery, read from the hub HTTP API.
hub_delivery() {
	local event_id=$1
	curl -fsS --max-time 10 "$HUB_URL/deliveries?topic=download.completed&limite=100" \
		2>/dev/null | python3 -c '
import json, sys
try:
    rows = json.load(sys.stdin)
except Exception:
    sys.exit(1)
for row in rows:
    if row.get("event_id") == int(sys.argv[1]):
        print("%s|%s|%s" % (row.get("status"), row.get("attempts"), row.get("last_error")))
        break
else:
    sys.exit(1)
' "$event_id"
}

compose_api_with_secret() {
	local secret=$1
	HUB_SUBSCRIBER_SECRET="$secret" "${COMPOSE[@]}" up -d --force-recreate --no-deps api >/dev/null 2>&1
}

api_secret_is() {
	local secret=$1 current
	current=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$API_CONTAINER" 2>/dev/null |
		sed -n "s/^HUB_SUBSCRIBER_SECRET=//p" | tail -n 1)
	[ "$current" = "$secret" ]
}

remove_fixture() {
	[ "$FIXTURE_CREATED" = 1 ] || return 0
	# Never pass an empty hash to `-t`: that would remove every torrent in the client.
	if [[ "$INFO_HASH" =~ ^[0-9a-fA-F]{40}$ ]]; then
		docker exec "$TRANSMISSION_CONTAINER" sh -c \
			"transmission-remote 127.0.0.1:9091 -t '$INFO_HASH' -r >/dev/null 2>&1; rm -f '$FIXTURE_CONTAINER_FILE'" \
			>/dev/null 2>&1 || true
	fi
	rm -f "$FIXTURE_HOST_FILE" "$FIXTURE_HOST_FILE.part" 2>/dev/null || true
	FIXTURE_CREATED=0
}

cleanup() {
	local rc=$?
	set +e
	trap - EXIT
	[ -n "$READ_PID" ] && kill "$READ_PID" 2>/dev/null
	[ -n "$SAMPLE_PID" ] && kill "$SAMPLE_PID" 2>/dev/null
	READ_PID=
	SAMPLE_PID=

	log "revert started (exit=$rc)"
	if [ "$SECRET_CHANGED" = 1 ]; then
		compose_api_with_secret "$ORIGINAL_SECRET"
		wait_url "$API_URL/health" "api-after-revert" 90 >/dev/null
	fi
	if [ "$WATCHDOG_CHANGED" = 1 ]; then
		if [ "$WATCHDOG_INITIAL_STATUS" = active ]; then
			set_activity "$WATCHDOG_SLUG" resume >/dev/null
		else
			set_activity "$WATCHDOG_SLUG" pause >/dev/null
		fi
	fi
	remove_fixture

	hub_health=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 4 "$HUB_URL/health" 2>/dev/null || true)
	api_health=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 4 "$API_URL/health" 2>/dev/null || true)
	secret_now=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$API_CONTAINER" 2>/dev/null |
		sed -n "s/^HUB_SUBSCRIBER_SECRET=//p" | tail -n 1)
	watchdog_now=$(activity_state "$WATCHDOG_SLUG" 2>/dev/null || printf 'unknown|unknown')
	secret_label=no
	[ "$secret_now" = "$ORIGINAL_SECRET" ] && secret_label=yes
	watchdog_label=no
	[ "$watchdog_now" = "$WATCHDOG_INITIAL_STATUS|$WATCHDOG_INITIAL_NEXT" ] && watchdog_label=yes
	printf 'revert: secret restored=%s, watchdog restored=%s (%s, initial %s|%s), hub=%s, api=%s, elapsed=%s\n' \
		"$secret_label" "$watchdog_label" "$watchdog_now" "$WATCHDOG_INITIAL_STATUS" \
		"$WATCHDOG_INITIAL_NEXT" "$hub_health" "$api_health" "$(elapsed)"
	printf 'log: %s\n' "$LOG_FILE"
	rm -rf "$TMP_DIR"
	exit "$rc"
}
trap cleanup EXIT

# --- P1: preflight, rebuild the api image from THIS worktree, boot ----------------
for tool in docker curl python3 sqlite3; do
	command -v "$tool" >/dev/null || fail bootstrap "$tool is not installed"
done
[ -f "$ENV_FILE" ] || {
	log "no $ENV_FILE: booting with scripts/sandbox-up.sh first"
	bash "$SCRIPT_DIR/sandbox-up.sh" >"$TMP_DIR/sandbox-up-first.log" 2>&1 ||
		fail bootstrap "sandbox-up.sh failed: $(tail -c 500 "$TMP_DIR/sandbox-up-first.log")"
}
COMPOSE+=(--env-file "$ENV_FILE")

log "building anime-tracker-api:local from $REPO_ROOT (corrected code)"
build_start=$(now_ms)
"${COMPOSE[@]}" build api >"$TMP_DIR/build-api.log" 2>&1 ||
	fail bootstrap "api image build failed: $(tail -c 800 "$TMP_DIR/build-api.log")"
ok "image build ($(( $(now_ms) - build_start )) ms, context $REPO_ROOT)"

log "booting sandbox via scripts/sandbox-up.sh"
up_start=$(now_ms)
bash "$SCRIPT_DIR/sandbox-up.sh" >"$TMP_DIR/sandbox-up.log" 2>&1 ||
	fail bootstrap "sandbox-up.sh failed: $(tail -c 800 "$TMP_DIR/sandbox-up.log")"
ok "sandbox boot ($(( $(now_ms) - up_start )) ms)"

health=$(wait_url "$HUB_URL/health" hub 60) || fail bootstrap "hub /health down: $health"
health=$(wait_url "$API_URL/health" api 60) || fail bootstrap "api /health down: $health"
[ -f "$HUB_DB" ] || fail bootstrap "missing hub db $HUB_DB"
[ -f "$API_DB" ] || fail bootstrap "missing api db $API_DB"
ok "health (hub 200, api 200, both databases present)"

if ! docker image inspect hub-executor:local >/dev/null 2>&1; then
	bash "$SCRIPT_DIR/sandbox-executor.sh" build >"$TMP_DIR/executor.log" 2>&1 ||
		fail bootstrap "hub-executor image missing and build failed"
fi
scripts_dir=$(env_get HUB_EXECUTOR_SCRIPTS "$HOME/projects/media-stack/executor/scripts")
[ -x "$scripts_dir/torrent-health.sh" ] || fail bootstrap "torrent-health.sh missing in $scripts_dir"
ok "executor (torrent-health.sh + transmission-add.sh available: $( [ -x "$scripts_dir/transmission-add.sh" ] && echo yes || echo no ))"

# --- P2: baseline + divergent secret on the API container only -------------------
BASELINE_EVENT_ID=$(hub_sql "SELECT coalesce(max(id),0) FROM events;" 2>/dev/null || printf 0)
BASE_FILES=$(api_sql "SELECT count(*) FROM episode_files;" 2>/dev/null || printf 0)
WATCHDOG_STATE=$(activity_state "$WATCHDOG_SLUG") ||
	fail baseline "GET /activities has no $WATCHDOG_SLUG"
WATCHDOG_INITIAL_STATUS=${WATCHDOG_STATE%%|*}
WATCHDOG_INITIAL_NEXT=${WATCHDOG_STATE#*|}
log "baseline: event id $BASELINE_EVENT_ID, watchdog $WATCHDOG_INITIAL_STATUS/$WATCHDOG_INITIAL_NEXT, secret '${ORIGINAL_SECRET:-<empty>}'"

if [ "$DIVERGENT_SECRET" = "$ORIGINAL_SECRET" ]; then
	fail baseline "generated divergent secret equals the original"
fi
SECRET_CHANGED=1
compose_api_with_secret "$DIVERGENT_SECRET" || fail secret "compose could not recreate api with divergent secret"
wait_url "$API_URL/health" "api-divergent" 90 >/dev/null ||
	fail secret "api did not become healthy with the divergent secret"
api_secret_is "$DIVERGENT_SECRET" || fail secret "container env does not carry the divergent secret"
ok "secret (api container only: divergent, hub topology unchanged, health 200)"

# --- P3: local 100% fixture, SQL-seeded row, published, watchdog paused -----------
mkdir -p "$SANDBOX_DOWNLOADS/anime"
docker exec "$TRANSMISSION_CONTAINER" sh -c \
	"dd if=/dev/urandom of='$FIXTURE_CONTAINER_FILE' bs=1M count=$FIXTURE_MB status=none && \
	 transmission-create -o '$TORRENT_CONTAINER_FILE' -t '$TRACKER_URL' '$FIXTURE_CONTAINER_FILE' >/dev/null" \
	|| fail fixture "dd/transmission-create failed inside the transmission container"
FIXTURE_CREATED=1
INFO_HASH=$(docker exec "$TRANSMISSION_CONTAINER" transmission-show "$TORRENT_CONTAINER_FILE" 2>/dev/null |
	sed -n 's/^ *Hash v1: *//p' | tr -d '\r' | head -n 1)
[[ "$INFO_HASH" =~ ^[0-9a-fA-F]{40}$ ]] || fail fixture "could not read infohash"
FIXTURE_BYTES=$((FIXTURE_MB * 1024 * 1024))
ok "fixture ($FIXTURE_BYTES bytes, no external tracker/peer, hash $INFO_HASH)"

sqlite3 "$API_DB" <<SQL || fail seed "could not seed series/episodes/release"
.bail on
.timeout 5000
INSERT INTO series (anilist_id, title_romaji, format, root_folder, monitored, synonyms, created_at)
SELECT $ANILIST_ID, '$SERIES_TITLE', 'TV', '$SERIES_TITLE', 1, '[]', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE NOT EXISTS (SELECT 1 FROM series WHERE anilist_id = $ANILIST_ID);
INSERT INTO episodes (series_id, season, number, title, monitored, has_file)
SELECT id, 1, 1, 'Episode 1', 1, 0 FROM series WHERE anilist_id = $ANILIST_ID
  AND NOT EXISTS (SELECT 1 FROM episodes WHERE series_id = series.id AND season=1 AND number=1);
INSERT INTO releases (series_id, indexer, title, guid, info_hash, size, seeders, category, parsed, score, verdict, rejected_reason, reasons, fetched_at)
SELECT (SELECT id FROM series WHERE anilist_id = $ANILIST_ID), 'nyaa', '$SERIES_TITLE - S01E01', '$RELEASE_GUID',
       lower('$INFO_HASH'), $FIXTURE_BYTES, 5, '1_2',
       '{"season":1,"episodes":[1],"resolution":"1080p","group":"E2E"}', 90, 'accepted', NULL, '[]',
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE NOT EXISTS (SELECT 1 FROM releases WHERE guid = '$RELEASE_GUID');
UPDATE releases SET series_id = (SELECT id FROM series WHERE anilist_id = $ANILIST_ID),
       info_hash = lower('$INFO_HASH'), size = $FIXTURE_BYTES, verdict = 'accepted', rejected_reason = NULL
 WHERE guid = '$RELEASE_GUID';
DELETE FROM blocklist WHERE info_hash = lower('$INFO_HASH');
SQL
SERIES_ID=$(api_sql "SELECT id FROM series WHERE anilist_id=$ANILIST_ID;" 2>/dev/null)
RELEASE_ID=$(api_sql "SELECT id FROM releases WHERE guid='$RELEASE_GUID';" 2>/dev/null)
[[ "$SERIES_ID" =~ ^[0-9]+$ && "$RELEASE_ID" =~ ^[0-9]+$ ]] ||
	fail seed "series/release ids not readable ($SERIES_ID/$RELEASE_ID)"
ok "seed (series $SERIES_ID, release $RELEASE_ID, one episode, guid $RELEASE_GUID)"

grab_code=$(curl -sS -o "$TMP_DIR/grab.json" -w '%{http_code}' -X POST "$API_URL/api/v1/queue" \
	-H 'content-type: application/json' -d "{\"releaseId\":$RELEASE_ID}" 2>/dev/null || true)
[ "$grab_code" = 202 ] || fail queue "POST /queue answered $grab_code: $(head -c 300 "$TMP_DIR/grab.json" 2>/dev/null)"
QUEUE_ID=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$TMP_DIR/grab.json") ||
	fail queue "no id in the 202 response"
state=$(api_sql "SELECT state FROM queue_items WHERE id='$QUEUE_ID';" 2>/dev/null)
[ "$state" = published ] || fail queue "row is '$state' instead of published after the grab"

WATCHDOG_CHANGED=1
set_activity "$WATCHDOG_SLUG" pause >"$TMP_DIR/pause.json" ||
	fail watchdog "POST /activities/$WATCHDOG_SLUG/pause failed: $(cat "$TMP_DIR/pause.json")"
watchdog_state=$(activity_state "$WATCHDOG_SLUG") ||
	fail watchdog "GET /activities lost the watchdog after pause"
case "$watchdog_state" in paused\|*) ;; *) fail watchdog "activity is '$watchdog_state' after pause" ;; esac
# A null next_run_at is the documented proof that the clock is really stopped.
case "$watchdog_state" in *\|None | *\|null | *\|) ;; *)
	fail watchdog "next_run_at is not null after pause: $watchdog_state"
	;;
esac
ok "queue ($QUEUE_ID published) + watchdog paused, next_run_at null"

# --- P4: make the torrent 100% locally; force the webhook to permanent_failure ---
docker exec "$TRANSMISSION_CONTAINER" sh -c \
	"transmission-remote 127.0.0.1:9091 -t '$INFO_HASH' -r >/dev/null 2>&1; \
	 transmission-remote 127.0.0.1:9091 -a '$TORRENT_CONTAINER_FILE' -w /downloads/anime >/dev/null 2>&1" \
	|| fail completion "transmission-remote could not add the verified torrent"

deadline=$((SECONDS + 120))
complete=
while [ "$SECONDS" -lt "$deadline" ]; do
	if docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH" -i 2>/dev/null |
		grep -F 'Percent Done: 100%' >/dev/null; then complete=yes; break; fi
	sleep 2
done
[ "$complete" = yes ] || fail completion "torrent did not reach 100% within 120 s"

deadline=$((SECONDS + 90))
COMPLETED_EVENT_ID=
while [ "$SECONDS" -lt "$deadline" ]; do
	COMPLETED_EVENT_ID=$(hub_event_id download.completed info_hash "$INFO_HASH" "$BASELINE_EVENT_ID")
	[ -n "$COMPLETED_EVENT_ID" ] && break
	sleep 2
done
[ -n "$COMPLETED_EVENT_ID" ] || fail completion "no download.completed event for $INFO_HASH"

deadline=$((SECONDS + 90))
delivery=
while [ "$SECONDS" -lt "$deadline" ]; do
	delivery=$(hub_delivery "$COMPLETED_EVENT_ID" 2>/dev/null || true)
	case "$delivery" in permanent_failure\|*) break ;; esac
	sleep 2
done
case "$delivery" in
	permanent_failure\|*) ;;
	*) fail completion "delivery never reached permanent_failure (last: ${delivery:-none})" ;;
esac
attempts=${delivery#*|}; attempts=${attempts%%|*}
[ "$attempts" = 5 ] || fail completion "expected 5 attempts, measured $attempts"
ok "completion (torrent 100%, event $COMPLETED_EVENT_ID, delivery permanent_failure after $attempts attempts)"

# --- P5: ANTES — SQL/HTTP only, never a queue read (that would recover the row) ---
A_STATE=$(api_sql "SELECT state FROM queue_items WHERE id='$QUEUE_ID';" 2>/dev/null)
A_IMPORTING=$(api_sql "SELECT count(*) FROM queue_item_transitions WHERE queue_item_id='$QUEUE_ID' AND to_state='importing';" 2>/dev/null)
A_FILES=$(api_sql "SELECT count(*) FROM episode_files;" 2>/dev/null)
A_MEDIA=$(hub_event_count media.imported download_id "$QUEUE_ID" "$BASELINE_EVENT_ID")
A_COMPLETED=$(hub_event_count download.completed info_hash "$INFO_HASH" "$BASELINE_EVENT_ID")
A_TICKS=$(hub_event_count torrent.watchdog.tick "*" "*" "$BASELINE_EVENT_ID")
A_SWAPS=$(api_sql "SELECT count(*) FROM sqlite_master WHERE name='queue_item_swaps';" 2>/dev/null)
A_SWAP_ROWS=0
[ "$A_SWAPS" = 0 ] || A_SWAP_ROWS=$(api_sql "SELECT count(*) FROM queue_item_swaps;" 2>/dev/null)
A_ATTEMPTS=$(api_sql "SELECT attempts FROM queue_items WHERE id='$QUEUE_ID';" 2>/dev/null)
A_WATCHDOG=$(activity_state "$WATCHDOG_SLUG")
printf 'ANTES: state=%s importing=%s episode_files=%s media.imported=%s download.completed=%s watchdog_ticks=%s swaps=%s attempts=%s watchdog=%s\n' \
	"$A_STATE" "$A_IMPORTING" "$A_FILES" "$A_MEDIA" "$A_COMPLETED" "$A_TICKS" "$A_SWAP_ROWS" "$A_ATTEMPTS" "$A_WATCHDOG"
[ "$A_STATE" = published ] || fail antes "row is '$A_STATE', expected published"
[ "$A_IMPORTING" = 0 ] || fail antes "$A_IMPORTING importing transitions before the read"
[ "$A_FILES" = "$BASE_FILES" ] || fail antes "episode_files changed $BASE_FILES -> $A_FILES before the read"
[ "$A_MEDIA" = 0 ] || fail antes "$A_MEDIA media.imported events before the read"
[ "$A_COMPLETED" = 1 ] || fail antes "$A_COMPLETED download.completed events, expected exactly 1"
case "$A_WATCHDOG" in paused\|*) ;; *) fail antes "watchdog not paused: $A_WATCHDOG" ;; esac
ok "ANTES (published, 0 importing, 0 files, 0 media.imported, 1 permanent_failure, watchdog paused)"

# --- P6: DURANTE — one queue read, sampled live at 5 ms ---------------------------
SAMPLES="$TMP_DIR/samples.txt"
# One SQLite connection, 5 ms cadence: shell-per-sample sqlite3 processes were too
# slow to observe a short `importing` window.
python3 - "$API_DB" "$QUEUE_ID" "$SAMPLES" <<'PY' &
import sqlite3, sys, time
db, queue_id, out = sys.argv[1:4]
connection = sqlite3.connect("file:%s?mode=ro" % db, uri=True)
with open(out, "w") as samples:
    for index in range(6000):
        row = connection.execute("SELECT state FROM queue_items WHERE id=?", (queue_id,)).fetchone()
        state = row[0] if row else ""
        importing = connection.execute(
            "SELECT count(*) FROM queue_item_transitions "
            "WHERE queue_item_id=? AND to_state='importing'", (queue_id,)
        ).fetchone()[0]
        samples.write("%d %s %d\n" % (index, state, importing))
        samples.flush()
        if state == "imported":
            break
        time.sleep(0.005)
PY
SAMPLE_PID=$!
sleep 0.1

read_start=$(now_ms)
curl -sS -o "$TMP_DIR/queue-list.json" -w '%{http_code}' "$API_URL/api/v1/queue" >"$TMP_DIR/read-code.txt" 2>/dev/null &
READ_PID=$!
# Watchdog sampled while the read is still in flight.
D_WATCHDOG=$(activity_state "$WATCHDOG_SLUG" 2>/dev/null || printf 'unknown|unknown')
wait "$READ_PID" || fail durante "GET /api/v1/queue transport failed"
READ_PID=
read_code=$(cat "$TMP_DIR/read-code.txt")
[ "$read_code" = 200 ] || fail durante "GET /api/v1/queue answered $read_code"
read_ms=$(( $(now_ms) - read_start ))
wait "$SAMPLE_PID" 2>/dev/null || true
SAMPLE_PID=

IMPORTING_SAMPLES=$(awk '$2=="importing"{n++} END{print n+0}' "$SAMPLES")
FIRST_IMPORTING=$(awk '$2=="importing"{print $1; exit}' "$SAMPLES")
D_IMPORTING=$(awk 'NR==1{next} {n=$3} END{print n+0}' "$SAMPLES")
D_TRANSITIONS=$(api_sql "SELECT group_concat(from_state||'>'||to_state) FROM (SELECT from_state,to_state FROM queue_item_transitions WHERE queue_item_id='$QUEUE_ID' ORDER BY id);" 2>/dev/null)
D_MEDIA=$(hub_event_count media.imported download_id "$QUEUE_ID" "$BASELINE_EVENT_ID")
D_TICKS=$(hub_event_count torrent.watchdog.tick "*" "*" "$BASELINE_EVENT_ID")
printf 'DURANTE: read=%d ms, importing_samples=%s (first at sample %s), importer_events=%s, transitions=%s, watchdog=%s, watchdog_ticks=%s\n' \
	"$read_ms" "$IMPORTING_SAMPLES" "${FIRST_IMPORTING:--}" "$D_MEDIA" "$D_TRANSITIONS" "$D_WATCHDOG" "$D_TICKS"
[ "$IMPORTING_SAMPLES" -ge 1 ] || fail durante "never observed the row in 'importing' (samples: $(wc -l <"$SAMPLES"))"
[ "$D_IMPORTING" -ge 1 ] || fail durante "no published>importing transition recorded"
[ "$D_MEDIA" = 1 ] || fail durante "importer published $D_MEDIA media.imported events, expected 1"
case "$D_WATCHDOG" in paused\|*) ;; *) fail durante "watchdog not paused during the read: $D_WATCHDOG" ;; esac
[ "$D_TICKS" = "$A_TICKS" ] || fail durante "watchdog tick count changed $A_TICKS -> $D_TICKS (recovery came from the clock)"
ok "DURANTE (queue read $read_ms ms, $IMPORTING_SAMPLES live 'importing' samples, 1 import, watchdog still paused, ticks $A_TICKS->$D_TICKS)"

# --- P7: DEPOIS — imported, file, one event, no republish, no strike/swap --------
deadline=$((SECONDS + 60))
D_STATE=$(api_sql "SELECT state FROM queue_items WHERE id='$QUEUE_ID';" 2>/dev/null)
while [ "$SECONDS" -lt "$deadline" ] && [ "$D_STATE" != imported ]; do
	sleep 1
	D_STATE=$(api_sql "SELECT state FROM queue_items WHERE id='$QUEUE_ID';" 2>/dev/null)
done
[ "$D_STATE" = imported ] || fail depois "row is '$D_STATE' after the read"

IMPORTED_PATH=$(api_sql "SELECT path FROM episode_files WHERE queue_item_id='$QUEUE_ID' ORDER BY id DESC LIMIT 1;" 2>/dev/null)
[ -n "$IMPORTED_PATH" ] || fail depois "no episode_files row after import"
CONTAINER_LIBRARY=$(curl -fsS --max-time 5 "$API_URL/config" 2>/dev/null |
	python3 -c 'import json,sys; print(json.load(sys.stdin)["libraryPath"])' 2>/dev/null)
[ -n "$CONTAINER_LIBRARY" ] || fail depois "could not read libraryPath from /config"
# The DB stores the in-container path; the file is checked on the bind-mounted host path.
IMPORTED_HOST_PATH="$SANDBOX_LIBRARY${IMPORTED_PATH#"$CONTAINER_LIBRARY"}"
[ -f "$IMPORTED_HOST_PATH" ] || fail depois "library file missing at $IMPORTED_HOST_PATH (db path $IMPORTED_PATH)"
IMPORTED_BYTES=$(stat -c %s "$IMPORTED_HOST_PATH")

Z_MEDIA=$(hub_event_count media.imported download_id "$QUEUE_ID" "$BASELINE_EVENT_ID")
Z_COMPLETED=$(hub_event_count download.completed info_hash "$INFO_HASH" "$BASELINE_EVENT_ID")
Z_FILES=$(api_sql "SELECT count(*) FROM episode_files;" 2>/dev/null)
Z_IMPORTING=$(api_sql "SELECT count(*) FROM queue_item_transitions WHERE queue_item_id='$QUEUE_ID' AND to_state='importing';" 2>/dev/null)
Z_SWAP_ROWS=0
[ "$A_SWAPS" = 0 ] || Z_SWAP_ROWS=$(api_sql "SELECT count(*) FROM queue_item_swaps;" 2>/dev/null)
Z_ATTEMPTS=$(api_sql "SELECT attempts FROM queue_items WHERE id='$QUEUE_ID';" 2>/dev/null)
Z_WATCHDOG=$(activity_state "$WATCHDOG_SLUG")

# Second read: recovery must be a no-op (one import per episode, no republish).
second_code=$(curl -sS -o "$TMP_DIR/queue-list-2.json" -w '%{http_code}' "$API_URL/api/v1/queue" 2>/dev/null || true)
[ "$second_code" = 200 ] || fail depois "second GET /api/v1/queue answered $second_code"
sleep 2
Z2_MEDIA=$(hub_event_count media.imported download_id "$QUEUE_ID" "$BASELINE_EVENT_ID")
Z2_COMPLETED=$(hub_event_count download.completed info_hash "$INFO_HASH" "$BASELINE_EVENT_ID")
Z2_IMPORTING=$(api_sql "SELECT count(*) FROM queue_item_transitions WHERE queue_item_id='$QUEUE_ID' AND to_state='importing';" 2>/dev/null)
Z2_FILES=$(api_sql "SELECT count(*) FROM episode_files;" 2>/dev/null)

printf 'DEPOIS: state=%s file=%s (%s bytes, db=%s) media.imported=%s download.completed=%s importing=%s files=%s swaps=%s attempts=%s watchdog=%s\n' \
	"$D_STATE" "$IMPORTED_HOST_PATH" "$IMPORTED_BYTES" "$IMPORTED_PATH" "$Z_MEDIA" "$Z_COMPLETED" \
	"$Z_IMPORTING" "$Z_FILES" "$Z_SWAP_ROWS" "$Z_ATTEMPTS" "$Z_WATCHDOG"
printf 'SECOND READ: media.imported=%s download.completed=%s importing=%s files=%s\n' \
	"$Z2_MEDIA" "$Z2_COMPLETED" "$Z2_IMPORTING" "$Z2_FILES"
[ "$Z_MEDIA" = 1 ] || fail depois "$Z_MEDIA media.imported events, expected exactly one for the episode"
[ "$Z_COMPLETED" = "$A_COMPLETED" ] || fail depois "new download.completed event ($A_COMPLETED -> $Z_COMPLETED)"
[ "$Z_IMPORTING" = 1 ] || fail depois "$Z_IMPORTING importing transitions, expected 1"
[ "$Z_FILES" = "$((A_FILES + 1))" ] || fail depois "episode_files changed $A_FILES -> $Z_FILES, expected exactly one new row"
[ "$Z_SWAP_ROWS" = "$A_SWAP_ROWS" ] || fail depois "swap rows changed $A_SWAP_ROWS -> $Z_SWAP_ROWS"
[ "$Z_ATTEMPTS" = "$A_ATTEMPTS" ] || fail depois "attempts changed $A_ATTEMPTS -> $Z_ATTEMPTS (strike recorded)"
[ "$Z2_MEDIA" = "$Z_MEDIA" ] || fail depois "second read produced another media.imported ($Z_MEDIA -> $Z2_MEDIA)"
[ "$Z2_COMPLETED" = "$Z_COMPLETED" ] || fail depois "second read republished download.completed"
[ "$Z2_IMPORTING" = "$Z_IMPORTING" ] || fail depois "second read produced another import transition"
[ "$Z2_FILES" = "$Z_FILES" ] || fail depois "second read changed the library file count"
case "$Z_WATCHDOG" in paused\|*) ;; *) fail depois "watchdog left paused state: $Z_WATCHDOG" ;; esac
ok "DEPOIS (imported, file present, 1 media.imported, 0 new completion, 0 swap/strike, second read no-op)"

printf 'E2E: PASS (elapsed=%s, log=%s)\n' "$(elapsed)" "$LOG_FILE"
