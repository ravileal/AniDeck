#!/usr/bin/env bash
# Does the running player speak the contract this repo drives?
#
# The api (and the web behind it) talks to the player's HTTP surface: `/api/torrents`,
# `/hls/…`, `subtitle-info`, `translate`, `/api/progress`. A player built from a different
# revision of that surface fails at playback time, deep inside a request — this script moves
# the verdict to one curl: it reads `GET /api/health` and compares the two numbers the player
# publishes about itself.
#
#   contract  integer revision of the HTTP surface (the player's CONTRACT file)
#   version   the release the running image was cut from (`vX.Y.Z`)
#
# Usage:
#   bash scripts/check-player-contract.sh                     # default sandbox, minimum contract 1
#   PLAYER_URL=http://host:port bash scripts/check-player-contract.sh
#   PLAYER_CONTRACT_MIN=2 bash scripts/check-player-contract.sh
#
# Environment:
#   PLAYER_URL            base URL (default http://127.0.0.1:8498 — the sandbox player)
#   PLAYER_CONTRACT_MIN   minimum acceptable `contract` (default 1)
#   PLAYER_TOKEN          token sent as X-Player-Token; empty = read from infra/sandbox/.env,
#                         and empty there too = send none (a tokenless player)
#   PLAYER_ENV_FILE       where to read PLAYER_TOKEN from (default infra/sandbox/.env)
#   PLAYER_TIMEOUT        seconds for the request (default 5)
#
# Exit codes, and the gate depends on the difference:
#   0  the player answers and speaks a contract >= the minimum: `player contract ok: vX.Y.Z (contract N)`
#   1  the player ANSWERS but the answer is unusable (no `version`, no/invalid `contract`, or a
#      contract below the minimum) — real drift, always a failure
#   2  the player did not answer at all (down, wrong URL, network) — the caller decides; the
#      gate treats it as a warning unless PLAYER_CONTRACT_STRICT=1
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)

PLAYER_URL=${PLAYER_URL:-http://127.0.0.1:8498}
PLAYER_CONTRACT_MIN=${PLAYER_CONTRACT_MIN:-1}
PLAYER_TIMEOUT=${PLAYER_TIMEOUT:-5}
PLAYER_ENV_FILE=${PLAYER_ENV_FILE:-$REPO_ROOT/infra/sandbox/.env}

fail() {
	printf 'player contract FAIL: %s\n' "$*" >&2
	exit 1
}
unreachable() {
	printf 'player contract: %s\n' "$*" >&2
	exit 2
}

case "$PLAYER_CONTRACT_MIN" in
'' | *[!0-9]*) fail "PLAYER_CONTRACT_MIN='$PLAYER_CONTRACT_MIN' is not a non-negative integer" ;;
esac
command -v curl >/dev/null 2>&1 || fail 'curl is not installed (it is the only dependency)'
command -v python3 >/dev/null 2>&1 || fail 'python3 is not installed (it parses the JSON answer)'

# The token is a secret: it never reaches stdout, and the URL we print on failure carries no
# query string. The health route is token-free in the player we know, but a player may require
# it, so the header goes out whenever we have a value.
if [ -z "${PLAYER_TOKEN:-}" ] && [ -f "$PLAYER_ENV_FILE" ]; then
	PLAYER_TOKEN=$(sed -n 's/^PLAYER_TOKEN=//p' "$PLAYER_ENV_FILE" | tail -n 1)
fi

BASE=${PLAYER_URL%/}
BODY_FILE=$(mktemp)
trap 'rm -f "$BODY_FILE"' EXIT

# The header goes only when there is a token; in an array so a value with a space cannot split
# into two arguments. `bash` >= 4.4 is the floor of this repo's scripts.
AUTH=()
[ -n "${PLAYER_TOKEN:-}" ] && AUTH=(-H "X-Player-Token: $PLAYER_TOKEN")

# --fail would throw away the body of a 4xx, and the body is where the reason lives; the status
# code is kept in a separate file so a non-2xx is reported as an answer, not as silence.
STATUS=$(
	curl -sS --max-time "$PLAYER_TIMEOUT" \
		-H 'Accept: application/json' \
		"${AUTH[@]+"${AUTH[@]}"}" \
		-o "$BODY_FILE" -w '%{http_code}' \
		"$BASE/api/health" 2>/dev/null
) || unreachable "no answer from $BASE/api/health within ${PLAYER_TIMEOUT}s — is the player up? (set PLAYER_URL to point elsewhere)"

case "$STATUS" in
2[0-9][0-9]) ;;
000) unreachable "no answer from $BASE/api/health — is the player up? (set PLAYER_URL to point elsewhere)" ;;
401 | 403) fail "$BASE/api/health answered HTTP $STATUS: the token was refused — check PLAYER_TOKEN (env) or $PLAYER_ENV_FILE" ;;
*) fail "$BASE/api/health answered HTTP $STATUS: $(head -c 200 "$BODY_FILE" | tr '\n' ' ')" ;;
esac

# One parser for the whole verdict: the shape check, the two numbers and the message text stay
# in one place, and a body that is not JSON is reported as such instead of crashing the gate.
python3 - "$BODY_FILE" "$PLAYER_CONTRACT_MIN" <<'PY'
import json
import sys

path, minimum_raw = sys.argv[1], sys.argv[2]
minimum = int(minimum_raw)

try:
    with open(path, "r", encoding="utf-8") as fh:
        payload = json.load(fh)
except (OSError, ValueError) as exc:
    print("player contract FAIL: /api/health did not answer JSON (%s)" % exc, file=sys.stderr)
    sys.exit(1)

if not isinstance(payload, dict):
    print("player contract FAIL: /api/health answered %s, not an object"
          % type(payload).__name__, file=sys.stderr)
    sys.exit(1)

raw_version = payload.get("version")
version = raw_version.strip() if isinstance(raw_version, str) else ""
if not version:
    print("player contract FAIL: /api/health has no 'version' — this player does not say which "
          "release it is (image predates the versioned health route?). Pull the published image "
          "or set PLAYER_VERSION and restart the player.", file=sys.stderr)
    sys.exit(1)

raw_contract = payload.get("contract")
if raw_contract is None:
    print("player contract FAIL: /api/health has no 'contract' — this player does not say which "
          "revision of the HTTP surface it speaks (version %s). Pull the published image." % version,
          file=sys.stderr)
    sys.exit(1)
try:
    # bool is an int in Python: true/false is not a contract number.
    if isinstance(raw_contract, bool):
        raise TypeError
    contract = int(raw_contract)
except (TypeError, ValueError):
    print("player contract FAIL: /api/health reports contract=%r of %s; it must be an integer "
          "(got version %s)" % (raw_contract, type(raw_contract).__name__, version), file=sys.stderr)
    sys.exit(1)

if contract < 0:
    print("player contract FAIL: /api/health reports a negative contract (%d)" % contract,
          file=sys.stderr)
    sys.exit(1)

if contract < minimum:
    print("player contract FAIL: player speaks contract %d, this repo needs >= %d "
          "(version %s). Update the player: PLAYER_VERSION=<newer tag> up -d player."
          % (contract, minimum, version), file=sys.stderr)
    sys.exit(1)

label = version if version[0] in "vV" else "v" + version
print("player contract ok: %s (contract %d)" % (label, contract))
PY
