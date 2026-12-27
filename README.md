# AniDeck

Self-hosted anime library manager: the anime-only successor to the Sonarr flow. AniList
provides the metadata, Nyaa and TokyoTosho provide RSS releases, the app publishes a download
to the existing event hub, a disposable executor adds it to Transmission, and the finished
torrent comes back through the hub for the importer to place in the library with the flat
naming Sonarr produces today.

**Status: v1.** The pipeline is implemented and proven end to end: the gate passes, the
sandbox E2E passes on a clean and on a warm stack, and every running hop is a real service
(event-hub 1.3.1, Transmission, NestJS, SQLite). One contract endpoint is not mounted yet —
release search (`GET /api/v1/series/:id/releases`) — so the web series screen shows its error
state and the E2E seeds a release row directly. The full divergence list is below.

- Contracts: [`docs/contracts.md`](docs/contracts.md)
- Architecture and invariants: [`docs/architecture.md`](docs/architecture.md)
- Operations, reset, E2E and troubleshooting: [`docs/runbook.md`](docs/runbook.md)
- Plan and what landed: [`docs/plans/2026-10-27-anime-tracker-v1.md`](docs/plans/2026-10-27-anime-tracker-v1.md)

Deploy and publish for this ecosystem go through the hub pipeline, under the central rule in
`/home/ravi/AGENTS.md` (`## Deploy e publicação (ban global)`). Commands below are sandbox/dev
commands for development and proof, not the deploy path; the only documented exceptions are
explicit operator authorization and the hub self-deploy (`hub-deploy.sh` with gate, snapshot and
rollback).

## What it is

A pnpm + Nx monorepo with one HTTP process and one worker path:

- `apps/api` owns the database, AniList metadata, the queue state machine, indexer adapters,
  the importer, the hub webhook and the translation control plane (`translation_jobs`,
  `translation_lease`, executor client, authenticated callback and live `/cues` proxy). It also
  serves the built React bundle at `/`.
- `apps/web` is the React UI (library, series detail, queue, and the TV shell). On mobile or the
  app runtime, pulling down at the top of a TV screen refreshes that route's data without a full
  reload; desktop mouse/keyboard layout is untouched. On `/play`, the host paints a fullscreen
  button (hidden with the player OSD after inactivity); on Android the app wraps the WebView
  chrome client so the page fullscreen request becomes a real fullscreen view. There is no second
  server.
- `packages/domain`, `packages/indexers` and `packages/event-hub` are pure/shared libraries.
- `infra/sandbox` is the isolated compose stack used for every integration proof. Its
  `events.json` is the whole topology, clock included: the `airing-scan` activity publishes
  `airing.scan` every 30 minutes and the api consumes it as a webhook subscriber.

## The invariants

1. **No direct app ↔ Transmission link.** The app knows topic names only. `download.queued`
   is consumed by the `transmission-add` command subscriber, which runs in a disposable
   `hub-executor` container and talks RPC to Transmission. Completion returns as
   `download.completed`, produced by Transmission's done hook and consumed by the api webhook.
2. **No script in a service container.** No business logic is baked into or exec'd inside a
   running service. The only script inside a service container is the read-only Transmission
   done hook, and it is a one-line notification (curl → hub), not business logic. Import,
   retry, blocklisting and naming all live in the api or in the executor image built from
   media-stack.
3. **The sandbox/dev stack runs through compose and `setup.sh`-style scripts.** No host daemon,
   no package install, no sudo, no prod port. State lives under `infra/sandbox/data` and
   `/mnt/hdd/anime-tracker-sandbox`. Production deploy is the hub pipeline, never compose by hand.
   Translation ships through the `anideck-release` and `translator-release` pipelines.
4. **Translation is a control-plane job, not a hub-event side effect.** `media.imported` never
   requests translation: import/playback enqueue `translation_jobs`, the DB-backed `translator`
   lease serializes batch work, the executor reports through the authenticated callback and AniDeck
   publishes `subtitle.status` (`source:"anideck"`). Live `/cues` go through AniDeck
   (`POST /api/v1/translator/cues`), and AniDeck's production `TRANSLATOR_URL` points at the hub
   ephemeral gate (`http://hub:8091`).

## Architecture

```mermaid
flowchart LR
  Web["web (React 18)"] -->|"HTTP JSON / same origin"| Api["api (NestJS 11)"]
  Plex["Plex / Jellyfin"] -.->|"reads"| Library[("library<br/>/animes")]
  Api -->|"GraphQL"| AniList["AniList"]
  Api -->|"RSS"| Indexers["Nyaa / TokyoTosho"]
  Api -->|"publish download.queued"| Hub["event-hub 1.3.1"]
  Hub -->|"command delivery"| Executor["hub-executor<br/>transmission-add"]
  Executor -->|"RPC torrent-add"| Transmission["Transmission"]
  Transmission -->|"script-torrent-done"| Hub
  Hub -->|"webhook download.completed"| Api
  Api -->|"import copy / hardlink"| Library
  Transmission -.->|"writes"| Downloads[("downloads<br/>/downloads")]
```

The full diagram, data flow and failure modes are in
[`docs/architecture.md`](docs/architecture.md).

## Translation control plane

AniDeck owns translation state and the single batch slot; the translator is a stateless executor
under the hub's ephemeral lifecycle (woken by the hub gate, stopped after ~5 min idle).

- **Jobs, not events:** import and playback enqueue rows directly in `translation_jobs`
  (`translation_lease` serializes batch work across replicas). `media.imported` never requests
  translation; the old translator webhook on that topic is retired.
- **Producer of `subtitle.status`:** the scheduler publishes `translating` on dispatch and the
  final mapped status after the authenticated executor callback
  (`POST /api/v1/events/translation-job`, `X-Translation-Token`), and records it locally in
  `queue_item_translations`. The callback token is never logged, exposed by `/config` or placed
  in a URL.
- **Heartbeat:** the running job's heartbeat probes `GET {TRANSLATOR_URL}/health` and renews the
  `translator` lease every `TRANSLATION_HEARTBEAT_MS`; three consecutive unhealthy beats log a
  redacted warning, stop renewing and clear the active job so expiry recovery retries it.
- **Live cues through AniDeck:** the player's `TRANSLATOR_URL` points at the AniDeck
  `/api/v1/translator` prefix, so `/cues` lands on `POST /api/v1/translator/cues`; AniDeck wakes the
  executor best effort, holds new batch dispatch for 2 s and forwards `{TRANSLATOR_URL}/cues`,
  passing translator errors through intact.
- **Addresses:** AniDeck's `TRANSLATOR_URL` is `http://translator:8080` in the sandbox and the hub
  ephemeral gate (`http://hub:8091`) in production; the explicit wake
  `POST ${HUB_URL}/ephemeral/services/translator/wake` falls back to direct submit on a 404.
- **Backoff:** `no_space` defers without consuming attempts (`15m → 1h → 6h → 12h`); transient
  failures retry at most 3 times (`1m`, `10m`) before `failed`; `done`/`skipped` are terminal for
  the same file fingerprint.

## Boot in five commands (sandbox dev/test)

Prerequisites: Node ≥ 22, pnpm ≥ 10, Docker + Compose v2, and the media-stack checkout at
`~/projects/media-stack` for the executor image (boot works without it; only the
`transmission-add` delivery needs the image). This boots the isolated sandbox only; it is not a
deploy.

```bash
pnpm install --frozen-lockfile
bash scripts/sandbox-executor.sh build
bash scripts/sandbox-up.sh
curl -fsS http://127.0.0.1:8495/health
curl -fsS http://127.0.0.1:8481/health
```

Expected: `{"ok":true,"version":"1.3.1"}` from the hub and
`{"status":"ok","db":"ok","hub":"ok","version":"0.0.0"}` from the api. The UI is
`http://127.0.0.1:8481/`; the hub is `http://127.0.0.1:8495`; Transmission RPC is
`http://127.0.0.1:8491`.

Run every command from the repository root. The scripts resolve their own directory, so they
also work from another cwd, but the paths below assume the root.

## Verify

```bash
pnpm -s format:check          # prettier (markdown is ignored by .prettierignore)
node scripts/gate.sh          # lint + typecheck + quality + contracts + test; prints GATE: PASS
bash scripts/e2e-sandbox.sh   # full pipeline proof; prints E2E: PASS
```

`node scripts/gate.sh` is the acceptance gate. It runs `lint`, `typecheck`, `quality`, `contracts`,
`test` and the player-contract probe with the Nx daemon and Nx cloud disabled, stops at the first
failure and prints exactly one line, `GATE: PASS` or `GATE: FAIL <step>`. The `contracts` step runs
every `scripts/*.test.mjs` and the contract-drift ratchet (`--strict` against
`contracts-drift-baseline.json`, so only a *new* divergence fails); see
[docs/quality-gates.md](docs/quality-gates.md).

The Transmission RPC test double lives in `tests/fake-transmission/` (scenario model, presets, a
deterministic in-memory server and a control API). Its contract suites
(`scripts/fake-transmission-*.test.mjs`) are collected by the `contracts` step automatically, and the
API integration/safety specs drive the real `TransmissionClient` over HTTP against it. An opt-in
smoke runs the **real** executor scripts against the double inside `hub-executor:local`; it is not
part of the gate. See [tests/fake-transmission/README.md](tests/fake-transmission/README.md).

```bash
node --test scripts/fake-transmission-*.test.mjs   # the double's own contract (also runs in the gate)
bash tests/fake-transmission/executor-smoke.sh     # opt-in real-executor smoke; needs Docker
```

The E2E is read-mostly: it boots or validates the stack, walks one deterministic 64 KiB
torrent through series → release → grab → hub → executor → Transmission → done hook → api
import → `media.imported` → web, and removes its fixture at the end. `--keep` leaves the
fixture for inspection; `--reset` wipes the sandbox first. See
[`docs/runbook.md`](docs/runbook.md) §6.

## Deploy, CI and the image release policy

Deploy and publish are owned by the hub pipeline, under the central rule in `/home/ravi/AGENTS.md`;
exceptions are explicit operator authorization and the hub self-deploy via `hub-deploy.sh`
(gate, snapshot, rollback). GitHub Actions is `disabled_manually` in this repo and is never an
active publish/deploy path. The common build is **local only** — `docker build -f
apps/api/Dockerfile --build-arg APP_VERSION=<semver> .` (image `anideck-api:local`, no registry
push) is a dev/test build, not a deploy. Publishing is a separate release-only stage owned by the
hub pipeline: `channel=stable` may publish immutable `vX.Y.Z` tags and, only after a clean smoke
(`/health` JSON `status=ok`, `db=ok`, `hub=ok`, `version` equal to the release, plus `/config` and
a functional route), promote `latest`; `channel=prerelease` publishes only the exact immutable tag
and never moves `latest`. No `latest` + commit-sha push directly from a build.

`.github/workflows/image.yml` remains a manual **local build reference** (`workflow_dispatch` with
an explicit semver input): it runs the gate and builds the image locally with `APP_VERSION` and OCI
labels, without login, push or tags; it is a disabled reference, not a deploy path. `release.yml`
is a disabled reference too; it never builds or pushes an image, and release/publish/smoke/promotion
belong to the hub pipeline. The Dockerfile is self-contained (installs the workspace, compiles the
packages, the api and the web bundle, prunes production dependencies), so a clean clone needs no
`dist/` built beforehand; without `APP_VERSION` the api falls back to `apps/api/package.json`
instead of silently assuming `0.0.0`.

## Runtime configuration

The contract is [`docs/contracts.md`](docs/contracts.md) §Runtime configuration. Defaults are
applied by `apps/api/src/config/config.ts`; an empty value is treated as unset, and a malformed
`API_PORT`, `IMPORT_MODE`, `LOG_LEVEL` or `HUB_URL` fails boot with every problem listed at once.

| Variable | Default | Consumed by |
|---|---|---|
| `API_PORT` | `8481` | api listen port |
| `API_HOST` | `0.0.0.0` | api bind address |
| `DB_PATH` | `./data/anideck.db` | knex/better-sqlite3 file (directory created if missing) |
| `HUB_URL` | `http://127.0.0.1:8095` | hub client and `/health` probe (sandbox: `http://hub:8095`) |
| `HUB_SUBSCRIBER_SECRET` | *(empty = verification disabled)* | HMAC check of `X-Event-Hub-Signature` |
| `HUB_LOGS_TOKEN` | *(empty = logs disabled)* | scoped `x-log-token` for the hub logs proxy and outbound API log forwarding (`service=anideck`); empty answers 503 `logs_unavailable` and disables forwarding; never in `/config` or errors |
| `LIBRARY_PATH` | `./data/animes` | import target root (sandbox: `/animes`) |
| `LIBRARY_SCAN_ON_BOOT` | `1` | `0` disables the boot scan that adopts the series and episodes already in `LIBRARY_PATH` |
| `DOWNLOADS_PATH` | `./data/downloads` | torrent data root (sandbox: `/downloads`) |
| `WEB_DIST` | `../web/dist` | static bundle served at `/` (sandbox: `/web`) |
| `IMPORT_MODE` | `copy` | `copy`, `hardlink` or `auto` (hardlink only on the same device) |
| `ANIME_INDEXERS` | `nyaa,tokyotosho` | comma-separated enabled indexer ids (registry names); unknown/research-only fails boot naming the valid ones, empty keeps all implemented |
| `LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent` |
| `APP_VERSION` | *(unset → `apps/api/package.json`)* | build/release version in `/health` and `/config` (`vX.Y.Z` normalized to `X.Y.Z`; invalid fails boot) |
| `TRANSLATOR_URL` | `http://translator:8080` | translator executor address: `POST /jobs`, `GET /health`, `POST /cues`; sandbox points at the translator, production at the hub ephemeral gate (`http://hub:8091`) |
| `TRANSLATION_JOB_TOKEN` | *(empty = every callback rejected)* | shared token for the executor callback (`X-Translation-Token`), timing-safe compared; never logged, exposed by `/config` or placed in a URL |
| `TRANSLATION_LEASE_TTL_MS` | `300000` | DB-backed `translator` lease TTL; heartbeat renews it while a batch job runs |
| `TRANSLATION_HEARTBEAT_MS` | `60000` | heartbeat interval (lease renewal + executor `/health`) for a running batch job |
| `TRANSLATION_EPHEMERAL_NAME` | `translator` | hub ephemeral service name used for the wake URL; 404 falls back to direct submit |

The api's Nest `Logger` keeps writing stdout/stderr and also forwards structured application logs
to the hub in bounded, best-effort batches (`POST ${HUB_URL}/logs`, `x-log-token` from
`HUB_LOGS_TOKEN`; details in `docs/contracts.md` §API log forwarding). Hub outages never block
requests or fail startup.

The sandbox's own knobs (`HUB_PORT`, `SANDBOX_DOWNLOADS`, `HUB_EXECUTOR_IMAGE`, …) are in
`infra/sandbox/.env.example`; `scripts/sandbox-up.sh` copies it to the git-ignored
`infra/sandbox/.env` on first boot. The root `.env.example` is a T0.1 developer draft and is
not the runtime contract — the table above is.

## HTTP surface

Everything is JSON, `camelCase` at the boundary, timestamps are ISO-8601 UTC with milliseconds.
`/health` and `/config` sit at the root; every application route is under `/api/v1`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | 200 healthy / 503 `status:unhealthy`; reports `db`, `hub` and `version` |
| GET | `/config` | non-secret runtime config, including enabled indexers |
| GET | `/api/v1/logs` | proxy of the hub logs API, always scoped to `service=anideck` |
| GET | `/api/v1/logs/export` | same filters, `anideck-logs.log` attachment text (`no-store`) |
| GET | `/api/v1/logs/stream` | SSE tail proxy (`ready`/`log`), aborts upstream on client close |
| GET | `/api/v1/logs/status` | short hub health probe (`live`, `uptime_s`, `version`, `checked_at`) |
| GET | `/api/v1/metadata/search?q=` | AniList search (30 min cache, 700 ms pacing) |
| GET/POST | `/api/v1/series` | list/add a tracked series |
| GET/PATCH/DELETE | `/api/v1/series/:id` | detail, monitor/title patch, delete |
| GET | `/api/v1/series/:id/episodes` | materialised episodes, optional `?season=` |
| POST | `/api/v1/queue` | grab a release; 202 fresh, 200 idempotent replay, 409 blocked |
| GET | `/api/v1/queue` | list, optional `?state=` |
| GET | `/api/v1/queue/:id` | detail with transitions and hub event ids |
| POST | `/api/v1/queue/:id/retry` | failed → queued and re-arms its `download.queued` outbox (same key) in one transaction; a hub outage stays pending and is retried automatically |
| POST | `/api/v1/queue/:id/cancel` | active → cancelled with `cancelled_by_user` |
| POST | `/api/v1/events/download.completed` | hub webhook; HMAC-verified when configured |
| POST | `/api/v1/events/subtitle.status` | legacy inbound subtitle result; AniDeck now produces the topic itself |
| POST | `/api/v1/events/translation-job` | authenticated translator executor callback (`X-Translation-Token`) |
| POST | `/api/v1/translator/cues` | live player cues forwarded to the translator; CORS preflight on `OPTIONS` |

`GET /api/v1/series/:id/releases` is in `docs/contracts.md` but **not mounted in v1**; see the
divergence list. The web series page calls it and renders its error state.

## Event contracts

Payloads are `snake_case` on the wire, because the hub and the Sonarr-shaped subscribers read
them that way. Publishing is idempotent: the hub deduplicates keys globally, so a retry of the
same action produces no second event.

`download.queued` is durable (spec 59): the grab writes its queue row and a `queue_outbox` row in
the same SQLite transaction, and a hub outage leaves the outbox `pending` instead of losing the
event. One `OutboxService` retries due rows on boot and on a single timer with persisted
exponential backoff and the same idempotency key, single-flight per item; after
`OUTBOX_MAX_ATTEMPTS` both the outbox and row become `failed` (`lastError='hub_unavailable'`) and
`POST /api/v1/queue/:id/retry` re-arms them atomically. Cancel retires a pending outbox in the
transition transaction, and a cancel that lands after the ack wins (the worker re-reads before
`episode.grabbed` and the audit transition only applies while the row is still `published`). On
boot, any `queued` row without an active outbox is reconciled to `pending` (or failed visibly when
unrecoverable). The other topics remain best-effort. Details in `docs/contracts.md`.

```jsonc
// download.queued — app -> hub -> transmission-add
{"download_id":"<uuid>","title":"<release title>","magnet":"magnet:?xt=urn:btih:...",
 "torrent_url":null,"info_hash":"abc...","series_id":12,"series_title":"Yagate Kimi ni Naru",
 "season":1,"episodes":[1],"indexer":"nyaa","size":1234567890,"quality":"1080p"}

// episode.grabbed — Sonarr-shaped audit event
{"event":"Grab","title":"Yagate Kimi ni Naru","series_id":12,"season":1,"episodes":[1],
 "download_id":"<uuid>","path":null}

// media.added — published by POST /api/v1/series
{"event":"SeriesAdd","title":"Yagate Kimi ni Naru","series_id":12,"anilist_id":101573,
 "path":"/animes/Yagate Kimi ni Naru"}

// media.imported — published by the importer (best effort); never requests translation
{"event":"Download","title":"Yagate Kimi ni Naru","series_id":12,"season":1,"episodes":[1],
 "path":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv",
 "download_id":"<uuid>"}

// subtitle.status — produced by AniDeck's translation control plane (source:"anideck")
{"source":"anideck","event":"translation","status":"ok|skipped|failure|deferred|translating",
 "file":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv",
 "path":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv",
 "reason":null,"seconds":12.3,"tvdb_id":123456}

// series.removed — DELETE /api/v1/series/:id
{"event":"SeriesDelete","title":"Yagate Kimi ni Naru","series_id":12,
 "path":"/animes/Yagate Kimi ni Naru","deleted_files":false}

// download.completed — Transmission done hook -> hub -> api
{"event":"torrent-done","hash":"abc...","name":"<torrent name>",
 "dir":"/downloads/anime","download_id":"<uuid or empty>"}
```

Idempotency keys: `download_id` for queue events, `<download_id>:grabbed` for
`episode.grabbed` (the hub deduplicates across topics), `series:<id>:added`,
`series:<id>:removed`, `import:<download_id>`, `file:<fileId>:removed`, and
`translation:<jobId>:<status>:<leaseToken>` for dispatch/final (`translating` on dispatch, the
mapped final status on callback) and `translation:<jobId>:<status>:recovered:<updatedAt>` for
lease recovery on `subtitle.status`. The api also
resolves a completion by infohash when `download_id` is empty, which is what the current
Transmission hook sends.

## Import and naming

The target is flat, matching prod:

```
<LIBRARY_PATH>/<titleRomaji>/<titleRomaji> - S{ss}E{ee} - <Episode Title>.<ext>
```

A missing episode title becomes `Episode {n}`; a missing extension falls back to the source
file. The importer maps torrent filenames to episodes with the same parser the scorer uses,
ignores samples and non-video files, copies through a `.part` sibling and verifies size and
sha256 before renaming into place. An existing identical target is a no-op; a different one is
`target_exists` and is never overwritten. `copy` is the default because the NTFS library has no
hardlinks; `hardlink` falls back to copy across devices and `auto` links only when `st_dev`
matches.

Failures set the queue row to `failed`, record `last_error`, and write a `blocklist` row for
the infohash (except `download_dir_missing`, `requested_files_missing` and `target_exists`,
which stay retryable; the first two defer the row back to `downloading` until the payload —
or the requested episode files of a pack — actually land on disk). A later
grab of a blocklisted infohash answers `409 {"error":"release_blocked"}`. "No peers right now"
is transient too, so the watchdog never blocklists a hash for it (T39): the swap chain bounds
the retries, and a release that lost its seeds for a few minutes can be grabbed again. A selected
pack whose real file list misses or ambiguously names a requested episode (including for rows
already `downloading`) is caught by the watchdog's pack coverage check (spec 62): the torrent entry
is removed without deleting data and the row falls back to the next ranked candidate or ends
`failed` with `pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`.

## Non-goals for v1

- Replacing Sonarr for non-anime.
- Multi-user, authentication or authorisation.
- Quality upgrades and rename passes.
- Sidecar subtitle files (`.srt`/`.vtt`) or a second translation system: the control plane's
  `subtitle.status` contract and queue chip cover the background pass, and live translation remains
  a fallback while the embedded PT-BR track is not in the file.
- qBittorrent or any download client other than Transmission.
- Prowlarr integration.
- A hosted/multi-tenant deployment: this is a single-operator, self-hosted box.

## Divergences from `docs/contracts.md` (code wins)

These are documented, not fixed here (T8.2 changes docs only):

- **`GET /api/v1/series/:id/releases` is not implemented.** No search/persist endpoint is
  mounted, so the web release table gets a 404 and shows its error state. The E2E seeds a
  release row through sqlite to prove grab → download → import. The adapters and scorer exist
  and are tested; the endpoint is the missing wiring.
- **No `?limit`/`?offset` paging.** List endpoints return the full array plus `X-Total-Count`.
- **`downloading` is never written.** The domain state exists and the completion subscriber
  accepts it, but no code moves a row from `published` to `downloading`; the exercised edge is
  `published → importing`.
- **Release TTL is not scheduled.** `deleteExpired()` exists on the repository, but no timer
  or cron calls it.

## Repository layout

```
apps/api          NestJS 11: config, DB, metadata, queue, importer, hub webhook, static bundle
apps/web          React 18 + Vite: library, series detail, queue
packages/domain   pure entities + queue state machine
packages/indexers Nyaa/TokyoTosho adapters, parser and scorer
packages/event-hub thin Nest module over @ravileal/event-hub (publish + HMAC subscriber)
infra/sandbox     compose stack, event topology, Transmission hook, state under ./data
scripts           gate, sandbox scripts, probes, E2E
fixtures          recorded AniList/RSS/importer corpus used by tests
docs              contracts, plan, task specs, runbook, architecture, evidence
```

Tests run with vitest through Nx; integration tests use temporary SQLite files and fixture
replays, never the live network. The only live-network commands are the probes and the E2E
(which calls AniList and creates its torrent locally).
