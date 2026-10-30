#!/bin/sh
# Transmission "torrent done" hook for the anime-tracker sandbox.
#
# Enabled by infra/sandbox/transmission/settings.template.json
# (script-torrent-done-enabled / script-torrent-done-filename) and executed by
# transmission-daemon with the TR_TORRENT_* environment of the finished torrent.
#
# Contract (plan §5): turn a finished download into a hub event by POSTing one JSON
# body to the transmission producer route. The hub maps it to `download.completed`.
# This script is a notification, not a transaction: it logs exactly one line and always
# exits 0, because a non-zero exit only adds noise to the transmission log — the hub is
# the retry point, and the app's importer is idempotent by info hash.
#
# POSIX sh: no bashisms, no jq (the container has curl + coreutils only).

set -u

HUB_INGEST_URL="${HUB_INGEST_URL:-http://hub:8095/ingest?origem=transmission}"
LOG_TAG="on-torrent-done"

hash="${TR_TORRENT_HASH:-}"
name="${TR_TORRENT_NAME:-}"
dir="${TR_TORRENT_DIR:-}"

if [ -z "$hash" ]; then
	echo "$LOG_TAG: TR_TORRENT_HASH is empty, nothing sent to $HUB_INGEST_URL"
	exit 0
fi

# Minimal JSON string escaping: backslash, double quote, and control characters.
json_escape() {
	printf '%s' "$1" \
		| sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
		| tr -d '\000-\037'
}

payload=$(printf '{"event":"torrent-done","hash":"%s","name":"%s","dir":"%s"}' \
	"$(json_escape "$hash")" \
	"$(json_escape "$name")" \
	"$(json_escape "$dir")")

# --max-time 10 bounds the hook: a hung hub must never stall transmission's queue loop.
response=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' \
	-X POST \
	-H 'content-type: application/json' \
	--data "$payload" \
	"$HUB_INGEST_URL" 2>&1) || response="curl-error"

echo "$LOG_TAG: hash=$hash name=$name http=$response"

exit 0
