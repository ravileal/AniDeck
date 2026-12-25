#!/usr/bin/env bash
# ============================================================================
# T8.1 — end-to-end proof of the AniDeck sandbox.
#
# Boots (or validates) the isolated compose stack and walks one real release
# through every hop of the pipeline, asserting each one:
#
#   api series+release -> POST /api/v1/queue -> hub download.queued ->
#   transmission-add -> Transmission -> torrent-done hook -> hub
#   download.completed -> api importer -> library file -> media.imported ->
#   jellyfin-refresh (Jellyfin indexes the file) -> web
#
# Translation is a control-plane job, not a media.imported side effect: the import enqueues a
# `translation_jobs` row in the api, the scheduler submits POST /jobs to the translator executor,
# the executor injects the PT-BR track in place and reports the outcome to the authenticated
# callback; AniDeck marks the job done, records queue_item_translations and publishes
# `subtitle.status` (source anideck). The E2E then proves the next playback answers ptbr/embedded
# without live and that live /cues via AniDeck return translated cues.
#
# The fixture is a real 2 s MKV (testsrc video, silent audio, one embedded English subtitle
# track). Without a video stream Jellyfin cannot index the file and without an English track the
# translator skips it, so 64 KiB of zeros would keep this run green with both consumers gone.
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

# Prints "<stream index>|<language>|<title>" of the first Portuguese subtitle track and fails when
# the file has none. The translator tags its track language `por` with the title `PT-BR` (measured
# against the sandbox translator), so a `pt*` prefix test alone would reject every correct file:
# either signal is accepted, the English track never is.
pt_track() {
	# JSON, not csv: `por` + `PT-BR` on one line is ambiguous (the title reads like a language code),
	# and the per-stream object keeps the two tags apart.
	ffprobe -v error -select_streams s -show_entries stream=index:stream_tags=language,title -of json "$1" 2>/dev/null |
		python3 -c '
import json, sys

PT = {"pt", "pt-br", "pt_br", "ptbr", "por", "pob", "pb"}

try:
    streams = json.load(sys.stdin).get("streams") or []
except ValueError:
    streams = []

for stream in streams:
    tags = stream.get("tags") or {}
    language = str(tags.get("language") or "").strip().lower()
    title = str(tags.get("title") or "").strip()
    flat = title.lower().replace("-", "").replace("_", "").replace(" ", "")
    if language == "eng" or title.lower() == "english":
        continue
    if language not in PT and "ptbr" not in flat:
        continue
    print("%s|%s|%s" % (stream.get("index"), language or "-", title or "-"))
    break
'
}

# The text of one subtitle stream (by absolute stream index) as plain SRT on stdout.
subtitle_text() {
	ffmpeg -v error -i "$1" -map "0:$2" -f srt - 2>/dev/null
}

# sha256 of every video and audio packet, one line per stream. Subtitle tracks are excluded on
# purpose: the translator appends one to the library copy in place, which changes the bytes of the
# file without touching a single frame of picture or sound.
stream_layout_hash() {
	ffmpeg -v error -i "$1" -map 0:v -map 0:a -c copy -f streamhash -hash sha256 - 2>/dev/null | sort
}

HUB_PORT=$(env_get HUB_PORT 8495)
HUB_BIND=$(env_get HUB_BIND 127.0.0.1)
TRANSMISSION_RPC_PORT=$(env_get TRANSMISSION_RPC_PORT 8491)
API_PORT=$(env_get API_PORT 8481)
API_BIND=$(env_get API_BIND 127.0.0.1)
EXECUTOR_IMAGE=$(env_get HUB_EXECUTOR_IMAGE hub-executor:local)
# The image carries no command: what it can dispatch is the directory the hub mounts at /scripts.
HUB_SCRIPTS_DIR=$(env_get HUB_EXECUTOR_SCRIPTS "$HOME/projects/media-stack/executor/scripts")
SANDBOX_DOWNLOADS=$(env_get SANDBOX_DOWNLOADS /mnt/hdd/anime-tracker-sandbox/downloads)
SANDBOX_LIBRARY=$(env_get SANDBOX_LIBRARY /mnt/hdd/anime-tracker-sandbox/animes)

HUB_URL="http://$(url_host "$HUB_BIND"):$HUB_PORT"
API_URL="http://$(url_host "$API_BIND"):$API_PORT"

# --- fixture identity: stable across runs on purpose (idempotency proof) -----------------
ANILIST_ID=101573 # Yagate Kimi ni Naru (real AniList id, verified against graphql.anilist.co)
FIXTURE_NAME='[E2E] Yagate Kimi ni Naru - S01E01 (1080p) [E2E0001].mkv'
RELEASE_GUID='e2e:t8.1:fixture'
RELEASE_TITLE="$FIXTURE_NAME"
# The fixture is a real MKV now, so its byte size is whatever the builder in step 4 produces; the
# release row and the E02 zero fixture both carry that measured value. The cap keeps a runaway
# ffmpeg from turning a 2 s fixture into something the torrent step has to chew on.
FIXTURE_MAX_BYTES=409600
TRACKER_URL="http://127.0.0.1:$TRANSMISSION_RPC_PORT/announce"
FIXTURE_HOST_FILE="$SANDBOX_DOWNLOADS/anime/$FIXTURE_NAME"
FIXTURE_CONTAINER_FILE="/downloads/anime/$FIXTURE_NAME"
TORRENT_CONTAINER_FILE=/tmp/anideck-t81-fixture.torrent

HUB_DB="$SANDBOX_DIR/data/hub/event-hub.db"
API_DB="$SANDBOX_DIR/data/api/anideck.db"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/anideck-e2e.XXXXXX")
# The queue-stream step keeps one SSE client in the background; `fail` exits through this trap too,
# so the client is killed and its files removed on every path, not only on success.
STREAM_PID=
cleanup_tmp() {
	if [ -n "$STREAM_PID" ]; then
		kill "$STREAM_PID" 2>/dev/null || true
		STREAM_PID=
	fi
	rm -rf "$TMP_DIR"
}
trap cleanup_tmp EXIT
# Log window for the translator: its container log survives across runs and the imported filename
# is identical every time, so a line from a previous run must never be able to prove this one.
RUN_STARTED_AT=$(date -Is)

command -v docker >/dev/null || fail bootstrap "docker is not installed"
command -v curl >/dev/null || fail bootstrap "curl is not installed"
command -v python3 >/dev/null || fail bootstrap "python3 is not installed"
command -v sqlite3 >/dev/null || fail bootstrap "sqlite3 is not installed"
command -v ffmpeg >/dev/null || fail bootstrap "ffmpeg is not installed (the fixture is a real MKV)"
command -v ffprobe >/dev/null || fail bootstrap "ffprobe is not installed (fixture and subtitle proofs use it)"

compose_service_id() { "${COMPOSE[@]}" ps -q "$1" 2>/dev/null | head -n 1; }

ensure_api_image() {
	if docker image inspect anideck-api:local >/dev/null 2>&1; then
		return 0
	fi
	printf '[e2e] building anideck-api:local (first run)\n'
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

# T29.1: reads a captured SSE file and prints one line — `<queue frames> <first count>
# <first frame carries the given download: yes|no> <revisions,comma-separated>`. A frame is the
# blank-line-delimited block the api writes (`event: <name>` + one `data:` line).
queue_frame_report() {
	python3 - "$1" "$2" <<'PY'
import json, sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
frames = []
for block in text.split("\n\n"):
    event = data = None
    for line in block.splitlines():
        if line.startswith("event: "):
            event = line[len("event: "):].strip()
        elif line.startswith("data: "):
            data = line[len("data: "):]
    if event != "queue" or not data:
        continue
    try:
        frames.append(json.loads(data))
    except ValueError:
        continue

first = frames[0] if frames else {}
items = first.get("items") or []
carries = any(
    item.get("id") == sys.argv[2] and (item.get("series") or {}).get("title") for item in items
)
print(
    "%d %d %s %s"
    % (
        len(frames),
        first.get("count", -1),
        "yes" if carries else "no",
        ",".join(str(frame.get("revision")) for frame in frames),
    )
)
PY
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

# --- 3. executor image + commands directory -----------------------------------------
docker image inspect "$EXECUTOR_IMAGE" >/dev/null 2>&1 ||
	fail executor "image $EXECUTOR_IMAGE does not exist (media-stack T5.1 builds it)"
[ -d "$HUB_SCRIPTS_DIR" ] ||
	fail executor "commands dir $HUB_SCRIPTS_DIR does not exist (run scripts/sandbox-up.sh)"
# An unknown command makes the runner print the names it resolves IN THE MOUNTED DIRECTORY — the
# same bind mount the hub creates, so this exercises the real dispatch path.
commands=$(docker run --rm --entrypoint python3 -v "$HUB_SCRIPTS_DIR:/scripts:ro" \
	"$EXECUTOR_IMAGE" /runner.py __e2e_list__ 2>&1 || true)
printf '%s\n' "$commands" | grep 'transmission-add' >/dev/null ||
	fail executor "$HUB_SCRIPTS_DIR ($EXECUTOR_IMAGE) does not list transmission-add"
ok "executor ($EXECUTOR_IMAGE + $HUB_SCRIPTS_DIR list transmission-add)"

# --- 4. local fixture (a real, tiny MKV) --------------------------------------------
# Two seconds of testsrc, one silent audio track and one embedded English subtitle track. The
# subtitle is the input the translator needs (an English track or it skips the file) and the video
# stream is what Jellyfin indexes; `-fflags +bitexact -flags +bitexact` plus a single encoder thread
# keep the bytes identical on every run, so the torrent infohash stays stable and this stays an
# idempotency proof rather than a new torrent each time.
fixture_subtitles() {
	# The wording is deliberate: the first lines contain something a Portuguese translation has to
	# keep (`onde`, `você`, `não`, `para`), which is what makes "the track exists but is still
	# English" detectable without comparing against a second copy of the text. Six prose lines are
	# the minimum `subtitle_source.validate_content` accepts (five prose cues, >= 20% common EN).
	cat >"$1" <<'EOF'
1
00:00:00,000 --> 00:00:00,330
Where are you going now?

2
00:00:00,330 --> 00:00:00,660
I am not ready yet.

3
00:00:00,660 --> 00:00:01,000
This letter is for you.

4
00:00:01,000 --> 00:00:01,330
Are you coming with me?

5
00:00:01,330 --> 00:00:01,660
The train leaves at noon.

6
00:00:01,660 --> 00:00:02,000
What do you want to do?
EOF
}

# The file is reusable only when it is the real thing: a video stream and an English subtitle
# track. A leftover 64 KiB zero file (or a truncated build) fails both probes and is rebuilt.
fixture_is_usable() {
	[ -f "$1" ] || return 1
	ffprobe -v error -select_streams v:0 -show_entries stream=codec_type -of default=nw=1 "$1" 2>/dev/null |
		grep -qx 'codec_type=video' || return 1
	ffprobe -v error -select_streams s -show_entries stream_tags=language -of default=nw=1:nk=1 "$1" 2>/dev/null |
		grep -qx 'eng'
}

build_fixture() {
	fixture_subtitles "$TMP_DIR/fixture-en.srt"
	ffmpeg -hide_banner -loglevel error -y \
		-f lavfi -i 'testsrc=size=320x240:rate=10:duration=2' \
		-f lavfi -i 'anullsrc=channel_layout=mono:sample_rate=48000' \
		-i "$TMP_DIR/fixture-en.srt" \
		-map 0:v:0 -map 1:a:0 -map 2:s:0 -t 2 \
		-c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -threads 1 \
		-c:a aac -b:a 32k -ac 1 -ar 48000 \
		-c:s srt \
		-metadata:s:v:0 language=und -metadata:s:a:0 language=und \
		-metadata:s:s:0 language=eng -metadata:s:s:0 title='English' \
		-map_metadata -1 -fflags +bitexact -flags +bitexact \
		-f matroska \
		"$1"
}

mkdir -p "$SANDBOX_DOWNLOADS/anime"
if ! fixture_is_usable "$FIXTURE_HOST_FILE"; then
	build_fixture "$FIXTURE_HOST_FILE.part" || fail fixture "ffmpeg could not build the MKV fixture"
	mv -f "$FIXTURE_HOST_FILE.part" "$FIXTURE_HOST_FILE"
fi
FIXTURE_BYTES=$(stat -c %s "$FIXTURE_HOST_FILE")
[ "$FIXTURE_BYTES" -lt "$FIXTURE_MAX_BYTES" ] ||
	fail fixture "the MKV fixture is $FIXTURE_BYTES bytes (cap $FIXTURE_MAX_BYTES)"
RELEASE_SIZE=$FIXTURE_BYTES

docker exec "$TRANSMISSION_CONTAINER" transmission-create \
	-o "$TORRENT_CONTAINER_FILE" -t "$TRACKER_URL" "$FIXTURE_CONTAINER_FILE" >/dev/null ||
	fail fixture "transmission-create failed"
INFO_HASH=$(docker exec "$TRANSMISSION_CONTAINER" transmission-show "$TORRENT_CONTAINER_FILE" |
	sed -n 's/^ *Hash v1: *//p' | tr -d '\r')
INFO_HASH=${INFO_HASH%%$'\n'*}
[[ "$INFO_HASH" =~ ^[0-9a-fA-F]{40}$ ]] || fail fixture "could not read the torrent infohash"
ok "fixture (real MKV $FIXTURE_BYTES bytes: video+audio+eng subtitle, torrent $INFO_HASH, tracker $TRACKER_URL)"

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

# The import target is resolved here, before the grab, because of the state the translator leaves
# behind: it muxes the PT-BR track into the library file in place, so on a second run the pristine
# download would face a `target_exists` conflict at that same target (the importer never overwrites
# a file that differs). Dropping only that mutated copy lets this run import it again; a pristine
# copy is left alone, because an identical target is skipped by design.
curl -fsS "$API_URL/config" >"$TMP_DIR/config.json" || fail import "GET /config failed"
CONTAINER_LIBRARY=$(json_get libraryPath <"$TMP_DIR/config.json")
curl -fsS "$API_URL/api/v1/series/$SERIES_ID/episodes?season=1" >"$TMP_DIR/episodes.json" ||
	fail import "GET /api/v1/series/$SERIES_ID/episodes failed"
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
FIXTURE_IMPORTED_NAME=$(basename "$EXPECTED_PATH")
PREVIOUS_PT_TRACK=$(pt_track "$EXPECTED_PATH" || true)
if [ -n "$PREVIOUS_PT_TRACK" ]; then
	rm -f "$EXPECTED_PATH"
	printf '[e2e] removed the previous run copy of %s (it already carried the translated track %s)\n' \
		"$FIXTURE_IMPORTED_NAME" "$PREVIOUS_PT_TRACK"
fi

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
# Snapshot the translation row before the import: a previous run leaves the same path behind, and
# only a row whose updated_at moved can prove this run enqueued and completed the job.
PREVIOUS_JOB_UPDATED_AT=$(sqlite3 "file:$API_DB?mode=ro" \
	"SELECT coalesce(updated_at, '') FROM translation_jobs WHERE path = '$CONTAINER_PATH';" 2>/dev/null || true)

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

# --- 6b. queue stream (T24.1) -------------------------------------------------------
# The browser-facing half of T24.1: the api relays the hub's live download.progress topic as SSE.
# Proving the headers is not enough (a buffered proxy would still look like 200); this step waits
# for the api to report the upstream live, publishes one synthetic sample through the hub's
# producer route, sees it on the connected client, and then proves the api's own snapshot replay
# for a client that connects afterwards — the hub keeps no replay at all.
STREAM_HASH=$(printf 'e2e%037d' 1)
STREAM_SAMPLED_AT=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
cat >"$TMP_DIR/queue-progress.json" <<JSON
{"event":"download.progress","source":"transmission","sampled_at":"$STREAM_SAMPLED_AT","count":1,"torrents":[{"info_hash":"$STREAM_HASH","name":"e2e-progress","percent":42.7,"rate_download":1250000,"rate_upload":0,"eta_seconds":60,"status":4,"left_bytes":1,"total_bytes":1,"downloaded_bytes":1,"download_dir":"/downloads/anime","error":0,"error_string":""}]}
JSON
STREAM_FIRST="$TMP_DIR/queue-stream-first.txt"
STREAM_HEADERS="$TMP_DIR/queue-stream-headers.txt"
curl -sN -D "$STREAM_HEADERS" "$API_URL/api/v1/queue/stream" >"$STREAM_FIRST" 2>/dev/null &
STREAM_PID=$!

deadline=$((SECONDS + 10))
while [ "$SECONDS" -lt "$deadline" ]; do
	grep -q '^event: ready' "$STREAM_FIRST" 2>/dev/null && break
	sleep 1
done
grep -q '^event: ready' "$STREAM_FIRST" 2>/dev/null ||
	fail "queue stream" "no 'event: ready' on $API_URL/api/v1/queue/stream within 10s"
grep -qi '^x-accel-buffering: *no' "$STREAM_HEADERS" ||
	fail "queue stream" "the stream headers carry no 'x-accel-buffering: no'"
grep -qi '^content-type: *text/event-stream' "$STREAM_HEADERS" ||
	fail "queue stream" "the stream headers are not 'content-type: text/event-stream'"

# `ready` is the api's own greeting; the upstream fetch is still asynchronous. Publishing before
# the hub connection exists would be dropped by design (live only), so the `hub` frame is the
# signal that a sample can arrive at all.
deadline=$((SECONDS + 15))
while [ "$SECONDS" -lt "$deadline" ]; do
	grep -q '"state":"live"' "$STREAM_FIRST" 2>/dev/null && break
	sleep 1
done
grep -q '"state":"live"' "$STREAM_FIRST" 2>/dev/null ||
	fail "queue stream" "the api did not report the hub upstream live within 15s"

publish_code=$(curl -sS -o "$TMP_DIR/queue-progress-publish.json" -w '%{http_code}' \
	-X POST "$HUB_URL/stream/download.progress" -H 'content-type: application/json' \
	-d @"$TMP_DIR/queue-progress.json")
[ "$publish_code" = 202 ] ||
	fail "queue stream" "POST $HUB_URL/stream/download.progress answered $publish_code (expected 202): $(head -c 200 "$TMP_DIR/queue-progress-publish.json")"

deadline=$((SECONDS + 10))
while [ "$SECONDS" -lt "$deadline" ]; do
	grep -q '"percent":42.7' "$STREAM_FIRST" 2>/dev/null && break
	sleep 1
done
grep -q '"percent":42.7' "$STREAM_FIRST" 2>/dev/null ||
	fail "queue stream" "the connected client printed no 'event: progress' with percent 42.7 within 10s"

# A late client must paint at once from the api's snapshot. The real 15 s sampler can overwrite
# that snapshot between the publish and the connection, so a bounded retry republishes the same
# sample instead of racing a tick.
stream_second=
for attempt in 1 2 3; do
	if [ "$attempt" -gt 1 ]; then
		publish_code=$(curl -sS -o "$TMP_DIR/queue-progress-publish.json" -w '%{http_code}' \
			-X POST "$HUB_URL/stream/download.progress" -H 'content-type: application/json' \
			-d @"$TMP_DIR/queue-progress.json")
		[ "$publish_code" = 202 ] ||
			fail "queue stream" "re-publish answered $publish_code (expected 202)"
	fi
	curl -sN --max-time 3 "$API_URL/api/v1/queue/stream" >"$TMP_DIR/queue-stream-second.txt" 2>/dev/null || true
	python3 - "$TMP_DIR/queue-stream-second.txt" <<'PY' 2>/dev/null && stream_second=yes && break
import sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
snapshot = text.find("event: snapshot")
progress = text.find("event: progress")
if snapshot < 0:
    raise SystemExit(1)
# The replay must come first: progress before it would mean the late client saw only live ticks.
if 0 <= progress < snapshot:
    raise SystemExit(1)
if '"percent":42.7' not in text:
    raise SystemExit(1)
PY
done
[ -n "$stream_second" ] ||
	fail "queue stream" "a second client did not print 'event: snapshot' (before any progress) carrying percent 42.7"

# T29.1: the same stream carries the rows, and the screen reads nothing else. A connect reads the
# list, so the frame has to agree with GET /api/v1/queue and name the download this run queued.
deadline=$((SECONDS + 15))
queue_report=
while [ "$SECONDS" -lt "$deadline" ]; do
	queue_report=$(queue_frame_report "$STREAM_FIRST" "$QUEUE_ID" || true)
	if [ -n "$queue_report" ]; then
		set -- $queue_report
		[ "$1" -ge 1 ] && break
	fi
	sleep 1
done
[ -n "$queue_report" ] ||
	fail "queue stream" "the connected client printed no 'event: queue' within 15s"
read -r queue_frames queue_items queue_row queue_revisions <<<"$queue_report"
rest_rows=$(curl -fsS "$API_URL/api/v1/queue" | queue_len)
[ "$queue_items" = "$rest_rows" ] ||
	fail "queue stream" "the queue frame carries $queue_items rows but GET /api/v1/queue answers $rest_rows"
[ "$queue_row" = yes ] ||
	fail "queue stream" "the queue frame does not carry download $QUEUE_ID with its series title"

# A write pushes to a client that is already connected: the on-demand progress tick announces the
# rebuilt list, so a second frame arrives with a higher revision and no reload.
refresh_code=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$API_URL/api/v1/queue/refresh")
[ "$refresh_code" = 202 ] ||
	fail "queue stream" "POST /api/v1/queue/refresh answered $refresh_code (expected 202)"
deadline=$((SECONDS + 10))
while [ "$SECONDS" -lt "$deadline" ]; do
	queue_report=$(queue_frame_report "$STREAM_FIRST" "$QUEUE_ID" || true)
	if [ -n "$queue_report" ]; then
		set -- $queue_report
		[ "$1" -ge 2 ] && break
	fi
	sleep 1
done
read -r queue_frames queue_items queue_row queue_revisions <<<"$queue_report"
[ "$queue_frames" -ge 2 ] ||
	fail "queue stream" "a write did not push a second 'event: queue' to the connected client (frames: $queue_frames)"
first_revision=${queue_revisions%%,*}
last_revision=${queue_revisions##*,}
[ "$last_revision" -gt "$first_revision" ] ||
	fail "queue stream" "the pushed frame did not raise the revision ($queue_revisions)"

kill "$STREAM_PID" 2>/dev/null || true
STREAM_PID=
ok "queue stream (200 text/event-stream + x-accel-buffering: no, ready, hub live, publish 202 -> connected client got progress 42.7, late client got snapshot 42.7 before any progress; rows: $queue_frames queue frames, first with $queue_items rows (== GET /api/v1/queue) carrying download $QUEUE_ID, a write pushed revision $last_revision)"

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

[ -f "$EXPECTED_PATH" ] || fail import "the imported file does not exist at $EXPECTED_PATH"

# The pristine download and the library copy must be the same media. Byte equality is the plainest
# statement of that, but the translator muxes into the library file in place, so on a fast stack the
# bytes can already differ by the time this runs; the fallback is then the video and audio packet
# hashes plus proof that the extra track is the translated subtitle.
SOURCE_SHA=$(sha256sum "$FIXTURE_HOST_FILE" | cut -d' ' -f1)
TARGET_SHA=$(sha256sum "$EXPECTED_PATH" | cut -d' ' -f1)
if [ "$SOURCE_SHA" = "$TARGET_SHA" ]; then
	IMPORT_PROOF="sha256 ${SOURCE_SHA:0:12}…"
else
	TRANSLATED_TRACK=$(pt_track "$EXPECTED_PATH" || true)
	[ -n "$TRANSLATED_TRACK" ] ||
		fail import "sha256 mismatch (source $SOURCE_SHA, imported $TARGET_SHA) and the imported file carries no PT track"
	SOURCE_STREAMS=$(stream_layout_hash "$FIXTURE_HOST_FILE" || true)
	TARGET_STREAMS=$(stream_layout_hash "$EXPECTED_PATH" || true)
	{ [ -n "$SOURCE_STREAMS" ] && [ "$SOURCE_STREAMS" = "$TARGET_STREAMS" ]; } ||
		fail import "video/audio packet hashes differ (source: $(printf '%s' "$SOURCE_STREAMS" | tr '\n' ' '), imported: $(printf '%s' "$TARGET_STREAMS" | tr '\n' ' '))"
	IMPORT_PROOF="identical video+audio packets (the translator had already added the $TRANSLATED_TRACK track)"
fi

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
ok "import (queue $QUEUE_ID imported, $EXPECTED_PATH $IMPORT_PROOF, media.imported event $imported_event accepted)"

# The importer enqueues the translation job right after the imported transition. Capture the fresh
# row here (before the queue-stream and Jellyfin steps) so the E2E reports the lifecycle state it
# first saw; the rest of the control-plane proof is step 10.
deadline=$((SECONDS + 30))
JOB_ID=
JOB_INITIAL_STATUS=
while [ "$SECONDS" -lt "$deadline" ]; do
	job_row=$(sqlite3 "file:$API_DB?mode=ro" \
		"SELECT id || '|' || status || '|' || coalesce(updated_at, '') FROM translation_jobs WHERE path = '$CONTAINER_PATH';" 2>/dev/null || true)
	if [ -n "$job_row" ]; then
		IFS='|' read -r job_id_candidate job_status_candidate job_updated_at <<<"$job_row"
		if [ -z "$PREVIOUS_JOB_UPDATED_AT" ] || [ "$job_updated_at" != "$PREVIOUS_JOB_UPDATED_AT" ]; then
			JOB_ID=$job_id_candidate
			JOB_INITIAL_STATUS=$job_status_candidate
			break
		fi
	fi
	sleep 1
done
[ -n "$JOB_ID" ] ||
	fail translate "the import created no fresh translation_jobs row for $CONTAINER_PATH within 30s"
case "$JOB_INITIAL_STATUS" in
queued | running | done) ;;
*) fail translate "translation job $JOB_ID started in unexpected status '$JOB_INITIAL_STATUS'" ;;
esac

# --- 8b. the queue stream carries state (T29.1) --------------------------------------
# A connect reads the list, and the screen has no GET /api/v1/queue to fall back on: the row this
# run imported has to arrive inside a `queue` frame, with its series title and the file it placed.
STREAM_AFTER_IMPORT="$TMP_DIR/queue-stream-imported.txt"
curl -sN --max-time 8 "$API_URL/api/v1/queue/stream" >"$STREAM_AFTER_IMPORT" 2>/dev/null || true
imported_series=$(python3 - "$STREAM_AFTER_IMPORT" "$QUEUE_ID" <<'PY'
import json, sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
frames = []
for block in text.split("\n\n"):
    event = data = None
    for line in block.splitlines():
        if line.startswith("event: "):
            event = line[len("event: "):].strip()
        elif line.startswith("data: "):
            data = line[len("data: "):]
    if event == "queue" and data:
        try:
            frames.append(json.loads(data))
        except ValueError:
            pass
if not frames:
    raise SystemExit("no 'event: queue' on a fresh connect")
row = next((item for item in frames[0].get("items") or [] if item.get("id") == sys.argv[2]), None)
if row is None:
    raise SystemExit("the queue frame does not carry download %s" % sys.argv[2])
if row.get("state") != "imported":
    raise SystemExit("the streamed row is %r, not 'imported'" % row.get("state"))
title = (row.get("series") or {}).get("title")
if not title:
    raise SystemExit("the streamed row carries no series title")
if not (row.get("files") or []):
    raise SystemExit("the streamed row carries no imported file")
print(title)
PY
) || fail "queue stream" "a fresh connect did not stream download $QUEUE_ID as an imported row"
ok "queue state (a fresh connect streamed download $QUEUE_ID as 'imported' for $imported_series, with its library file — no GET /api/v1/queue involved)"

# --- 9. jellyfin refresh (T13.4) ----------------------------------------------------
# media.imported is the trigger: the hub runs the `jellyfin-refresh` command, which POSTs
# /Library/Refresh. The delivery proves the command ran; querying the item proves it ran against a
# Jellyfin that can see this file, which is exactly what a missing subscriber breaks. The URL comes
# from JELLYFIN_PORT and the key from the .env provisioning wrote — 8096 belongs to prod Jellyfin.
JELLYFIN_PORT=$(env_get JELLYFIN_PORT 8496)
JELLYFIN_BIND=$(env_get JELLYFIN_BIND 127.0.0.1)
JELLYFIN_URL="http://$(url_host "$JELLYFIN_BIND"):$JELLYFIN_PORT"
JELLYFIN_API_KEY=$(env_get JELLYFIN_API_KEY '')
[ -n "$JELLYFIN_API_KEY" ] ||
	fail refresh "JELLYFIN_API_KEY is empty in $ENV_FILE (scripts/sandbox-jellyfin.sh provisions it)"
# Jellyfin 12 dropped the legacy `X-Emby-Token` header and the `?api_key=` query parameter: the
# only accepted form is `Authorization: MediaBrowser Token="<key>"`, the same one the executor's
# `jellyfin-refresh` command sends. With the legacy header every Items query answers 401.
JELLYFIN_AUTH="Authorization: MediaBrowser Token=\"$JELLYFIN_API_KEY\""

deadline=$((SECONDS + 60))
refresh_state=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS "$HUB_URL/deliveries?topic=media.imported&limite=20" >"$TMP_DIR/imported-deliveries.json" 2>/dev/null || true
	refresh_state=$(python3 - "$TMP_DIR/imported-deliveries.json" "$imported_event" <<'PY' 2>/dev/null || true
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
for row in rows:
    if row.get("event_id") != int(sys.argv[2]) or "jellyfin" not in str(row.get("subscriber") or ""):
        continue
    status = row.get("status")
    error = str(row.get("last_error") or "")
    exit_code = row.get("exit_code")
    output = " ".join(str(row.get("output") or "").split())[:160]
    if status == "delivered" and error == "" and exit_code in (None, 0, "0", ""):
        print("ready|%s|%s" % (row.get("attempts"), output))
    else:
        print("%s|%s|%s|%s" % (status, row.get("attempts"), exit_code, error[:160]))
    break
PY
)
	[ "${refresh_state%%|*}" = ready ] && break
	sleep 2
done
[ "${refresh_state%%|*}" = ready ] ||
	fail refresh "media.imported event $imported_event has no delivered jellyfin-refresh command after 60s (last state: ${refresh_state:-no delivery row})"
IFS='|' read -r _ REFRESH_ATTEMPTS REFRESH_OUTPUT <<<"$refresh_state"

deadline=$((SECONDS + 120))
jellyfin_item=
while [ "$SECONDS" -lt "$deadline" ]; do
	curl -fsS --max-time 5 -H "$JELLYFIN_AUTH" \
		"$JELLYFIN_URL/Items?Recursive=true&IncludeItemTypes=Episode&Fields=Path&Limit=500" \
		>"$TMP_DIR/jellyfin-items.json" 2>/dev/null || true
	jellyfin_item=$(python3 - "$TMP_DIR/jellyfin-items.json" "$FIXTURE_IMPORTED_NAME" <<'PY' 2>/dev/null || true
import json, sys
try:
    items = json.load(open(sys.argv[1])).get("Items") or []
except Exception:
    items = []
for item in items:
    path = item.get("Path") or ""
    if path.endswith("/" + sys.argv[2]):
        print("%s|%s" % (item.get("Id"), path))
        break
PY
)
	[ -n "$jellyfin_item" ] && break
	sleep 3
done
if [ -z "$jellyfin_item" ]; then
	# A bare timeout would say nothing actionable, so the message carries what Jellyfin does know.
	jellyfin_known=$(curl -fsS --max-time 5 -H "$JELLYFIN_AUTH" \
		"$JELLYFIN_URL/Items?Recursive=true&Fields=Path&Limit=500" 2>/dev/null |
		python3 -c 'import json, sys
try:
    items = json.load(sys.stdin).get("Items") or []
except Exception:
    print("unreachable (the Items query did not answer)")
    raise SystemExit(0)
print(", ".join("%s:%s" % (item.get("Type") or "?", item.get("Path") or "?") for item in items[:6]) or "no items at all")' 2>/dev/null |
		tr '\n' ' ' || true)
	fail refresh "Jellyfin at $JELLYFIN_URL lists no Episode whose path ends in $FIXTURE_IMPORTED_NAME after 120s (it knows: ${jellyfin_known:-nothing — is the service reachable?})"
fi
IFS='|' read -r JELLYFIN_ITEM_ID JELLYFIN_ITEM_PATH <<<"$jellyfin_item"
ok "refresh (media.imported event $imported_event -> jellyfin-refresh delivered in ${REFRESH_ATTEMPTS:-1} attempt(s)${REFRESH_OUTPUT:+, command said '$REFRESH_OUTPUT'}; Jellyfin item $JELLYFIN_ITEM_ID at $JELLYFIN_ITEM_PATH)"

# --- 10. subtitle translation control plane (Task 12) --------------------------------
# Translation is a control-plane job, not a `media.imported` side effect. Step 8 captured the
# fresh `translation_jobs` row the importer created; here the whole path is proven: the scheduler
# POSTs /jobs to the translator executor, the executor embeds the PT-BR track in place and
# reports the outcome through the authenticated callback, AniDeck marks the job done, records
# `queue_item_translations` and publishes `subtitle.status` (source anideck), the next playback
# answers ptbr/embedded without live translation, and the player's live /cues go through AniDeck
# and come back translated.

# The retired translator subscriber is gone from the topology: this run's media.imported event
# must not have a delivery row for it.
curl -fsS "$HUB_URL/deliveries?topic=media.imported&limite=20" >"$TMP_DIR/imported-deliveries.json" 2>/dev/null || true
if ! python3 - "$TMP_DIR/imported-deliveries.json" "$imported_event" <<'PY'
import json, sys
try:
    rows = json.load(open(sys.argv[1]))
except Exception:
    rows = []
stale = [row for row in rows
         if row.get("event_id") == int(sys.argv[2]) and "translator" in str(row.get("subscriber") or "")]
if stale:
    print("stale translator deliveries: %s" % [(r.get("subscriber"), r.get("status")) for r in stale],
          file=sys.stderr)
    sys.exit(1)
PY
then
	fail translate "media.imported event $imported_event still has a translator delivery row (retired subscriber)"
fi

# Wait for the callback to finish the job: `translation_jobs.status = done` is the api's own
# statement that the authenticated callback was accepted and the lease released.
deadline=$((SECONDS + 180))
JOB_ROW=
while [ "$SECONDS" -lt "$deadline" ]; do
	JOB_ROW=$(sqlite3 "file:$API_DB?mode=ro" \
		"SELECT status || '|' || coalesce(reason, '') || '|' || attempts || '|' || defer_count || '|' || coalesce(updated_at, '') FROM translation_jobs WHERE id = '$JOB_ID' AND path = '$CONTAINER_PATH';" 2>/dev/null || true)
	case "${JOB_ROW%%|*}" in
	done) break ;;
	failed | skipped)
		fail translate "translation job $JOB_ID ended as '${JOB_ROW%%|*}' ($(printf '%s' "$JOB_ROW" | cut -d'|' -f2-)) instead of done"
		;;
	esac
	sleep 2
done
[ "${JOB_ROW%%|*}" = done ] ||
	fail translate "translation job $JOB_ID did not reach done within 180s (last row: ${JOB_ROW:-missing})"
IFS='|' read -r _ JOB_REASON JOB_ATTEMPTS JOB_DEFERS JOB_UPDATED_AT <<<"$JOB_ROW"
case "$JOB_REASON" in
'' | fallback_lines=*) ;;
*) fail translate "translation job $JOB_ID finished done with unexpected reason '$JOB_REASON'" ;;
esac
[ "$JOB_ATTEMPTS" = 0 ] && [ "$JOB_DEFERS" = 0 ] ||
	fail translate "translation job $JOB_ID finished done with attempts=$JOB_ATTEMPTS defer_count=$JOB_DEFERS (expected a first-try success)"
LEASE_ROWS=$(sqlite3 "file:$API_DB?mode=ro" "SELECT count(*) FROM translation_lease WHERE name = 'translator';" 2>/dev/null || true)
[ "$LEASE_ROWS" = 0 ] ||
	fail translate "translation_lease still holds the translator lease after job $JOB_ID finished done (rows: ${LEASE_ROWS:-query failed})"
ok "translation job (import queued translation_jobs $JOB_ID, first seen '$JOB_INITIAL_STATUS', scheduler dispatched and callback marked it done at $JOB_UPDATED_AT; attempts 0, defer_count 0, lease released)"

# The executor log proves POST /jobs arrived (JOB aceito with the job id), that it translated and
# that the authenticated callback was accepted (HTTP 200). The log window starts before this run
# touched the queue, so a line from an earlier run cannot prove this one.
deadline=$((SECONDS + 30))
JOB_LINE=
OK_LINE=
CALLBACK_LINE=
while [ "$SECONDS" -lt "$deadline" ]; do
	translator_logs=$(docker logs --since "$RUN_STARTED_AT" anideck-sandbox-translator 2>&1) ||
		fail translate "docker logs anideck-sandbox-translator failed (is the translator service running?)"
	printf '%s\n' "$translator_logs" >"$TMP_DIR/translator.log"
	if lines=$(python3 - "$TMP_DIR/translator.log" "$JOB_ID" "$FIXTURE_IMPORTED_NAME" <<'PY'
import sys
lines = open(sys.argv[1], encoding="utf-8", errors="replace").read().splitlines()
job_id, name = sys.argv[2], sys.argv[3]
job = [line for line in lines if "JOB aceito" in line and job_id in line and name in line]
ok = [line for line in lines if name in line and ("OK  (" in line or "OK (" in line)]
callback = [line for line in lines
            if "CALLBACK ok (HTTP 200)" in line and ("job=%s " % job_id) in (line + " ")]
if not (job and ok and callback):
    missing = [label for label, found in (("JOB aceito", job), ("OK", ok), ("CALLBACK ok", callback)) if not found]
    print("missing translator log lines for job %s: %s" % (job_id, ", ".join(missing)), file=sys.stderr)
    sys.exit(1)
print("\n".join([job[-1].strip(), ok[-1].strip(), callback[-1].strip()]))
PY
	); then
		{ IFS= read -r JOB_LINE; IFS= read -r OK_LINE; IFS= read -r CALLBACK_LINE; } <<<"$lines"
		break
	fi
	sleep 2
done
[ -n "$JOB_LINE" ] && [ -n "$OK_LINE" ] && [ -n "$CALLBACK_LINE" ] ||
	fail translate "the translator never logged JOB aceito / OK / CALLBACK ok for job $JOB_ID in this run's window (log tail: $(tail -5 "$TMP_DIR/translator.log" 2>/dev/null | tr '\n' '|'))"

# Argos needs ~16 s for a real episode; this fixture has six lines, and the bound also covers the
# first-run model load. The job row is already done, so the track is in place; poll briefly anyway.
deadline=$((SECONDS + 30))
pt_track_line=
while [ "$SECONDS" -lt "$deadline" ]; do
	pt_track_line=$(pt_track "$EXPECTED_PATH" || true)
	[ -n "$pt_track_line" ] && break
	sleep 2
done
if [ -z "$pt_track_line" ]; then
	translator_tail=$(docker logs --since "$RUN_STARTED_AT" --tail 5 anideck-sandbox-translator 2>&1 |
		tr '\n' '|' || true)
	fail translate "$EXPECTED_PATH has no Portuguese subtitle track after 30s (subtitle tracks: $(ffprobe -v error -select_streams s -show_entries stream=index:stream_tags=language,title -of csv=p=0 "$EXPECTED_PATH" 2>/dev/null | tr '\n' ' ')); translator log tail: ${translator_tail:-unavailable}"
fi
IFS='|' read -r PT_INDEX PT_LANG PT_TITLE <<<"$pt_track_line"

# A track that exists is not the same thing as a track that was translated: the wording has to read as
# Portuguese. Every fixture line leaves a word only a PT translation produces, so an English copy that
# was merely relabelled `por` cannot pass. (`case` instead of `grep -q` on purpose: a reader that
# exits on the first match makes the writer die of SIGPIPE, and `pipefail` would call that a failure.)
PT_TEXT=$(subtitle_text "$EXPECTED_PATH" "$PT_INDEX" || true)
case "$(printf '%s' "$PT_TEXT" | tr '[:upper:]' '[:lower:]')" in
*não* | *nao* | *você* | *voce* | *está* | *esta* | *onde* | *para*) ;;
*)
	fail translate "the '$PT_TITLE' track (s:$PT_INDEX, language '$PT_LANG') in $EXPECTED_PATH carries no Portuguese wording (text: $(printf '%s' "$PT_TEXT" | tr '\n' ' ' | cut -c1-200))"
	;;
esac
PT_SAMPLE=$(awk 'NF && $0 !~ /^[0-9]+$/ && $0 !~ /-->/ && $0 !~ /^[0-9]{2}:/ {print; exit}' <<<"$PT_TEXT")
ok "translate ($EXPECTED_PATH subtitle s:$PT_INDEX language '$PT_LANG' title '$PT_TITLE' reads in Portuguese ('$PT_SAMPLE'); executor: ${JOB_LINE}; ${CALLBACK_LINE})"

# The callback's local record is the queue row's translation chip: `queue_item_translations` keyed
# by (download_id, file), and the same value exposed on GET /api/v1/queue/:id.
deadline=$((SECONDS + 30))
QIT_ROW=
while [ "$SECONDS" -lt "$deadline" ]; do
	QIT_ROW=$(sqlite3 "file:$API_DB?mode=ro" \
		"SELECT status || '|' || coalesce(reason, '') || '|' || coalesce(translated_at, '') FROM queue_item_translations WHERE download_id = '$QUEUE_ID' AND file = '$CONTAINER_PATH';" 2>/dev/null || true)
	[ -n "$QIT_ROW" ] && break
	sleep 1
done
[ -n "$QIT_ROW" ] ||
	fail translate "queue_item_translations has no row for download $QUEUE_ID / $CONTAINER_PATH after 30s"
IFS='|' read -r QIT_STATUS QIT_REASON QIT_AT <<<"$QIT_ROW"
[ "$QIT_STATUS" = ok ] ||
	fail translate "queue_item_translations for download $QUEUE_ID is '$QIT_STATUS' ($QIT_REASON), expected ok"
case "$QIT_REASON" in
'' | fallback_lines=*) ;;
*) fail translate "queue_item_translations ok row carries unexpected reason '$QIT_REASON'" ;;
esac
QUEUE_TRANSLATION=$(curl -fsS "$API_URL/api/v1/queue/$QUEUE_ID" 2>/dev/null | json_get translation.status 2>/dev/null || true)
[ "$QUEUE_TRANSLATION" = ok ] ||
	fail translate "GET /api/v1/queue/$QUEUE_ID reports translation.status '$QUEUE_TRANSLATION', expected ok"
ok "queue_item_translations (download $QUEUE_ID / $CONTAINER_PATH -> ok at $QIT_AT; queue row translation.status=ok)"

# AniDeck is now the producer of `subtitle.status`: the hub must hold the event with source
# anideck (the legacy translator producer is gone from the topology).
deadline=$((SECONDS + 30))
SUBTITLE_EVENT_ID=
while [ "$SECONDS" -lt "$deadline" ]; do
	SUBTITLE_EVENT_ID=$(python3 - "$HUB_DB" "$BASELINE_EVENT_ID" "$CONTAINER_PATH" <<'PY' 2>/dev/null || true
import json, sqlite3, sys
connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
rows = connection.execute(
    "SELECT e.id, e.payload FROM events e JOIN topics t ON t.id = e.topic_id "
    "WHERE t.name = 'subtitle.status' AND e.id > ? ORDER BY e.id",
    (int(sys.argv[2]),),
).fetchall()
for event_id, payload in rows:
    try:
        data = json.loads(payload)
    except Exception:
        continue
    if (data.get("source") == "anideck" and data.get("status") == "ok"
            and data.get("file") == sys.argv[3] and data.get("path") == sys.argv[3]):
        print(event_id)
        break
PY
)
	[ -n "$SUBTITLE_EVENT_ID" ] && break
	sleep 1
done
[ -n "$SUBTITLE_EVENT_ID" ] ||
	fail translate "the hub has no subtitle.status ok event from AniDeck for $CONTAINER_PATH after 30s"
ok "subtitle.status (hub stored event $SUBTITLE_EVENT_ID from AniDeck source=anideck status=ok for the fixture path)"

# The next playback must serve the embedded PT-BR track directly, without asking for live
# translation (`translated:false`, source embedded).
deadline=$((SECONDS + 60))
playback_ok=
while [ "$SECONDS" -lt "$deadline" ]; do
	playback_code=$(curl -sS -o "$TMP_DIR/playback.json" -w '%{http_code}' \
		"$API_URL/api/v1/queue/$QUEUE_ID/playback" 2>/dev/null || true)
	if [ "$playback_code" = 200 ] && python3 - "$TMP_DIR/playback.json" <<'PY' >/dev/null 2>&1
import json, sys
data = json.load(open(sys.argv[1]))
sub = data.get("subtitle") or {}
track = sub.get("track") or {}
if data.get("mode") != "file":
    raise SystemExit("mode is %r, expected file" % data.get("mode"))
if sub.get("state") != "ptbr" or sub.get("source") != "embedded" or sub.get("translated") is not False:
    raise SystemExit("subtitle is %r, expected ptbr/embedded/translated=false" % sub)
if not track:
    raise SystemExit("subtitle.track is missing")
PY
	then
		playback_ok=yes
		break
	fi
	sleep 2
done
[ "$playback_ok" = yes ] ||
	fail translate "GET /api/v1/queue/$QUEUE_ID/playback did not answer ptbr/embedded/translated=false within 60s (last HTTP ${playback_code:-?}: $(head -c 400 "$TMP_DIR/playback.json" 2>/dev/null || true))"
PLAYBACK_TRACK=$(python3 - "$TMP_DIR/playback.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
sub = data["subtitle"]
track = sub["track"]
print("state=%s source=%s translated=%s track=s%s/%s/%s" % (
    sub["state"], sub["source"], str(sub["translated"]).lower(),
    track.get("index"), track.get("lang"), track.get("title")))
PY
)
ok "playback ($PLAYBACK_TRACK — embedded PT-BR track served without live translation)"

# Live /cues go through AniDeck (`POST /api/v1/translator/cues`) and reach the translator with
# priority over batch work; the response echoes timing and carries the translated text.
CUES_REQUEST="$TMP_DIR/cues-request.json"
cat >"$CUES_REQUEST" <<'JSON'
{"cues":[{"id":1,"start":0,"end":0.5,"text":"Where are you going now?"},{"id":2,"start":0.5,"end":1,"text":"I am not ready yet."}]}
JSON
cues_code=$(curl -sS --max-time 60 -o "$TMP_DIR/cues-response.json" -w '%{http_code}' \
	-X POST "$API_URL/api/v1/translator/cues" -H 'content-type: application/json' \
	--data-binary @"$CUES_REQUEST" 2>/dev/null || true)
[ "$cues_code" = 200 ] ||
	fail translate "POST /api/v1/translator/cues answered ${cues_code:-no response} (expected 200): $(head -c 300 "$TMP_DIR/cues-response.json" 2>/dev/null || true)"
CUES_SAMPLE=$(python3 - "$TMP_DIR/cues-response.json" "$CUES_REQUEST" <<'PY'
import json, re, sys
response = json.load(open(sys.argv[1]))
request = json.load(open(sys.argv[2]))
cues = response.get("cues")
if response.get("model") != "argos-en-pt":
    raise SystemExit("model is %r, expected argos-en-pt" % response.get("model"))
if not isinstance(cues, list) or len(cues) != len(request["cues"]):
    raise SystemExit("expected %d cues, got %r" % (len(request["cues"]), cues))
for source, translated in zip(request["cues"], cues):
    for key in ("id", "start", "end"):
        if translated.get(key) != source.get(key):
            raise SystemExit("cue %r changed %s: %r != %r" % (source.get("id"), key, translated.get(key), source.get(key)))
    text = translated.get("text") or ""
    if not text.strip() or text == source["text"]:
        raise SystemExit("cue %r was not translated: %r" % (source.get("id"), text))
joined = " ".join((cue.get("text") or "") for cue in cues).lower()
if not re.search(r"não|nao|você|voce|onde|para|está|esta|indo|agora", joined):
    raise SystemExit("translated cues carry no Portuguese wording: %r" % joined)
print(cues[0]["text"])
PY
) || fail translate "POST /api/v1/translator/cues returned invalid translated cues: $(head -c 300 "$TMP_DIR/cues-response.json" 2>/dev/null || true)"
ok "live cues (POST /api/v1/translator/cues 200 via AniDeck -> translator, model argos-en-pt, 2 cues echoed with timing, first: '$CUES_SAMPLE')"

# --- 11. web ------------------------------------------------------------------------
WEB_HTML="$TMP_DIR/index.html"
curl -fsS "$API_URL/" >"$WEB_HTML" || fail web "GET / did not answer 200"
grep -q 'id="root"' "$WEB_HTML" || fail web "GET / is not the app shell"
curl -fsS "$API_URL/library" >/dev/null || fail web "GET /library (SPA fallback) did not answer 200"
curl -fsS "$API_URL/api/v1/series" >"$TMP_DIR/series-web.json" || fail web "the library API failed"
grep -qF "$ROMAJI" "$TMP_DIR/series-web.json" ||
	fail web "the library page payload does not contain the series row \"$ROMAJI\""
ok "web (GET / 200 with the app shell, /library 200, library payload contains \"$ROMAJI\")"

# --- 12. scheduled airing scan -------------------------------------------------------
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
    if row.get("event_id") != int(sys.argv[2]) or row.get("subscriber") != "anideck-airing":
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
ok "airing (activity airing-scan every 30 min, run event $AIRING_EVENT_ID 202, delivery $AIRING_DELIVERY_ID anideck-airing delivered in $AIRING_ATTEMPTS attempt(s), api $AIRING_FRAGMENT)"

# --- 13. scheduled auto-download (T10.5) ---------------------------------------------
# The activity does not only refresh: a due episode of a monitored series with auto_download on is
# queued by the scan itself, through the same GrabService as the button. The fixture is local end to
# end: a second torrent over a file already on disk, an accepted release row seeded by SQL, and the
# fixture series pinned to RELEASING with episode 2 aired and every later episode dateless, so the
# refreshed FINISHED state cannot make E03+ due and no indexer is ever asked.
#
# The title carries `[BD][1080p][x265][PT-BR]` on purpose (T18.6): the read path reprices every
# stored row with the running rule, so a seeded `score 90` no longer survives. Under the current
# table the marks earn 86 for episode 2, while the fixture's 37-seeder BD season pack earns 91
# (46 ptbr + 9 title + 12 seeders + 10 1080p + 6 av1 + 8 BD). Seeding the single-episode fixture
# with 50 seeders (+22 instead of +4) makes it the genuine best (104), so the scan queues this
# release; the row still proves the queue mechanics it exists for.
FIXTURE_E02_NAME='[E2E] Yagate Kimi ni Naru - S01E02 [BD][1080p][x265][PT-BR][E2E0002].mkv'
E02_GUID='e2e:t10.5:fixture-e02'
E02_HOST_FILE="$SANDBOX_DOWNLOADS/anime/$FIXTURE_E02_NAME"
E02_CONTAINER_FILE="/downloads/anime/$FIXTURE_E02_NAME"
E02_TORRENT_CONTAINER_FILE=/tmp/anideck-t105-fixture-e02.torrent

# Zeros on purpose (T13.4): this step asserts queue mechanics, not media, and a real MKV would only
# make it slower. Nothing indexes or translates it, so it must stay a file with no streams at all.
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
SELECT $SERIES_ID, 'nyaa', '$FIXTURE_E02_NAME', '$E02_GUID', lower('$INFO_HASH_E02'), $RELEASE_SIZE, 50, '1_2',
       '{"season":1,"episodes":[2],"resolution":"1080p","group":"E2E"}', 90, 'accepted', NULL, '[]',
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE NOT EXISTS (SELECT 1 FROM releases WHERE guid = '$E02_GUID');
UPDATE releases
   SET series_id = $SERIES_ID, title = '$FIXTURE_E02_NAME', info_hash = lower('$INFO_HASH_E02'),
       size = $RELEASE_SIZE, seeders = 50, verdict = 'accepted', rejected_reason = NULL
 WHERE guid = '$E02_GUID';
DELETE FROM blocklist WHERE info_hash = lower('$INFO_HASH_E02');
SQL
E02_RELEASE_ID=$(sqlite3 "$API_DB" "SELECT id FROM releases WHERE guid = '$E02_GUID';")
[[ "$E02_RELEASE_ID" =~ ^[0-9]+$ ]] || fail auto-download "the seeded E02 release row has no id"

# Re-run discipline: a previous run left the E02 queue row imported, so remove it and mark episode 2
# without a file again; the imported library file is reused by the importer (identical target).
#
# The airing step above runs the same scan with auto_download on, so it also queues episode 2 — from
# whatever stored release covers it. That row is in flight, and the scan counts an episode already in
# flight as free (rule 2 in airing.grab.ts), so the run below would skip episode 2 and the assertion
# would wait forever for a queue row the scan is deliberately not creating. Every queue row carrying
# episode 2 for the fixture series is dropped, not just the one for the release seeded here.
sqlite3 "$API_DB" <<SQL || fail auto-download "could not reset the E02 fixture state"
.bail on
.timeout 5000
DELETE FROM queue_item_transitions WHERE queue_item_id IN (
  SELECT id FROM queue_items
   WHERE release_id = $E02_RELEASE_ID
      OR (series_id = $SERIES_ID AND EXISTS (SELECT 1 FROM json_each(queue_items.episodes) WHERE value = 2)));
DELETE FROM queue_items
 WHERE release_id = $E02_RELEASE_ID
    OR (series_id = $SERIES_ID AND EXISTS (SELECT 1 FROM json_each(queue_items.episodes) WHERE value = 2));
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
    if row.get("event_id") != int(sys.argv[2]) or row.get("subscriber") != "anideck-airing":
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
	rm -f "$FIXTURE_HOST_FILE" "$FIXTURE_HOST_FILE.part" "$E02_HOST_FILE"
	printf '[e2e] cleaned the fixture torrents and their download files (library kept)\n'
else
	printf '[e2e] --keep: fixture torrents and download files left in place\n'
fi

printf 'E2E: PASS\n'
