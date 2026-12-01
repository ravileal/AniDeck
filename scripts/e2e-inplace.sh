#!/usr/bin/env bash
# ============================================================================
# The missing stack leg: an in-place import (ANIME_INPLACE=1) + MEDIA_LINKS_DIR.
#
# scripts/e2e-sandbox.sh proves the copy path only (ANIME_INPLACE=0). Production
# runs the opposite: the torrent lands inside LIBRARY_PATH with its own raw name,
# often inside a batch subfolder, and the import only records it — no rename, so
# the torrent keeps seeding. That raw name is what Plex/Jellyfin cannot parse,
# and nothing in the copy-only E2E can see the difference.
#
# MEDIA_LINKS_DIR is the answer the importer already ships: a hardlink (symlink
# across devices) at <media-links>/<romaji>/<romaji> - S{ss}E{ee} - <title>.<ext>,
# leaving the library file byte-identical and same-inode. This script proves the
# two halves together, on a throwaway stack:
#
#   1. copy leg      ANIME_INPLACE=0 copies the fixture to the canonical name.
#   2. in-place leg  ANIME_INPLACE=1 keeps the raw torrent path untouched (same
#                    inode and sha256) and writes the canonical link farm.
#   3. media server  a scratch Jellyfin indexes the copy tree AND the link farm;
#                    scripts/smoke-stack.sh must pass for both.
#   4. the finding   scripts/smoke-stack.sh on the raw in-place tree must FAIL —
#                    depth 3 (series/batch/file) is exactly what the link farm
#                    exists to avoid. Its output is printed, not hidden.
#
# No compose project, no sandbox container and no production path is touched:
# every container is named anime-smoke-*, lives for this run and is removed.
# The importer is driven through its own entrypoint (POST
# /api/v1/events/download.completed) with a fixture already on disk, because a
# real download would add minutes and prove nothing about naming.
#
# Requirements: docker, ffmpeg, ffprobe, sqlite3, python3, curl, and the api
# image (default anime-tracker-api:local; override SMOKE_API_IMAGE).
#
# Usage: bash scripts/e2e-inplace.sh [--keep] [--image TAG] [--root DIR]
#                                    [--skip-jellyfin]
# ============================================================================
set -euo pipefail

ORIGINAL_PWD=$PWD
KEEP=0
SKIP_JELLYFIN=0
IMAGE=${SMOKE_API_IMAGE:-anime-tracker-api:local}
ROOT=${SMOKE_ROOT:-${TMPDIR:-/tmp}/anime-stack-smoke}

usage() {
	sed -n '2,37p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
	case "$1" in
	--keep) KEEP=1; shift ;;
	--skip-jellyfin) SKIP_JELLYFIN=1; shift ;;
	--image) IMAGE=${2:?--image needs a tag}; shift 2 ;;
	--root) ROOT=${2:?--root needs a directory}; shift 2 ;;
	-h | --help) usage; exit 0 ;;
	*) printf 'E2E-INPLACE: FAIL args (unknown argument: %s)\n' "$1" >&2; exit 1 ;;
	esac
done

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
SMOKE="$SCRIPT_DIR/smoke-stack.sh"

API_NAME=anime-smoke-api
JF_NAME=anime-smoke-jellyfin
JF_IMAGE=${SMOKE_JELLYFIN_IMAGE:-lscr.io/linuxserver/jellyfin:latest}
JF_USER=smoke
JF_PASS=smoke-jellyfin

COPY_TITLE='Stack Smoke Copy'
INPLACE_TITLE='Stack Smoke Inplace'
COPY_DOWNLOAD='[Smoke] Stack Smoke Copy - S01E01 (1080p) [SMOKECOPY01].mkv'
INPLACE_BATCH='Batch 01'
INPLACE_RAW='[Erai-raws] Stack Smoke Inplace - 01 (1920x1080 V_MPEG4 ISO AVC) [D4505F66].mkv'
INPLACE_HASH='1111111111111111111111111111111111111111'
COPY_HASH='2222222222222222222222222222222222222222'

DB="$ROOT/db/anime-tracker.db"
COPY_LIBRARY="$ROOT/library"
INPLACE_LIBRARY="$ROOT/library-inplace"
MEDIA_LINKS="$ROOT/media-links"
API_PORT=
JF_PORT=

ok() { printf 'ok: %s\n' "$*"; }
fail() {
	local step=$1
	shift
	printf 'E2E-INPLACE: FAIL %s (%s)\n' "$step" "$*" >&2
	exit 1
}

cleanup() {
	local status=$?
	if [ "$KEEP" -eq 0 ]; then
		docker rm -f "$API_NAME" "$JF_NAME" >/dev/null 2>&1 || true
		rm -rf "$ROOT"
	else
		printf '[e2e-inplace] --keep: %s left in place (containers %s / %s kept)\n' \
			"$ROOT" "$API_NAME" "$JF_NAME"
	fi
	exit "$status"
}
trap cleanup EXIT

free_port() {
	python3 -c 'import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()'
}

# --- preflight ----------------------------------------------------------------------
for tool in docker ffmpeg ffprobe sqlite3 python3 curl; do
	command -v "$tool" >/dev/null || fail bootstrap "$tool is not installed"
done
docker image inspect "$IMAGE" >/dev/null 2>&1 ||
	fail bootstrap "image $IMAGE does not exist (build it: docker build -f apps/api/Dockerfile -t $IMAGE .)"
[ -f "$SMOKE" ] || fail bootstrap "missing $SMOKE"

rm -rf "$ROOT"
mkdir -p "$ROOT/db" "$ROOT/downloads/anime" "$COPY_LIBRARY" "$INPLACE_LIBRARY" "$MEDIA_LINKS"
ROOT=$(cd "$ROOT" && pwd)

# --- fixture: a real 2 s MKV --------------------------------------------------------
# Jellyfin refuses a file it cannot probe, and the importer's own listing only keeps
# video files; zeros would keep both silently green with the media path broken.
build_fixture() {
	ffmpeg -hide_banner -loglevel error -y \
		-f lavfi -i 'testsrc=size=320x240:rate=10:duration=2' \
		-f lavfi -i 'anullsrc=channel_layout=mono:sample_rate=48000' \
		-map 0:v:0 -map 1:a:0 -t 2 \
		-c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -threads 1 \
		-c:a aac -b:a 32k -ac 1 -ar 48000 \
		-map_metadata -1 -fflags +bitexact -flags +bitexact \
		-f matroska "$1"
}

COPY_SOURCE="$ROOT/downloads/anime/$COPY_DOWNLOAD"
build_fixture "$COPY_SOURCE" || fail fixture "ffmpeg could not build the MKV fixture"
ffprobe -v error -select_streams v:0 -show_entries stream=codec_type -of csv=p=0 "$COPY_SOURCE" |
	grep -qx video || fail fixture "the fixture has no video stream"
mkdir -p "$INPLACE_LIBRARY/$INPLACE_TITLE/$INPLACE_BATCH"
INPLACE_SOURCE="$INPLACE_LIBRARY/$INPLACE_TITLE/$INPLACE_BATCH/$INPLACE_RAW"
cp "$COPY_SOURCE" "$INPLACE_SOURCE"
ok "fixture (real MKV $(stat -c %s "$COPY_SOURCE") bytes; copy at downloads/anime, raw in-place at $INPLACE_TITLE/$INPLACE_BATCH)"

# --- throwaway api ------------------------------------------------------------------
# One bind mount of the whole scratch root: a hardlink across two sibling bind mounts
# answers EXDEV even on the same filesystem, and the in-place leg exists to prove the
# hardlink (not the symlink fallback) is what lands in the media view.
start_api() { # <inplace 0|1> <library path inside /smoke>
	local inplace=$1 library=$2
	docker rm -f "$API_NAME" >/dev/null 2>&1 || true
	local args=(
		-e API_PORT=8481 -e API_HOST=0.0.0.0
		-e DB_PATH=/smoke/db/anime-tracker.db
		-e "LIBRARY_PATH=$library" -e DOWNLOADS_PATH=/smoke/downloads
		-e WEB_DIST=/web -e IMPORT_MODE=copy
		-e LOG_LEVEL=warn -e HUB_SUBSCRIBER_SECRET=
		-e PLAYER_ENABLED=0 -e TORRENT_WATCHDOG=0
		-e HUB_URL=http://127.0.0.1:1
		-e "ANIME_INPLACE=$inplace"
	)
	[ "$inplace" = 1 ] && args+=(-e MEDIA_LINKS_DIR=/smoke/media-links)
	docker run -d --rm --name "$API_NAME" \
		"${args[@]}" \
		-v "$ROOT:/smoke" \
		-p "127.0.0.1:$API_PORT:8481" \
		"$IMAGE" >/dev/null || fail api "docker run failed for $IMAGE"

	local deadline=$((SECONDS + 90))
	while [ "$SECONDS" -lt "$deadline" ]; do
		if curl -fsS --max-time 2 "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1; then
			return 0
		fi
		sleep 1
	done
	docker logs --tail 30 "$API_NAME" >&2 2>&1 || true
	fail api "the api did not answer /health within 90s"
}

wait_for_schema() {
	local deadline=$((SECONDS + 30))
	while [ "$SECONDS" -lt "$deadline" ]; do
		if [ -f "$DB" ] &&
			sqlite3 "$DB" "SELECT name FROM sqlite_master WHERE name='queue_items';" 2>/dev/null |
				grep -qx queue_items; then
			return 0
		fi
		sleep 1
	done
	fail api "the api did not migrate $DB"
}

seed_series() { # <title> <anilist id> <queue id> <info hash>
	sqlite3 "$DB" <<SQL || fail seed "could not seed $1"
.bail on
.timeout 5000
INSERT INTO series (anilist_id, title_romaji, format, root_folder, created_at, monitored, auto_download)
VALUES ($2, '$1', 'TV', '/animes', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1, 0);
INSERT INTO episodes (series_id, season, number, title, has_file)
SELECT id, 1, 1, NULL, 0 FROM series WHERE anilist_id = $2;
INSERT INTO queue_items (id, series_id, release_id, season, episodes, info_hash, state, created_at, updated_at)
SELECT '$3', id, NULL, 1, '[1]', '$4', 'downloading',
       strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM series WHERE anilist_id = $2;
SQL
}

post_completion() { # <download id> <info hash> <name> <dir>
	local body
	body=$(python3 -c 'import json, sys
print(json.dumps({"event": "torrent-done", "info_hash": sys.argv[1],
                  "name": sys.argv[2], "dir": sys.argv[3], "download_id": sys.argv[4]}))' \
		"$2" "$3" "$4" "$1")
	local code
	code=$(curl -sS -o "$ROOT/completion.json" -w '%{http_code}' \
		-X POST "http://127.0.0.1:$API_PORT/api/v1/events/download.completed" \
		-H 'content-type: application/json' -H 'X-Event-Hub-Event: 1' \
		--data "$body")
	[ "$code" = 200 ] || fail import "POST /api/v1/events/download.completed answered $code: $(head -c 300 "$ROOT/completion.json")"
	python3 -c 'import json, sys
answer = json.load(open(sys.argv[1]))
if answer.get("imported") is not True:
    raise SystemExit("the importer did not report imported: %s" % answer)' "$ROOT/completion.json" ||
		fail import "the importer refused $1: $(head -c 300 "$ROOT/completion.json")"
}

# ============================ 1. copy leg ===========================================
API_PORT=$(free_port)
start_api 0 /smoke/library
wait_for_schema
seed_series "$COPY_TITLE" 990000001 smoke-copy "$COPY_HASH"
post_completion smoke-copy "$COPY_HASH" "$COPY_DOWNLOAD" /smoke/downloads/anime

COPY_TARGET="$COPY_LIBRARY/$COPY_TITLE/$COPY_TITLE - S01E01 - Episode 1.mkv"
[ -f "$COPY_TARGET" ] || fail "copy leg" "the canonical target does not exist: $COPY_TARGET"
[ "$(sha256sum "$COPY_SOURCE" | cut -d' ' -f1)" = "$(sha256sum "$COPY_TARGET" | cut -d' ' -f1)" ] ||
	fail "copy leg" "the copied file differs from the download"
[ "$(sqlite3 "$DB" "SELECT method FROM episode_files WHERE path = '/smoke/library/$COPY_TITLE/$(basename "$COPY_TARGET")';")" = copy ] ||
	fail "copy leg" "episode_files.method is not 'copy'"
ok "copy leg (ANIME_INPLACE=0: $COPY_TITLE - S01E01 - Episode 1.mkv, method copy, sha256 matches the download)"

# --- scratch Jellyfin on the two trees ---------------------------------------------
JF_KEY=
if [ "$SKIP_JELLYFIN" -eq 0 ]; then
	docker image inspect "$JF_IMAGE" >/dev/null 2>&1 ||
		fail jellyfin "image $JF_IMAGE is not available (docker pull $JF_IMAGE)"
	JF_PORT=$(free_port)
	mkdir -p "$ROOT/jellyfin-config"
	docker rm -f "$JF_NAME" >/dev/null 2>&1 || true
	docker run -d --rm --name "$JF_NAME" \
		-e PUID="$(id -u)" -e PGID="$(id -g)" -e TZ=UTC \
		-v "$ROOT/jellyfin-config:/config" \
		-v "$COPY_LIBRARY:/animes:ro" \
		-v "$MEDIA_LINKS:/links:ro" \
		-p "127.0.0.1:$JF_PORT:8096" \
		"$JF_IMAGE" >/dev/null || fail jellyfin "docker run failed for $JF_IMAGE"

	deadline=$((SECONDS + 180))
	until curl -fsS --max-time 4 "http://127.0.0.1:$JF_PORT/System/Info/Public" >/dev/null 2>&1; do
		[ "$SECONDS" -ge "$deadline" ] &&
			fail jellyfin "Jellyfin did not answer on 127.0.0.1:$JF_PORT within 180s"
		sleep 2
	done

	JF_KEY=$(JF_BASE="http://127.0.0.1:$JF_PORT" JF_USER="$JF_USER" JF_PASS="$JF_PASS" \
		python3 - <<'PY'
"""First-run wizard, login, two tvshows libraries (/animes, /links), API key."""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ["JF_BASE"].rstrip("/")
USER = os.environ["JF_USER"]
PASSWORD = os.environ["JF_PASS"]
AUTH = ('MediaBrowser Client="anime-smoke", Device="anime-smoke", '
        'DeviceId="anime-smoke", Version="1.0"')


def api(method, path, body=None, token="", timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json", "Authorization": AUTH}
    if token:
        headers["Authorization"] = f'{AUTH}, Token="{token}"'
    request = urllib.request.Request(f"{BASE}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()[:200]
    except Exception as error:  # noqa: BLE001 - connection refused while starting
        return 0, str(error)


status, _ = api("GET", "/Startup/User")
# /System/Info/Public answers before the app is ready: a fresh container returns
# 503 here for a few seconds. Answering "not ready" must not be read as "wizard
# already completed", or the next login is a guaranteed 401.
deadline = time.time() + 120
while status not in (200, 401, 403) and time.time() < deadline:
    time.sleep(2)
    status, _ = api("GET", "/Startup/User")
if status not in (200, 401, 403):
    sys.exit(f"the startup endpoints never answered (HTTP {status})")
if status == 200:
    api("POST", "/Startup/Configuration",
        {"UICulture": "pt-BR", "MetadataCountryCode": "BR",
         "PreferredMetadataLanguage": "pt"})
    created, detail = api("POST", "/Startup/User", {"Name": USER, "Password": PASSWORD})
    if created not in (200, 204):
        sys.exit(f"could not create the admin: HTTP {created} {detail}")
    api("POST", "/Startup/Complete")

token = ""
for _ in range(15):
    status, body = api("POST", "/Users/AuthenticateByName", {"Username": USER, "Pw": PASSWORD})
    if status in (200, 201) and isinstance(body, dict) and body.get("AccessToken"):
        token = body["AccessToken"]
        break
    time.sleep(2)
if not token:
    sys.exit(f"could not log in as {USER}: HTTP {status}")

status, folders = api("GET", "/Library/VirtualFolders", token=token)
existing = {row.get("Name") for row in folders} if isinstance(folders, list) else set()
for name, path in (("SmokeCopy", "/animes"), ("SmokeLinks", "/links")):
    if name in existing:
        continue
    query = urllib.parse.urlencode(
        {"name": name, "collectionType": "tvshows", "refreshLibrary": "true", "paths": path}
    )
    created, detail = api("POST", f"/Library/VirtualFolders?{query}",
                          {"LibraryOptions": {}}, token=token)
    if created not in (200, 204):
        sys.exit(f"could not create library {name}: HTTP {created} {detail}")


def find_key():
    status, keys = api("GET", "/Auth/Keys", token=token)
    if isinstance(keys, dict):
        for item in keys.get("Items") or []:
            if item.get("AppName") == "anime-smoke" and item.get("AccessToken"):
                return item["AccessToken"]
    return ""


key = find_key()
if not key:
    api("POST", "/Auth/Keys?app=anime-smoke", token=token)
    key = find_key()
if not key:
    sys.exit("could not create the API key")
print(key)
PY
	) || fail jellyfin "Jellyfin provisioning failed"
	[ -n "$JF_KEY" ] || fail jellyfin "Jellyfin returned an empty API key"
	ok "jellyfin ($JF_IMAGE on 127.0.0.1:$JF_PORT: libraries SmokeCopy -> $COPY_LIBRARY, SmokeLinks -> $MEDIA_LINKS)"

	refresh_jellyfin() {
		curl -fsS -X POST "http://127.0.0.1:$JF_PORT/Library/Refresh" \
			-H "Authorization: MediaBrowser Token=\"$JF_KEY\"" >/dev/null 2>&1 || true
	}

	wait_jellyfin_series() { # <title> <timeout seconds>
		JF_BASE="http://127.0.0.1:$JF_PORT" JF_KEY="$JF_KEY" JF_TITLE="$1" JF_WAIT="$2" \
			python3 - <<'PY' || return 1
"""Poll until Jellyfin reports the series with at least one episode."""
import json
import os
import sys
import time
import urllib.request

base = os.environ["JF_BASE"].rstrip("/")
key = os.environ["JF_KEY"]
title = os.environ["JF_TITLE"]
deadline = time.time() + int(os.environ["JF_WAIT"])
headers = {"Authorization": f'MediaBrowser Token="{key}"'}


def get(path):
    with urllib.request.urlopen(urllib.request.Request(base + path, headers=headers),
                                timeout=15) as response:
        return json.load(response)


while time.time() < deadline:
    try:
        series = get("/Items?Recursive=true&IncludeItemTypes=Series&Fields=Path&Limit=1000")
        for item in series.get("Items") or []:
            path = (item.get("Path") or "").rstrip("/")
            if title not in {item.get("Name"), path.rsplit("/", 1)[-1]}:
                continue
            episodes = get("/Items?Recursive=true&IncludeItemTypes=Episode"
                           f"&SeriesId={item.get('Id')}&Fields=SeriesId&Limit=1000")
            items = episodes.get("Items") or []
            if any("SeriesId" in row for row in items):
                count = sum(1 for row in items if row.get("SeriesId") == item.get("Id"))
            else:
                count = int(episodes.get("TotalRecordCount") or len(items))
            if count >= 1:
                sys.exit(0)
    except Exception:  # noqa: BLE001 - a scan in progress answers inconsistently
        pass
    time.sleep(3)
sys.exit(1)
PY
	}

	refresh_jellyfin
	wait_jellyfin_series "$COPY_TITLE" 120 ||
		fail jellyfin "Jellyfin did not index $COPY_TITLE within 120s"
	ok "jellyfin indexed the copy tree ($COPY_TITLE)"

	bash "$SMOKE" --library "$COPY_LIBRARY" --db "$DB" \
		--series "$COPY_TITLE" --jellyfin "http://127.0.0.1:$JF_PORT" --jellyfin-key "$JF_KEY" ||
		fail "smoke copy" "smoke-stack.sh rejected the copy-mode library"
	ok "smoke copy (scripts/smoke-stack.sh: layout, numbering, uniqueness and counts all green)"
else
	printf '[e2e-inplace] --skip-jellyfin: the count comparison is skipped\n'
	bash "$SMOKE" --library "$COPY_LIBRARY" --db "$DB" --series "$COPY_TITLE" --skip-counts ||
		fail "smoke copy" "smoke-stack.sh rejected the copy-mode library"
	ok "smoke copy (structure only, counts skipped)"
fi

# ============================ 2. in-place leg =======================================
API_PORT=$(free_port)
start_api 1 /smoke/library-inplace
wait_for_schema
seed_series "$INPLACE_TITLE" 990000002 smoke-inplace "$INPLACE_HASH"

RAW_INODE_BEFORE=$(stat -c '%d:%i' "$INPLACE_SOURCE")
RAW_SHA_BEFORE=$(sha256sum "$INPLACE_SOURCE" | cut -d' ' -f1)
# Transmission reports the parent download dir (the series folder), not the
# torrent's own child folder: the locator is expected to pick `Batch 01` itself.
post_completion smoke-inplace "$INPLACE_HASH" "$INPLACE_BATCH" "/smoke/library-inplace/$INPLACE_TITLE"

LINK_TARGET="$MEDIA_LINKS/$INPLACE_TITLE/$INPLACE_TITLE - S01E01 - Episode 1.mkv"
[ -f "$INPLACE_SOURCE" ] || fail "in-place leg" "the raw library file disappeared: $INPLACE_SOURCE"
[ -f "$LINK_TARGET" ] || fail "in-place leg" "the media view has no canonical link: $LINK_TARGET"
[ "$(stat -c '%d:%i' "$INPLACE_SOURCE")" = "$RAW_INODE_BEFORE" ] ||
	fail "in-place leg" "the library file was replaced (inode changed) instead of kept"
[ "$(sha256sum "$INPLACE_SOURCE" | cut -d' ' -f1)" = "$RAW_SHA_BEFORE" ] ||
	fail "in-place leg" "the library file bytes changed"
[ "$(stat -c '%d:%i' "$LINK_TARGET")" = "$RAW_INODE_BEFORE" ] ||
	fail "in-place leg" "the canonical link is not the same inode as the library file (copy, not link)"
[ "$(sha256sum "$LINK_TARGET" | cut -d' ' -f1)" = "$RAW_SHA_BEFORE" ] ||
	fail "in-place leg" "the canonical link reads different bytes"
[ "$(sqlite3 "$DB" "SELECT method FROM episode_files WHERE path = '/smoke/library-inplace/$INPLACE_TITLE/$INPLACE_BATCH/$INPLACE_RAW';")" = none ] ||
	fail "in-place leg" "episode_files.method is not 'none' for the in-place path"
ok "in-place leg (ANIME_INPLACE=1: raw $INPLACE_TITLE/$INPLACE_BATCH/$INPLACE_RAW kept, inode $(printf '%s' "$RAW_INODE_BEFORE" | cut -d: -f2), method none; canonical link $INPLACE_TITLE - S01E01 - Episode 1.mkv shares the inode)"

if [ "$SKIP_JELLYFIN" -eq 0 ]; then
	refresh_jellyfin
	wait_jellyfin_series "$INPLACE_TITLE" 120 ||
		fail jellyfin "Jellyfin did not index the canonical link farm for $INPLACE_TITLE within 120s"
	ok "jellyfin indexed the link farm ($INPLACE_TITLE, from MEDIA_LINKS_DIR)"

	# The expected finding: the raw in-place tree is what the media server cannot
	# use. Smoke must say so, and the lines are printed verbatim.
	if RAW_SMOKE=$(bash "$SMOKE" --library "$INPLACE_LIBRARY" --db "$DB" \
		--series "$INPLACE_TITLE" --jellyfin "http://127.0.0.1:$JF_PORT" --jellyfin-key "$JF_KEY" 2>&1); then
		fail "in-place finding" "smoke-stack.sh passed the raw in-place tree, which is the layout it exists to reject"
	fi
	printf '%s\n' "$RAW_SMOKE" | sed 's/^/    /'
	printf '%s\n' "$RAW_SMOKE" | grep -q '^VIOLATION: depth 3 > 2:' ||
		fail "in-place finding" "smoke-stack.sh failed the raw tree without naming the depth violation"
	ok "in-place finding (smoke-stack.sh rejects the raw tree: depth 3 > 2, and the DB/Jellyfin counts above)"

	bash "$SMOKE" --library "$MEDIA_LINKS" --db "$DB" \
		--series "$INPLACE_TITLE" --jellyfin "http://127.0.0.1:$JF_PORT" --jellyfin-key "$JF_KEY" ||
		fail "smoke links" "smoke-stack.sh rejected the canonical link farm"
	ok "smoke links (the link farm passes layout, numbering, uniqueness and counts)"
else
	bash "$SMOKE" --library "$MEDIA_LINKS" --db "$DB" --series "$INPLACE_TITLE" --skip-counts ||
		fail "smoke links" "smoke-stack.sh rejected the canonical link farm"
	ok "smoke links (structure only, counts skipped)"
fi

printf 'E2E-INPLACE: PASS\n'
