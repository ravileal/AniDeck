#!/usr/bin/env bash
# ============================================================================
# Stack smoke — what the importer wrote is what the media servers must parse.
#
# scripts/e2e-sandbox.sh proves the *copy* import path hop by hop and stops at
# "Jellyfin lists this one file". It never looks at the tree as a whole, so two
# failures stay invisible: a file placed where the library layout cannot be
# parsed, and a file Jellyfin silently refused to index. Both have happened —
# an in-place download keeps the torrent's raw name inside a batch subfolder,
# and every signal stays green.
#
# This walks the library root and asserts four properties:
#
#   1. depth     every video sits at <library>/<series>/<file> (<= 2 components
#                below the root). A batch subfolder adds a third.
#   2. numbering its name parses to (season, episode) with the grammar the media
#                server uses: SxxEyy, 1x01, or a bare " - NN".
#   3. unique    one file per (series, season, episode); two files with
#                different numbering for one episode is the classic duplicate.
#   4. counts    the series' episode_files rows equal the episodes Jellyfin
#                reports for the same series; on a mismatch both numbers print.
#                A run that cannot read the key FAILS instead of skipping: a
#                library check without the media server proves half a contract.
#   5. rows      every episode_files row of a series present in this root names
#                a file that is actually in its folder. A row left behind by a
#                rename, a delete or an api pointed at a different LIBRARY_PATH
#                is named here instead of hiding behind an equal count.
#
# Exit 0 with `SMOKE: PASS`; exit 1 with one `VIOLATION:` line per problem.
#
# Usage: bash scripts/smoke-stack.sh [options]
#   --library DIR        library root (default: SANDBOX_LIBRARY from
#                        infra/sandbox/.env, else the sandbox path)
#   --db FILE            api SQLite file (default: infra/sandbox/data/api/
#                        anime-tracker.db)
#   --series TITLE       only check this series (romaji title, exact)
#   --jellyfin URL       Jellyfin base URL (default: from JELLYFIN_PORT/BIND)
#   --jellyfin-key KEY   Jellyfin API key (default: JELLYFIN_API_KEY in .env)
#   --skip-counts        skip the DB<->Jellyfin comparison (structure only); the
#                        only way to run without counts. Without the flag a
#                        missing Jellyfin key is a VIOLATION, never a silent pass.
# ============================================================================
set -euo pipefail

ORIGINAL_PWD=$PWD

usage() {
	awk 'NR == 1 { next } /^set -euo pipefail/ { exit } /^# =+$/ { next } { sub(/^# ?/, ""); print }' "$0"
}

LIBRARY=
DB_PATH=
SERIES=
JELLYFIN_URL=
JELLYFIN_KEY=
SKIP_COUNTS=0

while [ "$#" -gt 0 ]; do
	case "$1" in
	--library) LIBRARY=${2:?--library needs a directory}; shift 2 ;;
	--db) DB_PATH=${2:?--db needs a file}; shift 2 ;;
	--series) SERIES=${2:?--series needs a title}; shift 2 ;;
	--jellyfin) JELLYFIN_URL=${2:?--jellyfin needs a URL}; shift 2 ;;
	--jellyfin-key) JELLYFIN_KEY=${2:?--jellyfin-key needs a key}; shift 2 ;;
	--skip-counts) SKIP_COUNTS=1; shift ;;
	-h | --help) usage; exit 0 ;;
	*) printf 'SMOKE: FAIL args (unknown argument: %s)\n' "$1" >&2; exit 1 ;;
	esac
done

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)

# The stack's .env is untracked, so a worktree of this repo has none. Read it (and default the DB
# path) from the main worktree, where the sandbox actually runs; otherwise a run from a worktree
# quietly lost the key and the live DB, and `SMOKE: PASS` was printed with counts never compared.
CONFIG_ROOT=$REPO_ROOT
if [ ! -f "$CONFIG_ROOT/infra/sandbox/.env" ]; then
	common_dir=$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
	if [ -n "$common_dir" ]; then
		candidate=$(cd "$common_dir/.." 2>/dev/null && pwd || true)
		if [ -n "$candidate" ] && [ -f "$candidate/infra/sandbox/.env" ]; then
			CONFIG_ROOT=$candidate
		fi
	fi
fi
ENV_FILE="$CONFIG_ROOT/infra/sandbox/.env"

env_get() {
	local key=$1 fallback=$2 value=
	if [ -f "$ENV_FILE" ]; then
		value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
	fi
	printf '%s' "${value:-$fallback}"
}

command -v python3 >/dev/null || { printf 'SMOKE: FAIL bootstrap (python3 is not installed)\n' >&2; exit 1; }

# Relative paths are resolved from where the caller stood, not from the repo.
absolute() {
	case "$1" in
	/*) printf '%s' "$1" ;;
	*) printf '%s/%s' "$ORIGINAL_PWD" "$1" ;;
	esac
}

LIBRARY=${LIBRARY:-$(env_get SANDBOX_LIBRARY /mnt/hdd/anime-tracker-sandbox/animes)}
DB_PATH=${DB_PATH:-$(env_get SANDBOX_DB "$CONFIG_ROOT/infra/sandbox/data/api/anime-tracker.db")}
LIBRARY=$(absolute "$LIBRARY")
DB_PATH=$(absolute "$DB_PATH")

if [ -z "$JELLYFIN_URL" ]; then
	JELLYFIN_BIND=$(env_get JELLYFIN_BIND 127.0.0.1)
	JELLYFIN_PORT=$(env_get JELLYFIN_PORT 8496)
	[ "$JELLYFIN_BIND" = "0.0.0.0" ] && JELLYFIN_BIND=127.0.0.1
	JELLYFIN_URL="http://$JELLYFIN_BIND:$JELLYFIN_PORT"
fi
JELLYFIN_KEY=${JELLYFIN_KEY:-$(env_get JELLYFIN_API_KEY '')}

SMOKE_LIBRARY=$LIBRARY \
	SMOKE_DB=$DB_PATH \
	SMOKE_SERIES=$SERIES \
	SMOKE_JELLYFIN_URL=$JELLYFIN_URL \
	SMOKE_JELLYFIN_KEY=$JELLYFIN_KEY \
	SMOKE_SKIP_JELLYFIN=$SKIP_COUNTS \
	python3 - <<'PY'
"""Walk the library and compare it with the DB and Jellyfin.

Exit 0 only when every property in the header holds; every failure is one line
naming the file, episode or series it is about.
"""
import json
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(os.environ["SMOKE_LIBRARY"]).resolve()
DB_PATH = os.environ.get("SMOKE_DB", "").strip()
SERIES_FILTER = os.environ.get("SMOKE_SERIES", "").strip()
JELLYFIN_URL = os.environ.get("SMOKE_JELLYFIN_URL", "").strip().rstrip("/")
JELLYFIN_KEY = os.environ.get("SMOKE_JELLYFIN_KEY", "").strip()
SKIP_COUNTS = os.environ.get("SMOKE_SKIP_JELLYFIN", "") == "1"

VIDEO_EXTENSIONS = {
    ".mkv", ".mp4", ".avi", ".m4v", ".mov", ".webm",
    ".ts", ".m2ts", ".wmv", ".mpg", ".mpeg", ".flv",
}

# The media-server grammar, same as the indexer parser's file rules:
# SxxEyy (the canonical form the importer writes), 1x01, or a bare " - NN"
# (what a raw torrent keeps, e.g. "[Erai-raws] Mono - 01 (1920x1080 ...)").
SXXEXX = re.compile(r"(?i)(?<![a-z0-9])s(\d{1,2})[\s._-]*e(\d{1,4})(?![a-z0-9])")
NXM = re.compile(r"(?i)(?<![a-z0-9])(\d{1,2})x(\d{1,4})(?![a-z0-9])")
DASH = re.compile(r"(?i)\s-\s+(\d{1,4})(?:v\d+)?(?=$|[\s\[\]()._-])")

violations = []


def violation(message):
    violations.append(message)


def numbering(name):
    """(season, episode) the media server would read from this file name."""
    stem = Path(name).stem
    match = SXXEXX.search(stem)
    if match:
        return int(match.group(1)), int(match.group(2))
    match = NXM.search(stem)
    if match:
        return int(match.group(1)), int(match.group(2))
    match = DASH.search(stem)
    if match:
        return 1, int(match.group(1))
    return None


def sanitize(value):
    """The importer's folder name for a romaji title (naming.ts `sanitizeSegment`)."""
    cleaned = re.sub(r'[/\\:*?"<>|]', "-", value or "")
    return re.sub(r"\s+", " ", cleaned).strip()


def videos_under(root):
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for filename in sorted(filenames):
            if Path(filename).suffix.lower() in VIDEO_EXTENSIONS:
                found.append(Path(dirpath, filename).relative_to(root))
    return found


if not ROOT.is_dir():
    violation(f"library root {ROOT} does not exist or is not a directory")
    videos = []
else:
    videos = videos_under(ROOT)

# 1 + 2: depth and numbering
deep = 0
unparsed = 0
episodes = {}
for relative in videos:
    if len(relative.parts) > 2:
        deep += 1
        violation(f"depth {len(relative.parts)} > 2: {relative}")
    parsed = numbering(relative.name)
    if parsed is None:
        unparsed += 1
        violation(f"no episode number (SxxEyy, NxNN or ' - NN'): {relative}")
        continue
    series_folder = relative.parts[0] if len(relative.parts) >= 2 else "(root)"
    episodes.setdefault((series_folder, parsed[0], parsed[1]), []).append(relative)

if videos and deep == 0:
    print(f"ok: layout ({len(videos)} videos, all at depth <= 2)")
if videos and unparsed == 0:
    print(f"ok: numbering ({len(videos)} videos parse to (season, episode))")
if not videos:
    print("ok: layout (no videos found)")

# 3: one file per (series, season, episode)
duplicates = {key: paths for key, paths in episodes.items() if len(paths) > 1}
for (series_folder, season, episode), paths in sorted(duplicates.items()):
    joined = " | ".join(str(path) for path in paths)
    violation(f"duplicate episode S{season:02d}E{episode:02d} in {series_folder}: {joined}")
if not duplicates and videos:
    print("ok: uniqueness (one file per episode)")

# 4a: every episode_files row of a series in this root names a file in its folder.
if DB_PATH and Path(DB_PATH).is_file():
    connection = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    rows = connection.execute(
        "SELECT s.title_romaji, COUNT(DISTINCT f.episode_id) "
        "FROM series s "
        "LEFT JOIN episodes e ON e.series_id = s.id "
        "LEFT JOIN episode_files f ON f.episode_id = e.id "
        "GROUP BY s.id "
        "ORDER BY s.title_romaji"
    ).fetchall()
    file_rows = connection.execute(
        "SELECT s.title_romaji, f.path "
        "FROM episode_files f "
        "JOIN episodes e ON e.id = f.episode_id "
        "JOIN series s ON s.id = e.series_id "
        "ORDER BY s.id, f.id"
    ).fetchall()
    connection.close()
else:
    rows = []
    file_rows = []
    if not SKIP_COUNTS:
        violation(f"api database {DB_PATH or '(unset)'} does not exist")

present = {relative.parts[0] for relative in videos if len(relative.parts) >= 2}
stale_rows = 0
rows_checked = 0
for title, row_path in file_rows:
    folder = sanitize(title)
    if folder not in present:
        continue
    if SERIES_FILTER and sanitize(SERIES_FILTER) != folder:
        continue
    rows_checked += 1
    name = Path(row_path).name
    if not (ROOT / folder / name).is_file():
        stale_rows += 1
        violation(
            f'database file row for "{title}": {name} is not in {folder}/ '
            "(renamed, deleted, or indexed against another library root)"
        )
if rows_checked and stale_rows == 0:
    print(f"ok: file rows ({rows_checked} row(s) resolve inside the library)")

by_folder = {sanitize(title): (title, count) for title, count in rows}
checked = 0

if not SKIP_COUNTS and not JELLYFIN_KEY:
    violation(
        "counts not checked: no Jellyfin API key (pass --jellyfin-key, or --skip-counts "
        "to skip the media-server half on purpose)"
    )

if not SKIP_COUNTS and videos and JELLYFIN_KEY:
    def jellyfin(path):
        request = urllib.request.Request(
            f"{JELLYFIN_URL}{path}",
            headers={"Authorization": f'MediaBrowser Token="{JELLYFIN_KEY}"'},
        )
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.load(response)

    try:
        series_payload = jellyfin(
            "/Items?Recursive=true&IncludeItemTypes=Series&Fields=Path&Limit=1000"
        )
        jellyfin_series = series_payload.get("Items") or []
    except Exception as error:  # noqa: BLE001 - one line is the contract
        violation(f"Jellyfin at {JELLYFIN_URL} is unreachable: {error}")
        jellyfin_series = []
    else:
        folders = {relative.parts[0] for relative in videos if len(relative.parts) >= 2}
        for folder in sorted(folders):
            if SERIES_FILTER and sanitize(SERIES_FILTER) != sanitize(folder):
                continue
            title, db_count = by_folder.get(sanitize(folder), (None, 0))
            if title is None:
                count = sum(1 for rel in videos if len(rel.parts) >= 2 and rel.parts[0] == folder)
                violation(
                    f"library folder \"{folder}\" holds {count} video(s) "
                    "but no series row in the database"
                )
                continue
            if db_count == 0:
                count = sum(1 for rel in videos if len(rel.parts) >= 2 and rel.parts[0] == folder)
                violation(
                    f"counts ({title}): database 0 files != {count} video(s) in \"{folder}\""
                )
                continue

            candidates = []
            for item in jellyfin_series:
                name = sanitize(item.get("Name") or "")
                path_name = sanitize((item.get("Path") or "").rstrip("/").rsplit("/", 1)[-1])
                if sanitize(title) in (name, path_name):
                    candidates.append(item)
            # A sanitised folder can win over a metadata-rewritten Name; the
            # path basename is the one the importer controls.
            chosen = next(
                (
                    item
                    for item in candidates
                    if sanitize((item.get("Path") or "").rstrip("/").rsplit("/", 1)[-1])
                    == sanitize(title)
                ),
                candidates[0] if candidates else None,
            )

            if chosen is None:
                violation(
                    f"counts ({title}): database {db_count} != Jellyfin 0 "
                    f"(Jellyfin lists no Series for \"{folder}\")"
                )
                continue

            try:
                episode_payload = jellyfin(
                    "/Items?Recursive=true&IncludeItemTypes=Episode"
                    f"&SeriesId={chosen.get('Id')}&Fields=SeriesId&Limit=10000"
                )
            except Exception as error:  # noqa: BLE001
                violation(f"counts ({title}): Jellyfin episode query failed: {error}")
                continue
            items = episode_payload.get("Items") or []
            if any("SeriesId" in item for item in items):
                jellyfin_count = sum(
                    1 for item in items if item.get("SeriesId") == chosen.get("Id")
                )
            else:
                jellyfin_count = int(episode_payload.get("TotalRecordCount") or len(items))

            checked += 1
            if db_count != jellyfin_count:
                violation(
                    f"counts ({title}): database {db_count} != Jellyfin {jellyfin_count}"
                )
            else:
                print(f"ok: counts ({title}: database {db_count} = Jellyfin {jellyfin_count})")

        if SERIES_FILTER and checked == 0 and not violations:
            violation(f"series \"{SERIES_FILTER}\" has no folder with videos in {ROOT}")
        if checked == 0 and not SERIES_FILTER and not violations:
            print("ok: counts (no imported series in this library root)")
elif SKIP_COUNTS and videos:
    print("warn: counts skipped (no Jellyfin URL/key or --skip-counts)")

if violations:
    for message in violations:
        print(f"VIOLATION: {message}")
    print(f"SMOKE: FAIL {len(violations)} violation(s)")
    sys.exit(1)

print("SMOKE: PASS")
PY
