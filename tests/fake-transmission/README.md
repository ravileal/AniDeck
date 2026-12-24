# Fake Transmission server (test double)

A deterministic, dependency-free HTTP double for the **Transmission RPC**, used to simulate diverse
torrent configurations — packs, missing/duplicated episode files, delayed or absent metadata, RPC
faults, shared torrents — without a real client, a tracker, or a single moved byte.

It lives entirely under `tests/`. **No production file imports it.** It is a test double, nothing
more.

## What it is, and what it is not

| It **is** | It is **not** |
| --- | --- |
| Speaks the Transmission RPC over HTTP (`POST /transmission/rpc`), including the `409` handshake, the `X-Transmission-Session-Id` rotation and optional Basic auth | A BitTorrent client — it never talks to a tracker, never peers, never moves bytes |
| Simulates torrent metadata, file lists, `fileStats`, progress, swarm state (peers/rates) and queue order | A replacement for the real Transmission E2E (`scripts/e2e-queue.sh`), which stays the wire-level proof |
| Deterministic: a virtual clock, explicit timeline events and per-call fault injection | Time-based or flaky: no gate test depends on a long `sleep` |
| Loopback-only, ephemeral port, no secrets, no writes into the repo | A service, a daemon, or anything reachable from outside `127.0.0.1` |

## Files

| Path | Role |
| --- | --- |
| `scenario.mjs` | The pure scenario model: `seededInfoHash`, `makeFile`, `makeTorrent`, `episodeFileName`, `normaliseScenario`, the `PRESETS` catalogue and `buildPreset` |
| `server.mjs` | The `node:http` server: RPC dispatch, in-memory state, virtual clock, faults, the `/__control/*` API and the CLI entrypoint |
| `client.mjs` | `FakeTransmissionClient` (RPC + control) and `startFakeTransmission` (spawn the CLI server, wait for readiness) |
| `executor-smoke.sh` | Opt-in smoke of the **real** executor scripts against this server (see below) |

## Running it by hand

```bash
# Boot a preset on an ephemeral loopback port; prints "READY <url>" and writes the port file.
node tests/fake-transmission/server.mjs \
  --scenario pack-missing-e08-duplicate-e18 \
  --port 0 \
  --port-file /tmp/fake-port.json

# --host defaults to 127.0.0.1; --quiet silences the request log. SIGTERM/SIGINT shut it down.
node tests/fake-transmission/server.mjs --help
```

`--scenario` takes a preset name **or** a path to a scenario JSON file. The port file receives
`{ "port": <n>, "url": "http://127.0.0.1:<n>" }` atomically once the server is listening.

### RPC examples

The RPC endpoint requires the `409` handshake first (a wrong or missing session id is refused):

```bash
URL=http://127.0.0.1:PORT/transmission/rpc

# 1) Handshake: this first call answers 409 and hands back the session id.
curl -si -X POST "$URL" -H 'content-type: application/json' \
  -d '{"method":"session-get","arguments":{}}' | grep -i x-transmission-session-id

# 2) Retry with the session id.
SID=<id-from-step-1>
curl -s -X POST "$URL" -H "content-type: application/json" -H "X-Transmission-Session-Id: $SID" \
  -d '{"method":"torrent-get","arguments":{"ids":["<40-hex-hash>"],"fields":["name","files","fileStats"]}}'

# 3) Add by magnet (the fake discovers the hash from the magnet or a scenario alias).
curl -s -X POST "$URL" -H "content-type: application/json" -H "X-Transmission-Session-Id: $SID" \
  -d '{"method":"torrent-add","arguments":{"filename":"magnet:?xt=urn:btih:<40-hex-hash>","paused":true}}'
```

### Control API (`/__control/*`, same port, no handshake)

| Endpoint | Purpose |
| --- | --- |
| `GET /__control/state` | `{ clockMs, sessionId, torrents[], calls[], removed[] }` — the full in-memory state and the ordered RPC call log |
| `POST /__control/advance` `{ "ms": N }` | Move the virtual clock, applying `timeline` events and `metadata.afterMs` |
| `POST /__control/torrents/:hash` | Patch runtime fields (`status`, `percentDone`, `rateDownload`, `peersConnected`, `error`, …); `{ "removed": true }` simulates an external disappearance without an RPC |
| `POST /__control/reset` | Recreate the initial scenario state and clear `calls`/`clockMs` |

`calls[]` entries are `{ seq, method, arguments, outcome }`, so a test can assert exactly which RPCs
a code path issued (and that it issued none it should not have).

## Scenario schema

A scenario is an object; `normaliseScenario` validates it and freezes defaults. Minimal shape:

```jsonc
{
  "name": "my-case",                 // optional, defaults to "custom"
  "freeSpace": 1000000000000,        // session-get free space (bytes)
  "aliases": {                        // optional torrent-add filename -> infohash map
    "https://nyaa.test/download/1": "<40-hex-hash>"
  },
  "auth": { "username": "u", "password": "p" },   // optional Basic auth
  "session": { "rotateEvery": 2 },                // optional session-id rotation cadence
  "faults": [                        // optional per-call injections, consumed by onCall
    { "kind": "http-500", "method": "torrent-get", "onCall": 1 },
    { "kind": "delay", "method": "torrent-get", "onCall": 2, "delayMs": 300 }
  ],
  "torrents": [
    {
      "infoHash": "<40-hex-lowercase>",   // required; derived from sha1(seed) in presets
      "name": "[Group] Show - S01E01",
      "downloadDir": "/downloads",
      "status": 4,                        // 0 stopped, 3 wait, 4 downloading, 6 seeding
      "percentDone": 0.37,                // optional; derived from files when omitted
      "peersConnected": 12,
      "rateDownload": 0,
      "addedDate": 1700000000,
      "activityDate": 1700000000,
      "labels": ["anime"],
      "present": true,                    // false = not held until a torrent-add arrives
      "metadata": { "afterGets": 3 },     // hide files for N torrent-get calls; or { "never": true }
      "timeline": [                       // optional virtual-clock progress events
        { "atMs": 1000, "percentDone": 0.25, "rateDownload": 1024 }
      ],
      "reportedHash": "<different hash>", // optional: torrent-get answers a divergent hashString
      "add": { "duplicate": true },       // optional: torrent-add answers torrent-duplicate
      "remove": { "refused": true },      // optional: torrent-remove answers an error
      "files": [
        { "name": "Show - S01E01.mkv", "length": 350000000, "bytesCompleted": 0, "wanted": true }
      ]
    }
  ]
}
```

`files[]` and `fileStats[]` are always index-parallel and the same size; `normaliseScenario` derives
`fileStats`, `totalSize`, `sizeWhenDone`, `leftUntilDone` and `percentDone`, and rejects a bad hash,
a negative `length`, an out-of-range `percentDone`, a negative `afterGets`, an unknown fault `kind` or
an out-of-order `timeline`.

## Presets

`PRESETS` (in `scenario.mjs`) is the reusable catalogue; `buildPreset(name)` returns a mutable copy.

| Preset | Covers |
| --- | --- |
| `single-episode` | One file, downloading |
| `season-pack-12` | A 12-episode season pack plus `.nfo` extras |
| `pack-missing-e08-duplicate-e18` | The production DBZ shape: 291 files, 290 unique episodes, **E08 missing**, **E18 duplicated** |
| `duplicate-same-episode` | Two distinct files that both match `S01E03` |
| `versioned-duplicates` | `S01E01.mkv` and `S01E01v2.mkv` |
| `batch-unnamed-absolute` | `Show - 008.mkv` / `009.mkv` with no `SxxExx` |
| `multi-season-pack` | S01 and S02 in season folders |
| `nested-paths-extras` | Nested folders, Unicode, `.ass`, fonts, samples, OP/ED |
| `zero-byte-and-oversized` | A zero-byte video and a >1 TiB one (metadata only) |
| `metadata-delayed` | Files hidden for 3 `torrent-get` calls, revealed on the 4th |
| `metadata-timeout` | Metadata that never arrives |
| `add-duplicate` | The torrent is already present before `torrent-add` |
| `add-error` | `torrent-add` answers `invalid or corrupt torrent file` |
| `hash-mismatch` | `torrent-get` reports a `hashString` divergent from the requested one |
| `shared-hash-two-episodes` | One hash serving two active episodes (S02E05 + S02E08) |
| `shared-hash-two-seasons` | One hash with S01 and S02 files |
| `already-complete-partial` | A 100% torrent and a 37% one with per-file bytes |
| `stalled-zero-peers` | Incomplete, 0 peers, stale `addedDate`/`activityDate` |
| `remove-refused` | `torrent-remove` answers an error |
| `auth-and-session-rotation` | Basic auth required, session rotated every 2 calls |
| `two-series-isolation` | Two complete torrents of different series with distinct labels |
| `same-hash-two-indexers` | One hash reachable from two indexer aliases (Nyaa + TokyoTosho) |
| `healthy-and-stalled` | A stalled torrent and a healthy one in the same client |
| `own-season-pack-vs-batch` | Absent 39-file `.001..039.` dot-number pack (`.004.` at index 3) vs present 291-file `S01` batch neighbour |

## How the tests use it

Three layers, cheapest first:

1. **Contract of the double itself** — `scripts/fake-transmission-{scenarios,server,faults}.test.mjs`
   run under `node --test` and are collected automatically by the `contracts` step of
   `node scripts/gate.sh` (which runs every `scripts/*.test.mjs`). They prove the model, the RPC
   surface, the handshake/auth/rotation, metadata, timeline and fault injection.
2. **Real API over real HTTP** — `apps/api/test/queue/fake-transmission.http.spec.ts` and
   `fake-transmission.safety.spec.ts` boot the CLI server and point `createQueueTestApp` at it with
   `TRANSMISSION_URL`, so the real `TransmissionClient`, `QueueFilesService`, cancel/retry/watchdog
   paths run over an actual socket. The shared harness is `apps/api/test/queue/fake-transmission.ts`
   (`startFakeTransmissionServer`).
3. **Real executor, opt-in** — `tests/fake-transmission/executor-smoke.sh` runs the real
   `transmission-add.sh` and `torrent-health.sh` from `media-stack` inside `hub-executor:local`
   against this server. It is **not** part of the gate (it needs Docker and the image) and never
   builds an image.

The real Transmission + local tracker E2E (`scripts/e2e-queue.sh`, `scripts/e2e-sandbox.sh`) is the
wire-level proof and is **not** replaced by any of the above.

## Guarantees

- Binds `127.0.0.1` only; tests use ephemeral port `0`.
- Virtual clock: progress, metadata delays and timeouts are driven by counters and
  `/__control/advance`, never by wall-clock sleeps; fault `delay` values stay under 500 ms.
- Deterministic and idempotent: `advance` past the last timeline event is a no-op; `reset` restores
  the initial scenario.
- Hashes are `sha1(seed)` (40 lowercase hex); credentials are throwaway test strings. No real token,
  secret or hash, and no write into the repository.
