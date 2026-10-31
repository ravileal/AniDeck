#!/usr/bin/env bash
# ============================================================================
# T8.1 — end-to-end proof of the anime-tracker sandbox.
#
# Boots (or validates) the isolated compose stack and walks one real release
# through every hop of the pipeline, asserting each one:
#
#   api series+release -> POST /api/v1/queue -> hub download.queued ->
#   transmission-add -> Transmission -> torrent-done hook -> hub
#   download.completed -> api importer -> library file -> media.imported -> web
#
# Read-mostly by design: it boots the stack and only touches the sandbox
# fixture (torrent, download file, queue rows). `--reset` wipes the sandbox
# state first; `--keep` leaves the fixture behind. It never touches prod ports
# or prod paths, and never deletes the library outside `--reset`.
#
# Every step prints `ok: <step>`; the first failure prints
# `E2E: FAIL <step> (<reason>)` and exits 1. Success prints `E2E: PASS`.
#
# Usage: bash scripts/e2e-sandbox.sh [--keep|--clean] [--reset]
# ============================================================================
set -euo pipefail

ORIGINAL_PWD=$PWD
MODE=clean
RESET=0

usage() {
	cat <<'EOF'
Usage: bash scripts/e2e-sandbox.sh [--keep|--clean] [--reset]

  --keep    leave the fixture torrent and its files for inspection
  --clean   (default) remove the fixture torrent and its download files; the library is kept
  --reset   wipe the sandbox state (compose down, infra/sandbox/data, downloads, library) and boot clean
EOF
}

for argument in "$@"; do
	case "$argument" in
	--keep) MODE=keep ;;
	--clean) MODE=clean ;;
	--reset) RESET=1 ;;
	-h | --help) usage; exit 0 ;;
	*) printf 'E2E: FAIL args (unknown argument: %s)\n' "$argument" >&2; usage >&2; exit 1 ;;
	esac
done

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(git -C "$ORIGINAL_PWD" rev-parse --show-toplevel 2>/dev/null ||
	git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null) ||
	{ printf 'E2E: FAIL root (not inside a git worktree)\n' >&2; exit 1; }
cd "$REPO_ROOT"

SANDBOX_DIR=${SANDBOX_DIR:-$REPO_ROOT/infra/sandbox}
case "$SANDBOX_DIR" in
/*) ;;
*) SANDBOX_DIR="$ORIGINAL_PWD/$SANDBOX_DIR" ;;
esac
ENV_FILE="$SANDBOX_DIR/.env"
COMPOSE_FILE="$SANDBOX_DIR/docker-compose.yml"
[ -f "$COMPOSE_FILE" ] || { printf 'E2E: FAIL config (missing %s)\n' "$COMPOSE_FILE" >&2; exit 1; }

COMPOSE=(docker compose -f "$COMPOSE_FILE")

ok() { printf 'ok: %s\n' "$*"; }
fail() {
	local step=$1
	shift
	printf 'E2E: FAIL %s (%s)\n' "$step" "$*" >&2
	exit 1
}

# Read one key from .env without sourcing it; same contract as scripts/sandbox-up.sh.
env_get() {
	local key=$1 fallback=$2 value=
	if [ -f "$ENV_FILE" ]; then
		value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
	fi
	printf '%s' "${value:-$fallback}"
}

# A bind address is only useful for URLs when it is a concrete local address.
url_host() { [ "$1" = "0.0.0.0" ] && printf '127.0.0.1' || printf '%s' "$1"; }

HUB_PORT=$(env_get HUB_PORT 8495)
HUB_BIND=$(env_get HUB_BIND 127.0.0.1)
TRANSMISSION_RPC_PORT=$(env_get TRANSMISSION_RPC_PORT 8491)
API_PORT=$(env_get API_PORT 8481)
API_BIND=$(env_get API_BIND 127.0.0.1)
EXECUTOR_IMAGE=$(env_get HUB_EXECUTOR_IMAGE hub-executor:local)
SANDBOX_DOWNLOADS=$(env_get SANDBOX_DOWNLOADS /mnt/hdd_storage/anime-tracker-sandbox/downloads)
SANDBOX_LIBRARY=$(env_get SANDBOX_LIBRARY /mnt/hdd_storage/anime-tracker-sandbox/animes)

HUB_URL="http://$(url_host "$HUB_BIND"):$HUB_PORT"
API_URL="http://$(url_host "$API_BIND"):$API_PORT"

# --- fixture identity: stable across runs on purpose (idempotency proof) -----------------
ANILIST_ID=101573 # Yagate Kimi ni Naru (real AniList id, verified against graphql.anilist.co)
FIXTURE_NAME='[E2E] Yagate Kimi ni Naru - S01E01 (1080p) [E2E0001].mkv'
RELEASE_GUID='e2e:t8.1:fixture'
RELEASE_TITLE="$FIXTURE_NAME"
RELEASE_SIZE=65536
TRACKER_URL="http://127.0.0.1:$TRANSMISSION_RPC_PORT/announce"
FIXTURE_HOST_FILE="$SANDBOX_DOWNLOADS/anime/$FIXTURE_NAME"
FIXTURE_CONTAINER_FILE="/downloads/anime/$FIXTURE_NAME"
TORRENT_CONTAINER_FILE=/tmp/anime-tracker-t81-fixture.torrent

HUB_DB="$SANDBOX_DIR/data/hub/event-hub.db"
API_DB="$SANDBOX_DIR/data/api/anime-tracker.db"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/anime-tracker-e2e.XXXXXX")
cleanup_tmp() { rm -rf "$TMP_DIR"; }
trap cleanup_tmp EXIT

command -v docker >/dev/null || fail bootstrap "docker is not installed"
command -v curl >/dev/null || fail bootstrap "curl is not installed"
command -v python3 >/dev/null || fail bootstrap "python3 is not installed"
command -v sqlite3 >/dev/null || fail bootstrap "sqlite3 is not installed"

compose_service_id() { "${COMPOSE[@]}" ps -q "$1" 2>/dev/null | head -n 1; }

ensure_api_image() {
	if docker image inspect anime-tracker-api:local >/dev/null 2>&1; then
		return 0
	fi
	printf '[e2e] building anime-tracker-api:local (first run)\n'
	"${COMPOSE[@]}" build api
}

# JSON helper: one field of a JSON object read from stdin (python3 is the only parser used here).
json_get() {
	python3 -c 'import json, sys
data = json.load(sys.stdin)
for key in sys.argv[1].split("."):
    data = data[key]
print(data)' "$1"
}

# Number of rows in a JSON array read from stdin (the queue endpoints answer arrays).
queue_len() {
	python3 -c 'import json, sys; print(len(json.load(sys.stdin)))'
}

# --- reset --------------------------------------------------------------------------
if [ "$RESET" -eq 1 ]; then
	printf '[e2e] --reset: stopping the stack and wiping sandbox state\n'
	"${COMPOSE[@]}" down --remove-orphans >/dev/null 2>&1 || true
	# The hub runs as root, so its SQLite/backup files are not removable by this user; the
	# wipe goes through a throwaway container. The directories themselves stay (owned by the
	# host user) so the next boot can write into them.
	mkdir -p "$SANDBOX_DIR/data" "$SANDBOX_DOWNLOADS" "$SANDBOX_LIBRARY"
	docker run --rm \
		-v "$SANDBOX_DIR/data:/sandbox-data" \
		-v "$SANDBOX_DOWNLOADS:/sandbox-downloads" \
		-v "$SANDBOX_LIBRARY:/sandbox-library" \
		node:26-slim sh -c '
			for dir in /sandbox-data /sandbox-downloads /sandbox-library; do
				find "$dir" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
			done
		' >/dev/null || fail reset "could not wipe the sandbox state"
fi

# --- boot ---------------------------------------------------------------------------
ensure_api_image
bash "$REPO_ROOT/scripts/sandbox-up.sh" >"$TMP_DIR/sandbox-up.log" 2>&1 ||
	{
		cat "$TMP_DIR/sandbox-up.log" >&2
		fail boot "scripts/sandbox-up.sh failed"
	}
[ -f "$ENV_FILE" ] || fail boot "scripts/sandbox-up.sh did not create $ENV_FILE"
COMPOSE+=(--env-file "$ENV_FILE")

TRANSMISSION_ID=$(compose_service_id transmission)
API_ID=$(compose_service_id api)
HUB_ID=$(compose_service_id hub)
[ -n "$TRANSMISSION_ID" ] || fail boot "the transmission service is not running"
[ -n "$API_ID" ] || fail boot "the api service is not running"
[ -n "$HUB_ID" ] || fail boot "the hub service is not running"
TRANSMISSION_CONTAINER=$TRANSMISSION_ID

# --- 1. ports and health -------------------------------------------------------------
for port in "$HUB_PORT" "$TRANSMISSION_RPC_PORT" "$API_PORT"; do
	ss -ltn 2>/dev/null | grep ":$port " >/dev/null || fail ports "nothing is listening on 127.0.0.1:$port"
done

deadline=$((SECONDS + 90))
while :; do
	unhealthy=
	for id in "$HUB_ID" "$TRANSMISSION_ID" "$API_ID"; do
		status=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || printf 'missing')
		[ "$status" = healthy ] || unhealthy="$unhealthy $id:$status"
	done
	[ -z "$unhealthy" ] && break
	if [ "$SECONDS" -ge "$deadline" ]; then
		"${COMPOSE[@]}" ps >&2 || true
		fail ports "services not healthy:$unhealthy"
	fi
	sleep 2
done
ok "ports (hub $HUB_PORT, transmission $TRANSMISSION_RPC_PORT, api $API_PORT listening; compose healthy)"

# --- 2. hub routes ------------------------------------------------------------------
curl -fsS --max-time 5 "$HUB_URL/health" >/dev/null || fail hub "/health did not answer 200"
curl -fsS --max-time 5 "$HUB_URL/topics" >"$TMP_DIR/topics.json" || fail hub "/topics did not answer"
python3 - "$TMP_DIR/topics.json" <<'PY' || fail hub "/topics is missing download.queued or download.completed"
import json, sys
names = {topic.get("name") for topic in json.load(open(sys.argv[1]))}
required = {"download.queued", "download.completed"}
missing = required - names
if missing:
    print("missing topics: " + ", ".join(sorted(missing)), file=sys.stderr)
    sys.exit(1)
PY
ok "hub (/health 200, /topics has download.queued + download.completed)"

# --- 3. executor image --------------------------------------------------------------
docker image inspect "$EXECUTOR_IMAGE" >/dev/null 2>&1 ||
	fail executor "image $EXECUTOR_IMAGE does not exist (media-stack T5.1 builds it)"
commands=$(docker run --rm --entrypoint python3 "$EXECUTOR_IMAGE" /runner.py __e2e_list__ 2>&1 || true)
printf '%s\n' "$commands" | grep 'transmission-add' >/dev/null ||
	fail executor "$EXECUTOR_IMAGE does not list transmission-add"
ok "executor ($EXECUTOR_IMAGE lists transmission-add)"

# --- 4. local fixture torrent -------------------------------------------------------
mkdir -p "$SANDBOX_DOWNLOADS/anime"
if [ ! -f "$FIXTURE_HOST_FILE" ] || [ "$(stat -c %s "$FIXTURE_HOST_FILE" 2>/dev/null || printf 0)" != "$RELEASE_SIZE" ]; then
	head -c "$RELEASE_SIZE" /dev/zero >"$FIXTURE_HOST_FILE"
fi

docker exec "$TRANSMISSION_CONTAINER" transmission-create \
	-o "$TORRENT_CONTAINER_FILE" -t "$TRACKER_URL" "$FIXTURE_CONTAINER_FILE" >/dev/null ||
	fail fixture "transmission-create failed"
INFO_HASH=$(docker exec "$TRANSMISSION_CONTAINER" transmission-show "$TORRENT_CONTAINER_FILE" |
	sed -n 's/^ *Hash v1: *//p' | tr -d '\r')
INFO_HASH=${INFO_HASH%%$'\n'*}
[[ "$INFO_HASH" =~ ^[0-9a-fA-F]{40}$ ]] || fail fixture "could not read the torrent infohash"
ok "fixture (64 KiB torrent $INFO_HASH, tracker $TRACKER_URL)"

# Any torrent from a previous run is removed (data kept) so this run produces a real
# incomplete -> complete transition and a fresh torrent-done event.
docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH" -r >/dev/null 2>&1 || true

# --- 5. seed series + release -------------------------------------------------------
series_code=$(curl -sS -o "$TMP_DIR/series.json" -w '%{http_code}' \
	-X POST "$API_URL/api/v1/series" -H 'content-type: application/json' \
	-d "{\"anilistId\":$ANILIST_ID}")
case "$series_code" in
201 | 409) ;;
*) fail seed "POST /api/v1/series answered $series_code: $(head -c 300 "$TMP_DIR/series.json")" ;;
esac

curl -fsS "$API_URL/api/v1/series" >"$TMP_DIR/library.json" || fail seed "GET /api/v1/series failed"
SERIES_ID=$(python3 - "$TMP_DIR/library.json" "$ANILIST_ID" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
match = [row for row in rows if int(row.get("anilistId", 0)) == int(sys.argv[2])]
if not match:
    sys.exit(1)
print(match[0]["id"])
PY
) || fail seed "the series is not in /api/v1/series after POST"
ROMAJI=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print([r for r in d if r["id"]==int(sys.argv[2])][0]["titleRomaji"])' \
	"$TMP_DIR/library.json" "$SERIES_ID")

# Release row: the api has no release-create endpoint (releases come from indexer search),
# so the sandbox seeds it through the sqlite CLI. GUID-keyed and updated in place, so a
# second run never creates a duplicate.
sqlite3 "$API_DB" <<SQL || fail seed "could not seed the release row"
.bail on
.timeout 5000
INSERT INTO releases (series_id, indexer, title, guid, info_hash, size, seeders, category, parsed, score, verdict, rejected_reason, reasons, fetched_at)
SELECT $SERIES_ID, 'nyaa', '$RELEASE_TITLE', '$RELEASE_GUID', lower('$INFO_HASH'), $RELEASE_SIZE, 5, '1_2',
       '{"season":1,"episodes":[1],"resolution":"1080p","group":"E2E"}', 90, 'accepted', NULL, '[]',
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE NOT EXISTS (SELECT 1 FROM releases WHERE guid = '$RELEASE_GUID');
UPDATE releases
   SET series_id = $SERIES_ID, title = '$RELEASE_TITLE', info_hash = lower('$INFO_HASH'),
       size = $RELEASE_SIZE, seeders = 5, verdict = 'accepted', rejected_reason = NULL
 WHERE guid = '$RELEASE_GUID';
DELETE FROM blocklist WHERE info_hash = lower('$INFO_HASH');
SQL
RELEASE_ID=$(sqlite3 "$API_DB" "SELECT id FROM releases WHERE guid = '$RELEASE_GUID';")
[[ "$RELEASE_ID" =~ ^[0-9]+$ ]] || fail seed "the seeded release row has no id"
ok "seed (series $SERIES_ID \"$ROMAJI\", release $RELEASE_ID guid $RELEASE_GUID)"

# --- 6. queue -> download.queued -> transmission-add -------------------------------
# A previous interrupted run can leave an active row for this release; cancelling it keeps
# this run's POST a fresh 202 instead of an idempotent 200.
curl -fsS "$API_URL/api/v1/queue" >"$TMP_DIR/queue.json" || fail queue "GET /api/v1/queue failed"
for stale in $(python3 - "$TMP_DIR/queue.json" "$RELEASE_ID" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
for row in rows:
    if row.get("releaseId") == int(sys.argv[2]) and row.get("state") in {"queued", "published", "downloading"}:
        print(row["id"])
PY
); do
	curl -sS -X POST "$API_URL/api/v1/queue/$stale/cancel" >/dev/null ||
		fail queue "could not cancel the stale queue item $stale"
done

BASELINE_EVENT_ID=$(python3 - "$HUB_DB" <<'PY'
import sqlite3, sys
connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
print(connection.execute("SELECT coalesce(max(id), 0) FROM events").fetchone()[0])
PY
)

queue_code=$(curl -sS -o "$TMP_DIR/grab.json" -w '%{http_code}' \
	-X POST "$API_URL/api/v1/queue" -H 'content-type: application/json' \
	-d "{\"releaseId\":$RELEASE_ID}")
[ "$queue_code" = 202 ] ||
	fail queue "POST /api/v1/queue answered $queue_code (expected 202): $(head -c 300 "$TMP_DIR/grab.json")"

QUEUE_ID=$(json_get id <"$TMP_DIR/grab.json")
QUEUED_EVENT_ID=$(python3 - "$TMP_DIR/grab.json" <<'PY'
import json, sys
item = json.load(open(sys.argv[1]))
ids = [t["eventId"] for t in item.get("transitions", [])
       if t.get("from") == "queued" and t.get("to") == "published" and t.get("eventId")]
if not ids:
    sys.exit(1)
print(ids[0])
PY
) || fail queue "the grab did not record a download.queued event id"

deadline=$((SECONDS + 90))
delivery=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$HUB_URL/deliveries?topic=download.queued" >"$TMP_DIR/deliveries.json" 2>/dev/null || true
	delivery=$(python3 - "$TMP_DIR/deliveries.json" "$QUEUED_EVENT_ID" <<'PY' 2>/dev/null || true
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
for row in rows:
    if row.get("event_id") == int(sys.argv[2]) and row.get("subscriber") == "transmission-add":
        if row.get("status") == "delivered" and row.get("exit_code") == 0 and not row.get("last_error"):
            print("delivered")
            break
PY
)
	[ -n "$delivery" ] && break
	sleep 2
done
[ -n "$delivery" ] ||
	fail queue "the hub did not deliver download.queued event $QUEUED_EVENT_ID to transmission-add with 200/exit 0"

deadline=$((SECONDS + 60))
while ! docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 \
	-t "$INFO_HASH" -i 2>/dev/null | grep -F "Hash: $INFO_HASH" >/dev/null; do
	[ "$SECONDS" -ge "$deadline" ] &&
		fail queue "torrent-get does not find $INFO_HASH in Transmission"
	sleep 1
done
ok "queue (202 queue item $QUEUE_ID, transmission-add delivered event $QUEUED_EVENT_ID, torrent $INFO_HASH present)"

# --- 7. real completion (local data + verify, done hook fires) ----------------------
# The hub added the magnet first (title == infohash, no metainfo). Re-adding the same
# infohash as a .torrent over the data already on disk lets Transmission verify it to
# 100% and fire script-torrent-done for real -- no peer, no external tracker.
docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH" -r >/dev/null 2>&1 || true
sleep 1
docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 \
	-a "$TORRENT_CONTAINER_FILE" -w /downloads/anime >/dev/null 2>&1 ||
	fail completion "transmission-remote could not add the fixture torrent"

deadline=$((SECONDS + 90))
completed=
while [ "$SECONDS" -lt "$deadline" ]; do
	if docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 \
		-t "$INFO_HASH" -i 2>/dev/null | grep -F 'Percent Done: 100%' >/dev/null; then
		completed=yes
		break
	fi
	sleep 2
done
[ -n "$completed" ] || fail completion "the torrent did not reach 100% within 90s"

# The hub event is the proof that the transmission hook ran: only on-torrent-done.sh
# POSTs this payload, and the hub stores it on the download.completed topic.
deadline=$((SECONDS + 90))
COMPLETED_EVENT_ID=
while [ "$SECONDS" -lt "$deadline" ]; do
	COMPLETED_EVENT_ID=$(python3 - "$HUB_DB" "$BASELINE_EVENT_ID" "$INFO_HASH" <<'PY' 2>/dev/null || true
import json, sqlite3, sys
connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
rows = connection.execute(
    "SELECT e.id, e.payload FROM events e JOIN topics t ON t.id = e.topic_id "
    "WHERE t.name = 'download.completed' AND e.id > ? ORDER BY e.id",
    (int(sys.argv[2]),),
).fetchall()
for event_id, payload in rows:
    try:
        data = json.loads(payload)
    except Exception:
        continue
    if str(data.get("info_hash", "")).lower() == sys.argv[3].lower():
        print(event_id)
        break
PY
)
	[ -n "$COMPLETED_EVENT_ID" ] && break
	sleep 2
done
[ -n "$COMPLETED_EVENT_ID" ] ||
	fail completion "the hub did not receive download.completed for $INFO_HASH (done hook did not fire)"
ok "completion (torrent 100%, done hook stored download.completed event $COMPLETED_EVENT_ID)"

# --- 8. import ----------------------------------------------------------------------
deadline=$((SECONDS + 90))
state=
while [ "$SECONDS" -lt "$deadline" ]; do
	state=$(curl -fsS "$API_URL/api/v1/queue/$QUEUE_ID" 2>/dev/null | json_get state 2>/dev/null || true)
	[ "$state" = imported ] && break
	[ "$state" = failed ] &&
		fail import "queue item $QUEUE_ID failed: $(curl -fsS "$API_URL/api/v1/queue/$QUEUE_ID")"
	sleep 2
done
[ "$state" = imported ] || fail import "queue item $QUEUE_ID is still '$state' after 90s"

deadline=$((SECONDS + 30))
delivered=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$HUB_URL/deliveries?topic=download.completed" >"$TMP_DIR/completed-deliveries.json" ||
		fail import "GET /deliveries?topic=download.completed failed"
	delivered=$(python3 - "$TMP_DIR/completed-deliveries.json" "$COMPLETED_EVENT_ID" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
ok = any(row.get("event_id") == int(sys.argv[2]) and row.get("status") == "delivered" and not row.get("last_error")
         for row in rows)
print("yes" if ok else "")
PY
)
	[ "$delivered" = yes ] && break
	sleep 1
done
[ "$delivered" = yes ] ||
	fail import "the api webhook delivery for download.completed event $COMPLETED_EVENT_ID is not 200/delivered"

curl -fsS "$API_URL/api/v1/series/$SERIES_ID/episodes?season=1" >"$TMP_DIR/episodes.json" ||
	fail import "GET /api/v1/series/$SERIES_ID/episodes failed"
curl -fsS "$API_URL/config" >"$TMP_DIR/config.json" || fail import "GET /config failed"
CONTAINER_LIBRARY=$(json_get libraryPath <"$TMP_DIR/config.json")
EXPECTED_REL=$(python3 - "$SERIES_ID" "$ROMAJI" "$TMP_DIR/episodes.json" <<'PY'
import json, re, sys
series_id, romaji, episodes_file = sys.argv[1:4]
episodes = json.load(open(episodes_file))
episode = next((row for row in episodes if int(row.get("number", 0)) == 1), None)
if episode is None:
    sys.exit(1)
clean = lambda value: re.sub(r'[/\\:*?"<>|]', '-', re.sub(r'\s+', ' ', value or '')).strip()
title = clean(episode.get("title") or '') or "Episode 1"
series = clean(romaji)
print(f"{series}/{series} - S01E01 - {title}.mkv")
PY
) || fail import "episode 1 is missing from the series"
EXPECTED_PATH="$SANDBOX_LIBRARY/$EXPECTED_REL"
CONTAINER_PATH="${CONTAINER_LIBRARY%/}/$EXPECTED_REL"
[ -f "$EXPECTED_PATH" ] || fail import "the imported file does not exist at $EXPECTED_PATH"

SOURCE_SHA=$(sha256sum "$FIXTURE_HOST_FILE" | cut -d' ' -f1)
TARGET_SHA=$(sha256sum "$EXPECTED_PATH" | cut -d' ' -f1)
[ "$SOURCE_SHA" = "$TARGET_SHA" ] ||
	fail import "sha256 mismatch (source $SOURCE_SHA, imported $TARGET_SHA)"

row_count=$(sqlite3 "$API_DB" "SELECT count(*) FROM episode_files WHERE path = '$CONTAINER_PATH';")
[ "$row_count" = 1 ] ||
	fail import "expected exactly one episode_files row for $CONTAINER_PATH, found $row_count"

imported_event=$(python3 - "$HUB_DB" "$BASELINE_EVENT_ID" "$QUEUE_ID" "$CONTAINER_PATH" <<'PY'
import json, sqlite3, sys
connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
rows = connection.execute(
    "SELECT e.id, e.payload FROM events e JOIN topics t ON t.id = e.topic_id "
    "WHERE t.name = 'media.imported' AND e.id > ? ORDER BY e.id",
    (int(sys.argv[2]),),
).fetchall()
for event_id, payload in rows:
    try:
        data = json.loads(payload)
    except Exception:
        continue
    if data.get("download_id") == sys.argv[3] and data.get("path") == sys.argv[4]:
        print(event_id)
        break
PY
)
[ -n "$imported_event" ] ||
	fail import "the hub has no media.imported event for download $QUEUE_ID"
ok "import (queue $QUEUE_ID imported, $EXPECTED_PATH sha256 ${SOURCE_SHA:0:12}…, media.imported event $imported_event accepted)"

# --- 9. web -------------------------------------------------------------------------
WEB_HTML="$TMP_DIR/index.html"
curl -fsS "$API_URL/" >"$WEB_HTML" || fail web "GET / did not answer 200"
grep -q 'id="root"' "$WEB_HTML" || fail web "GET / is not the app shell"
curl -fsS "$API_URL/library" >/dev/null || fail web "GET /library (SPA fallback) did not answer 200"
curl -fsS "$API_URL/api/v1/series" >"$TMP_DIR/series-web.json" || fail web "the library API failed"
grep -qF "$ROMAJI" "$TMP_DIR/series-web.json" ||
	fail web "the library page payload does not contain the series row \"$ROMAJI\""
ok "web (GET / 200 with the app shell, /library 200, library payload contains \"$ROMAJI\")"

# --- 10. scheduled airing scan -------------------------------------------------------
# The clock lives in the hub: the `airing-scan` activity publishes `airing.scan` on an interval
# and the api consumes it as an ordinary webhook subscriber. Running the activity by hand proves
# both halves of the wiring without waiting 30 minutes.
curl -fsS --max-time 5 "$HUB_URL/activities" >"$TMP_DIR/activities.json" 2>/dev/null ||
	fail airing "/activities did not answer (hub without the activities route?)"
python3 - "$TMP_DIR/activities.json" <<'PY' || fail airing "airing activity missing from the topology"
import json, sys
payload = json.load(open(sys.argv[1]))
activities = payload.get("activities") if isinstance(payload, dict) else payload
matches = [a for a in (activities or []) if a.get("slug") == "airing-scan"]
if len(matches) != 1:
    print(f"expected exactly one airing-scan activity, found {len(matches)}", file=sys.stderr)
    sys.exit(1)
activity = matches[0]
schedule = activity.get("schedule") or {}
if schedule.get("kind") != "interval" or schedule.get("interval_minutes") != 30:
    print(f"airing-scan schedule is {schedule}, expected interval 30", file=sys.stderr)
    sys.exit(1)
if activity.get("action") != "publish_event" or activity.get("topic") != "airing.scan":
    print(f"airing-scan publishes {activity.get('action')} to {activity.get('topic')}", file=sys.stderr)
    sys.exit(1)
PY

run_code=$(curl -sS -o "$TMP_DIR/airing-run.json" -w '%{http_code}' \
	-X POST "$HUB_URL/activities/airing-scan/run")
[ "$run_code" = 202 ] ||
	fail airing "POST /activities/airing-scan/run answered $run_code (expected 202): $(head -c 300 "$TMP_DIR/airing-run.json")"
AIRING_EVENT_ID=$(json_get event_id <"$TMP_DIR/airing-run.json")
[[ "$AIRING_EVENT_ID" =~ ^[0-9]+$ ]] || fail airing "the run recorded no event id"

# Delivery states are the hub's own: pending/delivering/temporary_failure are in flight,
# delivered is the success terminal and permanent_failure the failure one.
deadline=$((SECONDS + 30))
airing_state=
airing_delivery=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$HUB_URL/deliveries?topic=airing.scan&limite=20" >"$TMP_DIR/airing-deliveries.json" 2>/dev/null || true
	airing_delivery=$(python3 - "$TMP_DIR/airing-deliveries.json" "$AIRING_EVENT_ID" <<'PY' 2>/dev/null || true
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
for row in rows:
    if row.get("event_id") != int(sys.argv[2]) or row.get("subscriber") != "anime-tracker-airing":
        continue
    print(f"{row.get('id')}|{row.get('status')}|{row.get('attempts')}|{row.get('output') or ''}|{row.get('last_error') or ''}")
    break
PY
)
	case "$airing_delivery" in
	'') ;;
	*'|pending|'* | *'|delivering|'* | *'|temporary_failure|'*) ;;
	*'|delivered|'*)
		airing_state=delivered
		break
		;;
	*)
		IFS='|' read -r airing_last_id airing_last_state _ _ airing_last_error <<<"$airing_delivery"
		fail airing "the airing.scan delivery $airing_last_id ended $airing_last_state (event $AIRING_EVENT_ID): ${airing_last_error:-no error recorded}"
		;;
	esac
	sleep 1
done
if [ "$airing_state" != delivered ]; then
	IFS='|' read -r airing_last_id airing_last_state airing_last_attempts _ airing_last_error <<<"${airing_delivery:-|unknown||}"
	fail airing "the airing.scan delivery ${airing_last_id:-?} for event $AIRING_EVENT_ID is still '${airing_last_state:-unknown}' after ${airing_last_attempts:-0} attempt(s) and 30s: ${airing_last_error:-no error recorded}"
fi

IFS='|' read -r AIRING_DELIVERY_ID _ AIRING_ATTEMPTS AIRING_OUTPUT AIRING_ERROR <<<"$airing_delivery"
# A webhook delivery keeps no response body in /deliveries (`output` is command-only in
# 1.4.0); the api's answer is recorded as the attempt's HTTP status, so that is what the
# evidence line quotes.
AIRING_HTTP=$(sqlite3 "file:$HUB_DB?mode=ro" \
	"SELECT coalesce(status_http, 0) FROM attempts WHERE delivery_id = $AIRING_DELIVERY_ID ORDER BY attempt_number DESC LIMIT 1;" 2>/dev/null || true)
AIRING_FRAGMENT=${AIRING_OUTPUT:-http ${AIRING_HTTP:-0}}
ok "airing (activity airing-scan every 30 min, run event $AIRING_EVENT_ID 202, delivery $AIRING_DELIVERY_ID anime-tracker-airing delivered in $AIRING_ATTEMPTS attempt(s), api $AIRING_FRAGMENT)"

# --- 11. scheduled auto-download (T10.5) ---------------------------------------------
# The activity does not only refresh: a due episode of a monitored series with auto_download on is
# queued by the scan itself, through the same GrabService as the button. The fixture is local end to
# end: a second torrent over a file already on disk, an accepted release row seeded by SQL, and the
# fixture series pinned to RELEASING with episode 2 aired and every later episode dateless, so the
# refreshed FINISHED state cannot make E03+ due and no indexer is ever asked.
FIXTURE_E02_NAME='[E2E] Yagate Kimi ni Naru - S01E02 (1080p) [E2E0002].mkv'
E02_GUID='e2e:t10.5:fixture-e02'
E02_HOST_FILE="$SANDBOX_DOWNLOADS/anime/$FIXTURE_E02_NAME"
E02_CONTAINER_FILE="/downloads/anime/$FIXTURE_E02_NAME"
E02_TORRENT_CONTAINER_FILE=/tmp/anime-tracker-t105-fixture-e02.torrent

if [ ! -f "$E02_HOST_FILE" ] || [ "$(stat -c %s "$E02_HOST_FILE" 2>/dev/null || printf 0)" != "$RELEASE_SIZE" ]; then
	head -c "$RELEASE_SIZE" /dev/zero >"$E02_HOST_FILE"
fi

docker exec "$TRANSMISSION_CONTAINER" transmission-create \
	-o "$E02_TORRENT_CONTAINER_FILE" -t "$TRACKER_URL" "$E02_CONTAINER_FILE" >/dev/null ||
	fail auto-download "transmission-create failed for the E02 fixture"
INFO_HASH_E02=$(docker exec "$TRANSMISSION_CONTAINER" transmission-show "$E02_TORRENT_CONTAINER_FILE" |
	sed -n 's/^ *Hash v1: *//p' | tr -d '\r')
INFO_HASH_E02=${INFO_HASH_E02%%$'\n'*}
[[ "$INFO_HASH_E02" =~ ^[0-9a-fA-F]{40}$ ]] || fail auto-download "could not read the E02 torrent infohash"
# Any torrent from a previous run is removed (data kept) so this run starts from a clean client.
docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH_E02" -r >/dev/null 2>&1 || true

sqlite3 "$API_DB" <<SQL || fail auto-download "could not seed the E02 release row"
.bail on
.timeout 5000
INSERT INTO releases (series_id, indexer, title, guid, info_hash, size, seeders, category, parsed, score, verdict, rejected_reason, reasons, fetched_at)
SELECT $SERIES_ID, 'nyaa', '$FIXTURE_E02_NAME', '$E02_GUID', lower('$INFO_HASH_E02'), $RELEASE_SIZE, 5, '1_2',
       '{"season":1,"episodes":[2],"resolution":"1080p","group":"E2E"}', 90, 'accepted', NULL, '[]',
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE NOT EXISTS (SELECT 1 FROM releases WHERE guid = '$E02_GUID');
UPDATE releases
   SET series_id = $SERIES_ID, title = '$FIXTURE_E02_NAME', info_hash = lower('$INFO_HASH_E02'),
       size = $RELEASE_SIZE, seeders = 5, verdict = 'accepted', rejected_reason = NULL
 WHERE guid = '$E02_GUID';
DELETE FROM blocklist WHERE info_hash = lower('$INFO_HASH_E02');
SQL
E02_RELEASE_ID=$(sqlite3 "$API_DB" "SELECT id FROM releases WHERE guid = '$E02_GUID';")
[[ "$E02_RELEASE_ID" =~ ^[0-9]+$ ]] || fail auto-download "the seeded E02 release row has no id"

# Re-run discipline: a previous run left the E02 queue row imported, so remove it and mark episode 2
# without a file again; the imported library file is reused by the importer (identical target).
sqlite3 "$API_DB" <<SQL || fail auto-download "could not reset the E02 fixture state"
.bail on
.timeout 5000
DELETE FROM queue_item_transitions WHERE queue_item_id IN (SELECT id FROM queue_items WHERE release_id = $E02_RELEASE_ID);
DELETE FROM queue_items WHERE release_id = $E02_RELEASE_ID;
DELETE FROM episode_files WHERE episode_id IN (SELECT id FROM episodes WHERE series_id = $SERIES_ID AND number = 2);
UPDATE episodes
   SET has_file = 0, air_date = strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours')
 WHERE series_id = $SERIES_ID AND number = 2;
UPDATE episodes SET air_date = NULL WHERE series_id = $SERIES_ID AND number > 2;
UPDATE series
   SET airing_status = 'RELEASING', next_episode_number = 3,
       next_episode_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour'),
       monitored = 1, auto_download = 1
 WHERE id = $SERIES_ID;
SQL

AUTO_QUEUE_BEFORE=$(curl -fsS "$API_URL/api/v1/queue" | queue_len) ||
	fail auto-download "GET /api/v1/queue failed before the run"
run_code=$(curl -sS -o "$TMP_DIR/auto-run.json" -w '%{http_code}' \
	-X POST "$HUB_URL/activities/airing-scan/run")
[ "$run_code" = 202 ] ||
	fail auto-download "POST /activities/airing-scan/run answered $run_code (expected 202): $(head -c 300 "$TMP_DIR/auto-run.json")"
AUTO_EVENT_ID=$(json_get event_id <"$TMP_DIR/auto-run.json")
[[ "$AUTO_EVENT_ID" =~ ^[0-9]+$ ]] || fail auto-download "the run recorded no event id"

deadline=$((SECONDS + 120))
AUTO_QUEUE_ID=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$API_URL/api/v1/queue" >"$TMP_DIR/auto-queue.json" 2>/dev/null || true
	AUTO_QUEUE_ID=$(python3 - "$TMP_DIR/auto-queue.json" "$E02_RELEASE_ID" <<'PY' 2>/dev/null || true
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
for row in rows:
    if row.get("releaseId") == int(sys.argv[2]):
        print(row["id"])
        break
PY
)
	[ -n "$AUTO_QUEUE_ID" ] && break
	sleep 2
done
[ -n "$AUTO_QUEUE_ID" ] ||
	fail auto-download "the activity run $AUTO_EVENT_ID queued no queue row for release $E02_RELEASE_ID within 120s"

curl -fsS "$API_URL/api/v1/queue/$AUTO_QUEUE_ID" >"$TMP_DIR/auto-item.json" ||
	fail auto-download "GET /api/v1/queue/$AUTO_QUEUE_ID failed"
AUTO_QUEUED_EVENT=$(python3 - "$TMP_DIR/auto-item.json" <<'PY'
import json, sys
item = json.load(open(sys.argv[1]))
ids = [t["eventId"] for t in item.get("transitions", [])
       if t.get("from") == "queued" and t.get("to") == "published" and t.get("eventId")]
if not ids:
    sys.exit(1)
print(ids[0])
PY
) || fail auto-download "queue item $AUTO_QUEUE_ID has no queued -> published transition carrying a download.queued event id ($(head -c 300 "$TMP_DIR/auto-item.json"))"

deadline=$((SECONDS + 90))
auto_delivery=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$HUB_URL/deliveries?topic=download.queued" >"$TMP_DIR/auto-deliveries.json" 2>/dev/null || true
	auto_delivery=$(python3 - "$TMP_DIR/auto-deliveries.json" "$AUTO_QUEUED_EVENT" <<'PY' 2>/dev/null || true
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
for row in rows:
    if row.get("event_id") == int(sys.argv[2]) and row.get("subscriber") == "transmission-add":
        if row.get("status") == "delivered" and row.get("exit_code") == 0 and not row.get("last_error"):
            print("delivered")
            break
PY
)
	[ -n "$auto_delivery" ] && break
	sleep 2
done
[ -n "$auto_delivery" ] ||
	fail auto-download "the hub did not deliver download.queued event $AUTO_QUEUED_EVENT (queue item $AUTO_QUEUE_ID) to transmission-add with exit 0"

deadline=$((SECONDS + 60))
while ! docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 \
	-t "$INFO_HASH_E02" -i 2>/dev/null | grep -F "Hash: $INFO_HASH_E02" >/dev/null; do
	[ "$SECONDS" -ge "$deadline" ] &&
		fail auto-download "torrent-get does not find $INFO_HASH_E02 in Transmission (queue item $AUTO_QUEUE_ID)"
	sleep 1
done

# The same trick as step 7: re-adding the infohash as a .torrent over the data already on disk lets
# Transmission verify it to 100% and fire the done hook, so download.completed reaches the importer.
docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH_E02" -r >/dev/null 2>&1 || true
sleep 1
docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 \
	-a "$E02_TORRENT_CONTAINER_FILE" -w /downloads/anime >/dev/null 2>&1 ||
	fail auto-download "transmission-remote could not add the E02 fixture torrent"

deadline=$((SECONDS + 90))
e02_completed=
while [ "$SECONDS" -lt "$deadline" ]; do
	if docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 \
		-t "$INFO_HASH_E02" -i 2>/dev/null | grep -F 'Percent Done: 100%' >/dev/null; then
		e02_completed=yes
		break
	fi
	sleep 2
done
[ -n "$e02_completed" ] || fail auto-download "the E02 torrent did not reach 100% within 90s"

deadline=$((SECONDS + 120))
auto_state=
while [ "$SECONDS" -lt "$deadline" ]; do
	auto_state=$(curl -fsS "$API_URL/api/v1/queue/$AUTO_QUEUE_ID" 2>/dev/null | json_get state 2>/dev/null || true)
	[ "$auto_state" = imported ] && break
	[ "$auto_state" = failed ] &&
		fail auto-download "queue item $AUTO_QUEUE_ID failed: $(curl -fsS "$API_URL/api/v1/queue/$AUTO_QUEUE_ID")"
	sleep 2
done
[ "$auto_state" = imported ] ||
	fail auto-download "queue item $AUTO_QUEUE_ID is still '${auto_state:-unknown}' after 120s"

curl -fsS "$API_URL/api/v1/series/$SERIES_ID/episodes?season=1" >"$TMP_DIR/episodes-e02.json" ||
	fail auto-download "GET /api/v1/series/$SERIES_ID/episodes failed"
EXPECTED_E02_REL=$(python3 - "$SERIES_ID" "$ROMAJI" "$TMP_DIR/episodes-e02.json" <<'PY'
import json, re, sys
series_id, romaji, episodes_file = sys.argv[1:4]
episodes = json.load(open(episodes_file))
episode = next((row for row in episodes if int(row.get("number", 0)) == 2), None)
if episode is None:
    sys.exit(1)
clean = lambda value: re.sub(r'[/\\:*?"<>|]', '-', re.sub(r'\s+', ' ', value or '')).strip()
title = clean(episode.get("title") or '') or "Episode 2"
series = clean(romaji)
print(f"{series}/{series} - S01E02 - {title}.mkv")
PY
) || fail auto-download "episode 2 is missing from the series"
EXPECTED_E02_PATH="$SANDBOX_LIBRARY/$EXPECTED_E02_REL"
[ -f "$EXPECTED_E02_PATH" ] ||
	fail auto-download "the imported E02 file does not exist at $EXPECTED_E02_PATH"
E02_SOURCE_SHA=$(sha256sum "$E02_HOST_FILE" | cut -d' ' -f1)
E02_TARGET_SHA=$(sha256sum "$EXPECTED_E02_PATH" | cut -d' ' -f1)
[ "$E02_SOURCE_SHA" = "$E02_TARGET_SHA" ] ||
	fail auto-download "E02 sha256 mismatch (source $E02_SOURCE_SHA, imported $E02_TARGET_SHA)"

# Idempotency: E02 now has a file, so `due` cannot name it again; a second run must queue nothing.
sqlite3 "$API_DB" <<SQL || fail auto-download "could not re-arm the fixture series for the second run"
.bail on
.timeout 5000
UPDATE series
   SET airing_status = 'RELEASING', next_episode_number = 3,
       next_episode_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')
 WHERE id = $SERIES_ID;
SQL
AUTO_SECOND_BEFORE=$(curl -fsS "$API_URL/api/v1/queue" | queue_len) ||
	fail auto-download "GET /api/v1/queue failed before the second run"
run_code=$(curl -sS -o "$TMP_DIR/auto-run-2.json" -w '%{http_code}' \
	-X POST "$HUB_URL/activities/airing-scan/run")
[ "$run_code" = 202 ] ||
	fail auto-download "the second POST /activities/airing-scan/run answered $run_code (expected 202)"
AUTO_SECOND_EVENT_ID=$(json_get event_id <"$TMP_DIR/auto-run-2.json")

# The count is only meaningful once the second scan actually answered, so wait for its delivery.
deadline=$((SECONDS + 120))
second_state=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$HUB_URL/deliveries?topic=airing.scan&limite=20" >"$TMP_DIR/auto-deliveries-2.json" 2>/dev/null || true
	second_state=$(python3 - "$TMP_DIR/auto-deliveries-2.json" "$AUTO_SECOND_EVENT_ID" <<'PY' 2>/dev/null || true
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
for row in rows:
    if row.get("event_id") != int(sys.argv[2]) or row.get("subscriber") != "anime-tracker-airing":
        continue
    print(f"{row.get('status')}|{row.get('last_error') or ''}")
    break
PY
)
	case "$second_state" in
	'') ;;
	*'|'*) [ "${second_state%%|*}" = delivered ] && break ;;
	esac
	sleep 2
done
[ "${second_state%%|*}" = delivered ] ||
	fail auto-download "the second run (event $AUTO_SECOND_EVENT_ID) is '${second_state%%|*}' after 120s: ${second_state#*|}"
AUTO_SECOND_AFTER=$(curl -fsS "$API_URL/api/v1/queue" | queue_len) ||
	fail auto-download "GET /api/v1/queue failed after the second run"
AUTO_SECOND_QUEUED=$((AUTO_SECOND_AFTER - AUTO_SECOND_BEFORE))
[ "$AUTO_SECOND_QUEUED" = 0 ] ||
	fail auto-download "the second run queued $AUTO_SECOND_QUEUED row(s) (queue $AUTO_SECOND_BEFORE -> $AUTO_SECOND_AFTER, item $AUTO_QUEUE_ID state $auto_state)"

ok "auto-download (activity run event $AUTO_EVENT_ID 202, queue $AUTO_QUEUE_ID from the scan, torrent $INFO_HASH_E02 added, imported $EXPECTED_E02_PATH, second run queued 0)"

# --- cleanup ------------------------------------------------------------------------
if [ "$MODE" = clean ]; then
	docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH" -r >/dev/null 2>&1 || true
	docker exec "$TRANSMISSION_CONTAINER" transmission-remote 127.0.0.1:9091 -t "$INFO_HASH_E02" -r >/dev/null 2>&1 || true
	docker exec "$TRANSMISSION_CONTAINER" rm -f "$TORRENT_CONTAINER_FILE" >/dev/null 2>&1 || true
	docker exec "$TRANSMISSION_CONTAINER" rm -f "$E02_TORRENT_CONTAINER_FILE" >/dev/null 2>&1 || true
	rm -f "$FIXTURE_HOST_FILE" "$E02_HOST_FILE"
	printf '[e2e] cleaned the fixture torrents and their download files (library kept)\n'
else
	printf '[e2e] --keep: fixture torrents and download files left in place\n'
fi

printf 'E2E: PASS\n'
