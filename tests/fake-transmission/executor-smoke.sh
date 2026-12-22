#!/usr/bin/env bash
# ============================================================
# executor-smoke.sh — opt-in smoke of the REAL executor scripts against the fake
# Transmission server.
#
# This script is NOT part of scripts/gate.sh: it needs Docker, the executor
# image and the media-stack scripts. It never builds an image, never touches
# compose/production and only runs disposable containers on the host network
# against a fake server bound to an ephemeral loopback port.
#
# Usage:
#   bash tests/fake-transmission/executor-smoke.sh
#
# Environment:
#   HUB_EXECUTOR_IMAGE   image to run (default: hub-executor:local)
#   HUB_SCRIPTS_DIR      media-stack executor scripts mounted at /scripts:ro
#                        (default: /home/ravi/projects/media-stack/executor/scripts)
#
# Cases (plan Task 7):
#   1. season-pack-12 narrows to episodes [2,4] and leaves a neighbor untouched
#   2. pack-missing-e08-duplicate-e18 exits 3, paused, no selection applied
#   3. duplicate-same-episode baseline: both E03 files wanted + ambiguous log
#   4. metadata-delayed (afterGets 2) waits, selects E01 and exits 0
#   5. metadata-timeout exits 3, paused, no file selection
#   6. add-duplicate reuses the existing torrent, narrows and labels it, exits 0
#   7. torrent-health.sh reports no_peers/missing read-only, no mutating RPC
#
# Prints EXECUTOR_SMOKE: PASS only when every case passes; exits non-zero with
# EXECUTOR_SMOKE: FAIL on the first failure.
# ============================================================
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/../.." && pwd)
HUB_SCRIPTS_DIR="${HUB_SCRIPTS_DIR:-/home/ravi/projects/media-stack/executor/scripts}"
IMAGE="${HUB_EXECUTOR_IMAGE:-hub-executor:local}"
RUN_ID="$$-$(date +%s)"
LABEL="anideck-smoke"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/fake-transmission-smoke.XXXXXX")"

CONTAINERS=()
FAKE_PID=""
FAKE_URL=""
FAKE_PORT=""
LAST_OUT=""
LAST_ERR=""
LAST_RC=0

fail() {
  echo "EXECUTOR_SMOKE: FAIL $*" >&2
  exit 1
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [ -n "${FAKE_PID:-}" ] && kill -0 "$FAKE_PID" 2>/dev/null; then
    kill -TERM "$FAKE_PID" 2>/dev/null
    sleep 0.2
    kill -KILL "$FAKE_PID" 2>/dev/null
  fi
  if [ -n "${FAKE_PID:-}" ]; then
    wait "$FAKE_PID" 2>/dev/null
  fi
  for name in ${CONTAINERS[@]+"${CONTAINERS[@]}"}; do
    docker rm -f "$name" >/dev/null 2>&1
  done
  rm -rf "$TMP"
  exit "$rc"
}
trap cleanup EXIT INT TERM

# ---------- preflight: fail clearly, never build or mutate anything ----------
for bin in node docker curl; do
  command -v "$bin" >/dev/null 2>&1 || fail "missing required host binary: $bin"
done
[ -d "$HUB_SCRIPTS_DIR" ] || fail "executor scripts directory not found: $HUB_SCRIPTS_DIR"
for required in transmission-add.sh torrent-health.sh lib/episode-files.sh lib/info-hash.sh; do
  [ -f "$HUB_SCRIPTS_DIR/$required" ] || fail "missing executor script: $HUB_SCRIPTS_DIR/$required"
done
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  fail "docker image not found: $IMAGE (set HUB_EXECUTOR_IMAGE; this smoke never builds images)"
fi

# ---------- assertion helper (single embedded Node script) ----------
cat > "$TMP/checks.cjs" <<'NODE'
const fs = require("node:fs");
const assert = require("node:assert/strict");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readText = (file) => fs.readFileSync(file, "utf8");

const torrentByHash = (state, hash) => {
  const torrent = state.torrents.find((item) => item.infoHash === hash);
  assert.ok(torrent, `torrent ${hash} must exist in fake state`);
  return torrent;
};
const wantedIndices = (torrent) =>
  torrent.fileStats
    .map((stat, index) => (stat.wanted ? index : -1))
    .filter((index) => index >= 0);
const methods = (state) => state.calls.map((call) => call.method);
const countMethod = (state, method) =>
  methods(state).filter((value) => value === method).length;
const callsOf = (state, method) =>
  state.calls.filter((call) => call.method === method);

const MUTATING = new Set([
  "torrent-add",
  "torrent-set",
  "torrent-start",
  "torrent-start-now",
  "torrent-stop",
  "torrent-remove",
  "queue-move-top",
  "queue-move-up",
  "queue-move-down",
  "queue-move-bottom",
  "session-set",
]);
const assertMutatingCallsTarget = (state, hash) => {
  for (const call of state.calls) {
    if (!MUTATING.has(call.method)) continue;
    const ids = call.arguments && call.arguments.ids;
    if (Array.isArray(ids)) {
      assert.deepEqual(ids, [hash], `${call.method} must target only ${hash}`);
    } else if (call.method !== "torrent-add") {
      assert.fail(`${call.method} call without ids`);
    }
  }
};

const checks = {
  case1(stateFile, initFile, hash, neighborHash, label) {
    const state = readJson(stateFile);
    const init = readJson(initFile);
    const torrent = torrentByHash(state, hash);
    assert.equal(state.torrents.length, 2, "preset torrent + neighbor only");
    assert.equal(torrent.status, 4, "torrent must be started (status 4)");
    assert.deepEqual(wantedIndices(torrent), [1, 3], "only E02/E04 indices wanted");
    assert.deepEqual(
      torrent.files.filter((_, index) => torrent.fileStats[index].wanted).map((file) => file.name),
      ["Show/Show - S01E02.mkv", "Show/Show - S01E04.mkv"],
    );
    const unwanted = torrent.fileStats
      .map((stat, index) => (stat.wanted ? null : index))
      .filter((index) => index !== null);
    assert.equal(unwanted.length, 12, "the other 12 files must stay unwanted");
    assert.equal(torrent.metadataPercentComplete, 1);
    assert.ok(torrent.labels.includes(label), `label ${label} must be applied`);
    const neighbor = torrentByHash(state, neighborHash);
    assert.deepEqual(neighbor, torrentByHash(init, neighborHash), "neighbor torrent must not change");
    assert.equal(countMethod(state, "torrent-add"), 0, "existing pack must not be re-added");
    assert.equal(countMethod(state, "torrent-set"), 2, "selection + label torrent-set");
    const setCalls = callsOf(state, "torrent-set");
    const setCall = setCalls.find((call) => Array.isArray(call.arguments["files-wanted"]));
    assert.ok(setCall, "selection torrent-set call must exist");
    assert.deepEqual(setCall.arguments.ids, [hash]);
    assert.deepEqual(setCall.arguments["files-wanted"], [1, 3]);
    assert.equal(setCall.arguments["files-unwanted"].includes(1), false);
    assert.equal(setCall.arguments["files-unwanted"].includes(3), false);
    const labelCall = setCalls.find((call) => Array.isArray(call.arguments.labels));
    assert.ok(labelCall, "label torrent-set call must exist");
    assert.deepEqual(labelCall.arguments.ids, [hash]);
    assert.deepEqual(labelCall.arguments.labels, [label]);
    assertMutatingCallsTarget(state, hash);
  },

  case2(stateFile, initFile, hash) {
    const state = readJson(stateFile);
    const init = readJson(initFile);
    const torrent = torrentByHash(state, hash);
    const before = torrentByHash(init, hash);
    assert.equal(state.torrents.length, 1);
    assert.equal(torrent.files.length, 291, "DBZ pack exposes 291 files");
    assert.equal(torrent.files.filter((file) => /S01E08(?!\d)/.test(file.name)).length, 0);
    assert.equal(torrent.files.filter((file) => /S01E18(?!\d)/.test(file.name)).length, 2);
    assert.equal(torrent.status, 0, "pack must be left paused");
    assert.deepEqual(torrent.files, before.files, "file list must not be rewritten");
    assert.deepEqual(torrent.fileStats, before.fileStats, "no file selection may be applied");
    assert.deepEqual(wantedIndices(torrent), wantedIndices(before));
    assert.equal(countMethod(state, "torrent-set"), 0, "no selection RPC on failure");
    assert.equal(countMethod(state, "torrent-start"), 0, "pack must never start");
    assert.equal(countMethod(state, "torrent-stop"), 1);
    assert.equal(countMethod(state, "torrent-add"), 0);
    assert.equal(state.removed.length, 0);
    assertMutatingCallsTarget(state, hash);
  },

  case3(stateFile, hash, label) {
    const state = readJson(stateFile);
    const torrent = torrentByHash(state, hash);
    assert.equal(state.torrents.length, 1);
    assert.equal(torrent.files.length, 2);
    assert.equal(torrent.status, 4);
    assert.deepEqual(wantedIndices(torrent), [0, 1], "both E03 files stay wanted (baseline)");
    assert.ok(torrent.labels.includes(label), `label ${label} must be applied`);
    assert.equal(countMethod(state, "torrent-set"), 2, "selection + label torrent-set");
    const setCalls = callsOf(state, "torrent-set");
    const setCall = setCalls.find((call) => Array.isArray(call.arguments["files-wanted"]));
    assert.ok(setCall, "selection torrent-set call must exist");
    assert.deepEqual(setCall.arguments.ids, [hash]);
    assert.deepEqual(setCall.arguments["files-wanted"], [0, 1]);
    assert.equal(countMethod(state, "torrent-add"), 0);
    assertMutatingCallsTarget(state, hash);
  },

  case4(stateFile, hash, label) {
    const state = readJson(stateFile);
    const torrent = torrentByHash(state, hash);
    assert.equal(state.torrents.length, 1);
    assert.equal(torrent.status, 4, "torrent must be running after the selection");
    assert.equal(torrent.metadataPercentComplete, 1, "metadata must be revealed");
    assert.equal(torrent.files.length, 1);
    assert.deepEqual(wantedIndices(torrent), [0], "only the requested episode is wanted");
    assert.ok(torrent.labels.includes(label), `label ${label} must be applied`);
    assert.equal(countMethod(state, "torrent-add"), 1);
    assert.equal(countMethod(state, "torrent-set"), 1);
    assert.equal(countMethod(state, "torrent-stop"), 0, "successful path must not stop the torrent");
    const seq = methods(state);
    const addIndex = seq.indexOf("torrent-add");
    const firstStart = seq.indexOf("torrent-start");
    const setIndex = seq.indexOf("torrent-set");
    assert.ok(addIndex >= 0 && firstStart > addIndex, "metadata start must follow the add");
    assert.ok(setIndex > firstStart, "selection must follow the metadata start");
    assert.ok(countMethod(state, "torrent-get") >= 4, "pre-check plus delayed metadata polls");
    assert.equal(seq[seq.length - 1], "torrent-start", "torrent is released after selection");
    assertMutatingCallsTarget(state, hash);
  },

  case5(stateFile, hash, label) {
    const state = readJson(stateFile);
    const torrent = torrentByHash(state, hash);
    assert.equal(state.torrents.length, 1);
    assert.equal(torrent.status, 0, "torrent must be left paused after metadata timeout");
    assert.equal(torrent.metadataPercentComplete, 0, "metadata must never be invented");
    assert.deepEqual(torrent.files, []);
    assert.deepEqual(torrent.fileStats, []);
    assert.equal(countMethod(state, "torrent-set"), 0, "no selection without metadata");
    assert.equal(countMethod(state, "torrent-add"), 1);
    assert.equal(countMethod(state, "torrent-start"), 1);
    assert.equal(countMethod(state, "torrent-stop"), 1);
    assert.ok(torrent.labels.includes(label), `label ${label} must be applied on add`);
    assertMutatingCallsTarget(state, hash);
  },

  case6(stateFile, initFile, hash, label) {
    const state = readJson(stateFile);
    const init = readJson(initFile);
    const torrent = torrentByHash(state, hash);
    const before = torrentByHash(init, hash);
    assert.equal(state.torrents.length, 1, "already-present torrent must not be duplicated");
    assert.equal(torrent.id, before.id, "same torrent entry (same id)");
    assert.equal(torrent.status, 4);
    assert.deepEqual(wantedIndices(torrent), [0], "existing torrent receives narrowing");
    assert.deepEqual(torrent.files, before.files);
    assert.ok(torrent.labels.includes(label), `label ${label} must be applied`);
    assert.equal(countMethod(state, "torrent-add"), 0, "no second add RPC");
    assert.equal(countMethod(state, "torrent-set"), 2, "selection + label torrent-set");
    const setCalls = callsOf(state, "torrent-set");
    const setCall = setCalls.find((call) => Array.isArray(call.arguments["files-wanted"]));
    assert.ok(setCall, "selection torrent-set call must exist");
    assert.deepEqual(setCall.arguments.ids, [hash]);
    assert.deepEqual(setCall.arguments["files-wanted"], [0]);
    const labelCall = setCalls.find((call) => Array.isArray(call.arguments.labels));
    assert.ok(labelCall, "label torrent-set call must exist");
    assert.deepEqual(labelCall.arguments.labels, [label]);
    assert.equal(countMethod(state, "torrent-remove"), 0);
    assertMutatingCallsTarget(state, hash);
  },

  healthA(outFile, hash) {
    const text = readText(outFile);
    assert.equal(text.trim().split("\n").length, 1, "stdout must be one JSON document");
    const doc = JSON.parse(text);
    assert.equal(doc.event, "torrent.health.batch");
    assert.equal(doc.count, 1);
    assert.equal(doc.torrents.length, 1);
    const item = doc.torrents[0];
    assert.equal(item.info_hash, hash);
    assert.equal(item.found, true);
    assert.equal(item.verdict, "no_peers");
    assert.equal(item.status, 4);
    assert.equal(item.peers_connected, 0);
  },

  healthB(outFile, stalledHash, missingHash) {
    const text = readText(outFile);
    assert.equal(text.trim().split("\n").length, 1, "stdout must be one JSON document");
    const doc = JSON.parse(text);
    assert.equal(doc.event, "torrent.health.batch");
    assert.equal(doc.count, 2);
    assert.equal(doc.torrents.length, 2);
    assert.equal(doc.torrents[0].info_hash, stalledHash);
    assert.equal(doc.torrents[0].verdict, "no_peers");
    assert.equal(doc.torrents[1].info_hash, missingHash);
    assert.equal(doc.torrents[1].found, false);
    assert.equal(doc.torrents[1].verdict, "missing");
    assert.equal(doc.torrents[1].name, "");
  },

  healthState(stateFile, initFile) {
    const state = readJson(stateFile);
    const init = readJson(initFile);
    assert.deepEqual(state.torrents, init.torrents, "health probe must not mutate torrents");
    assert.deepEqual(state.removed, init.removed, "health probe must not remove anything");
    assert.equal(state.sessionId, init.sessionId);
    assert.deepEqual(methods(state), ["torrent-get", "torrent-get"]);
  },
};

const [check, ...args] = process.argv.slice(2);
if (!Object.hasOwn(checks, check)) {
  console.error(`unknown check: ${check}`);
  process.exit(2);
}
checks[check](...args);
NODE

# ---------- helpers ----------
preset_hash() {
  node --input-type=module -e '
    const mod = await import("file://" + process.argv[1]);
    process.stdout.write(mod.seededInfoHash(process.argv[2]));
  ' "$REPO_ROOT/tests/fake-transmission/scenario.mjs" "$1"
}

fetch_state() {
  curl -fsS --max-time 5 "$FAKE_URL/__control/state" -o "$1"
}

verify_port_closed() {
  local port="$1"
  node -e '
    const net = require("node:net");
    const port = Number(process.argv[1]);
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      process.exit(code);
    };
    socket.once("connect", () => finish(1));
    socket.once("error", () => finish(0));
    setTimeout(() => finish(0), 500);
  ' "$port"
}

start_fake() {
  local scenario="$1" case_dir="$2"
  local port_file="$case_dir/port.json"
  local out="$case_dir/fake.stdout"
  local err="$case_dir/fake.stderr"
  node "$REPO_ROOT/tests/fake-transmission/server.mjs" \
    --scenario "$scenario" --port 0 --port-file "$port_file" --quiet \
    >"$out" 2>"$err" &
  FAKE_PID=$!
  FAKE_URL=""
  FAKE_PORT=""
  local deadline=$((SECONDS + 10))
  while [ -z "$FAKE_URL" ]; do
    if ! kill -0 "$FAKE_PID" 2>/dev/null; then
      fail "fake server exited before ready: $(tr '\n' ' ' < "$err" 2>/dev/null || true)"
    fi
    if [ -s "$port_file" ]; then
      local info=""
      info=$(node -e '
        const fs = require("node:fs");
        try {
          const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
          if (parsed.port > 0 && parsed.url) process.stdout.write(`${parsed.url} ${parsed.port}`);
        } catch {}
      ' "$port_file" 2>/dev/null || true)
      if [ -n "$info" ]; then
        FAKE_URL="${info%% *}"
        FAKE_PORT="${info##* }"
        if curl -fsS --max-time 2 "$FAKE_URL/__control/state" >/dev/null 2>&1; then
          break
        fi
        FAKE_URL=""
        FAKE_PORT=""
      fi
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      fail "fake server did not become ready within 10s"
    fi
    sleep 0.05
  done
}

stop_fake() {
  local port="${FAKE_PORT:-}"
  if [ -n "${FAKE_PID:-}" ] && kill -0 "$FAKE_PID" 2>/dev/null; then
    kill -TERM "$FAKE_PID" 2>/dev/null || true
    local i
    for i in $(seq 1 100); do
      kill -0 "$FAKE_PID" 2>/dev/null || break
      sleep 0.05
    done
    if kill -0 "$FAKE_PID" 2>/dev/null; then
      kill -KILL "$FAKE_PID" 2>/dev/null || true
    fi
  fi
  if [ -n "${FAKE_PID:-}" ]; then
    wait "$FAKE_PID" 2>/dev/null || true
  fi
  FAKE_PID=""
  FAKE_URL=""
  FAKE_PORT=""
  if [ -n "$port" ]; then
    verify_port_closed "$port" || fail "fake port $port is still open after shutdown"
  fi
}

run_script() {
  local case_name="$1" script="$2" event="$3"
  shift 3
  local name="fake-transmission-smoke-${RUN_ID}-${case_name}"
  CONTAINERS+=("$name")
  local dir="$TMP/$case_name"
  mkdir -p "$dir"
  local out="$dir/${script}.stdout"
  local err="$dir/${script}.stderr"
  local rc=0
  docker run --rm --name "$name" --network host --entrypoint bash \
    -v "$HUB_SCRIPTS_DIR:/scripts:ro" \
    -e EVENT_HUB_EVENT="$event" \
    -e TRANSMISSION_URL="$FAKE_URL/transmission/rpc" \
    -e ANIME_API_URL= \
    -e NARROW_DRY_RUN= \
    "$@" \
    "$IMAGE" "/scripts/$script" >"$out" 2>"$err" || rc=$?
  docker rm -f "$name" >/dev/null 2>&1 || true
  LAST_OUT="$out"
  LAST_ERR="$err"
  LAST_RC="$rc"
}

# ---------- case 1: season pack narrow + neighbor isolation ----------
echo "case 1: season-pack-12 narrows to episodes [2,4]"
CASE_DIR="$TMP/case1"
mkdir -p "$CASE_DIR"
node --input-type=module -e '
  import fs from "node:fs";
  const { buildPreset } = await import("file://" + process.argv[1]);
  const scenario = buildPreset("season-pack-12");
  scenario.torrents.push(buildPreset("single-episode").torrents[0]);
  fs.writeFileSync(process.argv[2], JSON.stringify(scenario));
' "$REPO_ROOT/tests/fake-transmission/scenario.mjs" "$CASE_DIR/scenario.json"
start_fake "$CASE_DIR/scenario.json" "$CASE_DIR"
HASH=$(preset_hash season-pack-12)
NEIGHBOR=$(preset_hash single-episode)
fetch_state "$CASE_DIR/initial-state.json"
EVENT=$(printf '{"download_id":"smoke-case1","info_hash":"%s","magnet":"magnet:?xt=urn:btih:%s","title":"Smoke Pack","season":1,"episodes":[2,4],"narrow_to_episodes":true}' "$HASH" "$HASH")
run_script case1 transmission-add.sh "$EVENT" -e "ANIME_DOWNLOAD_LABEL=$LABEL"
[ "$LAST_RC" -eq 0 ] || fail "case 1 expected exit 0, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" case1 "$CASE_DIR/state.json" "$CASE_DIR/initial-state.json" "$HASH" "$NEIGHBOR" "$LABEL"
stop_fake

# ---------- case 2: pack missing E08 fails closed ----------
echo "case 2: pack-missing-e08-duplicate-e18 narrows E08 (baseline exit 3)"
CASE_DIR="$TMP/case2"
mkdir -p "$CASE_DIR"
start_fake pack-missing-e08-duplicate-e18 "$CASE_DIR"
HASH=$(preset_hash pack-missing-e08-duplicate-e18)
fetch_state "$CASE_DIR/initial-state.json"
EVENT=$(printf '{"download_id":"smoke-case2","info_hash":"%s","magnet":"magnet:?xt=urn:btih:%s","title":"Dragon Ball Z 1-291","season":1,"episodes":[8],"narrow_to_episodes":true}' "$HASH" "$HASH")
run_script case2 transmission-add.sh "$EVENT" -e "ANIME_DOWNLOAD_LABEL=$LABEL"
[ "$LAST_RC" -eq 3 ] || fail "case 2 expected exit 3, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
grep -q 'narrow-failed: no-file' "$LAST_ERR" || fail "case 2 log missing 'narrow-failed: no-file'"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" case2 "$CASE_DIR/state.json" "$CASE_DIR/initial-state.json" "$HASH"
stop_fake

# ---------- case 3: duplicate episode baseline ----------
echo "case 3: duplicate-same-episode baseline (both E03 wanted, ambiguous log)"
CASE_DIR="$TMP/case3"
mkdir -p "$CASE_DIR"
start_fake duplicate-same-episode "$CASE_DIR"
HASH=$(preset_hash duplicate-same-episode)
EVENT=$(printf '{"download_id":"smoke-case3","info_hash":"%s","magnet":"magnet:?xt=urn:btih:%s","title":"Duplicate Episode","season":1,"episodes":[3],"narrow_to_episodes":true}' "$HASH" "$HASH")
run_script case3 transmission-add.sh "$EVENT" -e "ANIME_DOWNLOAD_LABEL=$LABEL"
[ "$LAST_RC" -eq 0 ] || fail "case 3 expected exit 0, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
grep -q 'ambiguous: 2 files name episode 3' "$LAST_ERR" || fail "case 3 log missing 'ambiguous: 2 files name episode 3'"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" case3 "$CASE_DIR/state.json" "$HASH" "$LABEL"
stop_fake

# ---------- case 4: metadata delayed (afterGets 2) ----------
echo "case 4: metadata-delayed afterGets 2 waits then selects E01"
CASE_DIR="$TMP/case4"
mkdir -p "$CASE_DIR"
node --input-type=module -e '
  import fs from "node:fs";
  const { buildPreset } = await import("file://" + process.argv[1]);
  const scenario = buildPreset("metadata-delayed");
  scenario.torrents[0].metadata.afterGets = 2;
  fs.writeFileSync(process.argv[2], JSON.stringify(scenario));
' "$REPO_ROOT/tests/fake-transmission/scenario.mjs" "$CASE_DIR/scenario.json"
start_fake "$CASE_DIR/scenario.json" "$CASE_DIR"
HASH=$(preset_hash metadata-delayed)
EVENT=$(printf '{"download_id":"smoke-case4","info_hash":"%s","magnet":"magnet:?xt=urn:btih:%s","title":"Delayed Show","season":1,"episodes":[1],"narrow_to_episodes":true}' "$HASH" "$HASH")
run_script case4 transmission-add.sh "$EVENT" -e "ANIME_DOWNLOAD_LABEL=$LABEL" -e TRANSMISSION_ADD_METADATA_TIMEOUT=10
[ "$LAST_RC" -eq 0 ] || fail "case 4 expected exit 0, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" case4 "$CASE_DIR/state.json" "$HASH" "$LABEL"
stop_fake

# ---------- case 5: metadata timeout ----------
echo "case 5: metadata-timeout exits 3 and leaves torrent paused"
CASE_DIR="$TMP/case5"
mkdir -p "$CASE_DIR"
start_fake metadata-timeout "$CASE_DIR"
HASH=$(preset_hash metadata-timeout)
EVENT=$(printf '{"download_id":"smoke-case5","info_hash":"%s","magnet":"magnet:?xt=urn:btih:%s","title":"Missing Metadata Show","season":1,"episodes":[1],"narrow_to_episodes":true}' "$HASH" "$HASH")
run_script case5 transmission-add.sh "$EVENT" -e "ANIME_DOWNLOAD_LABEL=$LABEL" -e TRANSMISSION_ADD_METADATA_TIMEOUT=1
[ "$LAST_RC" -eq 3 ] || fail "case 5 expected exit 3, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
grep -q 'narrow-failed: metadata-unavailable' "$LAST_ERR" || fail "case 5 log missing 'narrow-failed: metadata-unavailable'"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" case5 "$CASE_DIR/state.json" "$HASH" "$LABEL"
stop_fake

# ---------- case 6: already present / duplicate add ----------
echo "case 6: add-duplicate narrows and labels the existing torrent"
CASE_DIR="$TMP/case6"
mkdir -p "$CASE_DIR"
start_fake add-duplicate "$CASE_DIR"
HASH=$(preset_hash add-duplicate)
fetch_state "$CASE_DIR/initial-state.json"
EVENT=$(printf '{"download_id":"smoke-case6","info_hash":"%s","magnet":"magnet:?xt=urn:btih:%s","title":"Duplicate Show","season":1,"episodes":[1],"narrow_to_episodes":true}' "$HASH" "$HASH")
run_script case6 transmission-add.sh "$EVENT" -e "ANIME_DOWNLOAD_LABEL=$LABEL"
[ "$LAST_RC" -eq 0 ] || fail "case 6 expected exit 0, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" case6 "$CASE_DIR/state.json" "$CASE_DIR/initial-state.json" "$HASH" "$LABEL"
stop_fake

# ---------- case 7: torrent-health.sh read-only batch ----------
echo "case 7: torrent-health.sh reports no_peers and missing without mutating"
CASE_DIR="$TMP/case7"
mkdir -p "$CASE_DIR"
start_fake stalled-zero-peers "$CASE_DIR"
HASH=$(preset_hash stalled-zero-peers)
MISSING=$(preset_hash nonexistent-smoke-hash)
fetch_state "$CASE_DIR/initial-state.json"
EVENT_A=$(printf '{"info_hashes":["%s"]}' "$HASH")
run_script case7a torrent-health.sh "$EVENT_A"
[ "$LAST_RC" -eq 0 ] || fail "case 7a expected exit 0, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
node "$TMP/checks.cjs" healthA "$LAST_OUT" "$HASH"
EVENT_B=$(printf '{"info_hashes":["%s","%s"]}' "$HASH" "$MISSING")
run_script case7b torrent-health.sh "$EVENT_B"
[ "$LAST_RC" -eq 0 ] || fail "case 7b expected exit 0, got $LAST_RC: $(tr '\n' ' ' < "$LAST_ERR")"
node "$TMP/checks.cjs" healthB "$LAST_OUT" "$HASH" "$MISSING"
fetch_state "$CASE_DIR/state.json"
node "$TMP/checks.cjs" healthState "$CASE_DIR/state.json" "$CASE_DIR/initial-state.json"
stop_fake

LEFTOVER=$(docker ps -aq --filter "name=fake-transmission-smoke-${RUN_ID}" || true)
[ -z "$LEFTOVER" ] || fail "leftover smoke containers: $LEFTOVER"

echo "EXECUTOR_SMOKE: PASS"
