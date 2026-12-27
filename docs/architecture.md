# Architecture — AniDeck v1

How the merged code is put together, why the boundaries are where they are, and what breaks
when a component is unavailable. This documents the implementation, not the plan: where the
two disagree, the code wins and the difference is called out. The HTTP and event contracts
are frozen in [`contracts.md`](contracts.md).

## Components

| Component | Code | Responsibility |
|---|---|---|
| web | `apps/web` | React 18 + Vite UI: library grid, add dialog, series detail, queue fed by one SSE connection (rows and download numbers, no polling), and the TV shell (`/`, `/season`, `/logs`, series detail and AniList preview). The TV shell owns mobile pull-to-refresh: mounted screens register their own reload, and gestures are enabled only on mobile widths or the app runtime. Served by the api at `/`. |
| api | `apps/api` | NestJS 11 single ingress: `/health`, `/config`, metadata search, series, queue, importer, hub webhook, translation control plane (jobs, lease scheduler, executor client, authenticated callback, live `/cues` proxy), hub logs proxy (`/api/v1/logs*`, scoped to `service=anideck` with `x-log-token`), outbound structured log forwarding to the hub (`HubLogsLogger`/`HubLogEmitter`), static bundle. |
| domain | `packages/domain` | Pure entities, queue state machine, `shouldImport`/infohash guards. No IO. |
| indexers | `packages/indexers` | `IndexerAdapter` port, Nyaa and TokyoTosho RSS adapters, release parser and scorer, profile validation. |
| event-hub module | `packages/event-hub` | Nest module over `@ravileal/event-hub@1.4.0`: publisher, HMAC delivery verifier, subscriber base controller, no-op publisher. |
| event hub | `ghcr.io/ravileal/event-hub:1.4.0` | Topic fan-out, producer routing (`/ingest?origem=`), deliveries, retries, disposable executor dispatch, scheduled activities. |
| executor | `hub-executor:local` (media-stack) | Runs one `command` subscriber per delivery. `transmission-add` (`download.queued`) asks the api (`GET /api/v1/queue/:id`, `ANIME_API_URL`) before adding a torrent and treats a `cancelled` row as a no-op (exit 0, no add, torrent removed if a retry brought it back); `transmission-remove` (`file.removed`) is the other AniDeck command and honours `torrent_action`, deselecting a file from a pack (`keep`) and only dropping the torrent on the last one (`remove`). |
| Transmission | `lscr.io/linuxserver/transmission` | Real BitTorrent client. `script-torrent-done` posts to the hub. |
| translator executor | `media-stack` translator (ephemeral) | Stateless technical executor under the hub's ephemeral lifecycle (`idle_after_seconds=300`): accepts `POST /jobs` (202 accepted, 409 busy), runs `translate-episode.sh`, reports the outcome to `POST /api/v1/events/translation-job` with `X-Translation-Token`, and serves `POST /cues` with priority over batch work. It has no queue of its own and publishes nothing to the hub. |
| SQLite | `infra/sandbox/data/api/anideck.db` | Series, episodes, files, playback verdicts (per file identity), releases, queue rows, transition audit, blocklist, translation jobs/lease (`translation_jobs`, `translation_lease`), per-file subtitle results (`queue_item_translations`). |
| sandbox | `infra/sandbox` | Isolated compose project, 12-topic topology, host ports 8481/8491/8495. |

## Diagram

Matches plan §2, with the executor and the storage it touches made explicit.

```mermaid
flowchart TB
  Web["web (React)<br/>library · series · queue"] -->|"same origin /api/v1"| Api
  Plex["Plex / Jellyfin"] -.->|"reads"| Library[("library<br/>/animes")]

  subgraph ApiBox["api (NestJS 11)"]
    Api["metadata · series · queue<br/>importer · static bundle"]
  end

  Api -->|"GraphQL"| AniList["AniList"]
  Api -->|"RSS"| Feeds["Nyaa / TokyoTosho"]
  Api -->|"publish download.queued<br/>episode.grabbed · media.*"| Hub["event-hub 1.4.0"]
  Api -->|"wake via hub gate · POST /jobs"| Translator["translator executor (ephemeral)"]
  Translator -->|"callback /api/v1/events/translation-job<br/>X-Translation-Token"| Api
  Api -->|"publish subtitle.status<br/>source: anideck"| Hub
  Translator -.->|"writes PT-BR track"| Library
  Player["player"] -->|"POST /api/v1/translator/cues"| Api
  Api -->|"POST /cues (wake + forward)"| Translator

  Hub -->|"command delivery"| Executor["hub-executor (disposable)<br/>transmission-add"]
  Executor -->|"RPC torrent-add"| Transmission["Transmission"]
  Transmission -.->|"writes"| Downloads[("downloads<br/>/downloads")]
  Transmission -->|"script-torrent-done<br/>POST /ingest?origem=transmission"| Hub
  Hub -->|"webhook download.completed<br/>HMAC"| Api
  Api -->|"import (copy / hardlink)"| Library
```

The api is also the producer for the Sonarr-shaped topics (`media.added`, `episode.grabbed`,
`media.imported`, `file.removed`, `series.removed`) and, through the translation control plane, for
`subtitle.status` (`source:"anideck"`), so existing subscribers keep working without learning a new
schema.

## Data flow

### 1. Add a series

1. `GET /api/v1/metadata/search?q=` asks AniList (search, limit 10). The client spaces calls
   700 ms apart, honours `X-RateLimit-*`, retries one 429 after `Retry-After` (capped at 5 s),
   and caches successful answers for 30 minutes (LRU, 500 entries, in-memory).
2. `POST /api/v1/series {anilistId}` fetches the media by id, inserts `series`, and materialises
   episodes `1..episodesTotal` for season 1. The `(series_id, season, number)` unique index
   makes this idempotent.
3. The api publishes `media.added` with key `series:<id>:added`. The write is already durable;
   a hub outage is logged and does not roll the add back.

### 2. Find releases

The adapters build Nyaa RSS URLs (`?page=rss&c=<categories>&f=0&term=<title>`) and TokyoTosho
RSS URLs, returning `RawRelease` rows (size, seeders, infohash, guid, raw fields). The parser
turns titles into resolution/source/codec/audio/group/season/episodes/subs/version and the
scorer ranks them against a per-series profile (`required`, `preferred`, `rejected`,
`preferPtbr`, `preferredGroups`, `maxSizeGb`). Rejection beats score; `unsure` is shown, never
auto-grabbed.

**v1 gap:** the adapters, parser and scorer are implemented and tested, but there is no
`GET /api/v1/series/:id/releases` route and no scheduler that fills `releases`. The web
series screen calls the contract path and shows its error state. The E2E seeds one release
row directly so the rest of the pipeline is real.

### 3. Grab and download

1. `POST /api/v1/queue {releaseId}` loads the release, rejects a blocklisted infohash with
   `409 release_blocked`, and returns an existing active row for the same release unchanged
   (200) instead of creating a second one.
2. A fresh row is inserted as `queued` with a uuid. That uuid is the `download_id` of every
   later event. The release infohash becomes `magnet:?xt=urn:btih:<hash>`; when the feed has
   no infohash (TokyoTosho), the feed `guid` becomes `torrent_url` instead.
3. `download.queued` is written with the row's frozen outbox record in the same SQLite transaction
   and published (key = `download_id`). Success records the hub event id, marks the outbox
   `delivered` and moves the row to `published`; then `episode.grabbed` is published with key
   `<download_id>:grabbed` and its event id is appended as a `published → published` audit
   row (there is no "grabbed" state). A hub outage leaves the outbox `pending` with exponential
   persisted backoff (`OUTBOX_RETRY_BASE_MS`..`OUTBOX_RETRY_MAX_MS`, capped by
   `OUTBOX_MAX_ATTEMPTS`); `OutboxService` drains it on boot and on one unref'd timer with the same
   idempotency key, never requiring a user request or a host cron. Exhaustion moves both outbox
   and row to `failed` (`last_error='hub_unavailable'`) for manual retry; cancel retires the
   pending outbox in the same transaction and delete cascades it.
4. The hub delivers `download.queued` to `transmission-add` in the executor. The command reads
   `EVENT_HUB_EVENT`, calls `torrent-add` with `download-dir=/downloads/anime`, and exits 0
   when the infohash already exists. A missing magnet/URL is an error exit; the hub records it
   in `deliveries`.
5. Transmission downloads into `/downloads/anime/<torrent name>`.

### 4. Import

This is the complete completion path — torrent → hook → hub → api → library:

1. Transmission fires `script-torrent-done` (`/config/on-torrent-done.sh`) with
   `TR_TORRENT_HASH`, `TR_TORRENT_NAME`, `TR_TORRENT_DIR`.
2. The hook POSTs `{"event":"torrent-done","hash","name","dir"}` to
   `http://hub:8095/ingest?origem=transmission`. It always exits 0 and logs one line.
3. The hub's `transmission` producer routes `torrent-done → download.completed` and maps
   `hash → info_hash`, `name → name`, `dir → dir`, `download_id → download_id` (empty in v1).
4. The hub webhook delivers to `POST http://api:8481/api/v1/events/download.completed`,
   signed with `HUB_SUBSCRIBER_SECRET`. The api verifies the raw body, requires a numeric
   `X-Event-Hub-Event`, and runs the subscriber.
5. `QueueService.complete` resolves the row by non-empty `download_id`, else by infohash
   (case-insensitive, most recent match). An unknown torrent is `200 unknown_download` — never
   a 4xx, because the hub would retry forever for a torrent that is not ours.
6. A matching `published|downloading` row moves to `importing`. The importer resolves the
   download location inside `DOWNLOADS_PATH` (reported `dir`, its `<name>` child, the
   conventional `downloads/anime/<name>`, then a bounded directory search), lists video files,
   maps filenames to episodes, copies/hardlinks atomically and verifies size + sha256, then
   writes `episode_files` and `episodes.has_file=1`. The same import asks the player to open each
   placed file and persists the verdict (state/reason + path/size/mtime identity) in that file row:
   a failed probe still imports and is stored as `player_unavailable`; a legacy or unprobed file
   stays `unverified`; only a verified same-identity file is `ready`, and a replaced file
   invalidates the old verdict.
7. On success the row becomes `imported` and the api publishes `media.imported` once per file, with
   key `import:<download_id>:<episode>` — the episode is part of the key so a pack does not collapse
   into its first event. On failure the row becomes `failed` with a machine-readable
   `last_error`; non-transient codes write a `blocklist` row.
8. Repeated deliveries are safe: an `imported` row answers `already_imported` without calling
   the importer; an identical target file is skipped; a different target is a conflict, never
   an overwrite.

### 4.1 A library that predates the tracker

A stack can be pointed at a folder that already holds anime, and then there is no completion to
deliver. The api walks the library once at boot (`LibraryBootScanService` → the same
`LibraryScanService` the manual route runs, with `adopt: true`) and writes the `episode_files` rows
those files deserve. The boot hook only starts the run — `/health` keeps answering while the tree is
walked — and a second boot finds every series and link already written, so a restart costs nothing.
`LIBRARY_SCAN_ON_BOOT=0` restores the manual-only behaviour.

### 4.2 Translation control plane

AniDeck owns translation state, the single batch slot and live-cue priority. The translator is a
technical executor with no queue; `media.imported` is not a translation request and the old
`translator` webhook on that topic is retired. The flow has five steps:

1. **Import or play → job.** After an import places files, the importer calls
   `TranslationService.enqueueForFile` for each file; playback calls
   `TranslationService.requestForPlayback` when there is no embedded or already-stored PT-BR track.
   Both stat the library file for its `size:mtime_ns` fingerprint and upsert one row in
   `translation_jobs` by unique `path` (import/playback never fail because translation cannot be
   queued; a missing or unreadable file creates no job). A new fingerprint resets the row to
   `queued`; the same fingerprint bumps priority for active states, ignores terminal `done`/`skipped`,
   and resets `failed` to `queued` with attempts 0.
2. **Scheduler + lease.** `TranslationScheduler` runs one unref'd timer and a serialized,
   single-flight tick. `claimDue` acquires the DB-backed `translator` lease and claims one due job
   atomically in the same transaction, so two API replicas cannot run two batch jobs at once. A
   running job keeps the lease alive through a chained heartbeat (`TRANSLATION_HEARTBEAT_MS`) that
   pings the executor's `/health` and renews `lease_expires_at`; three consecutive unhealthy beats
   abandon the lease (no renewal on the third, active job cleared) so expiry recovery can
   redispatch it. An expired lease (`TRANSLATION_LEASE_TTL_MS`) is recovered as a transient
   failure.
3. **Hub wake / gate.** The scheduler calls
   `POST ${HUB_URL}/ephemeral/services/{TRANSLATION_EPHEMERAL_NAME}/wake` to let the hub start the
   ephemeral translator (gate in production: `TRANSLATOR_URL=http://hub:8091`). A 404 means the hub
   has no ephemeral service (the old sandbox) and the scheduler falls back to submitting directly to
   `TRANSLATOR_URL`. It then submits `POST {TRANSLATOR_URL}/jobs` with the job id, lease token, path
   and fingerprint: 202 is accepted, 409 means busy and requeues the job after 30 s without
   consuming an attempt. On acceptance it publishes `subtitle.status` with `status:"translating"`.
4. **Translator executor.** The executor translates the file in place (embedding the PT-BR track in
   the MKV; no sidecar) and reports the outcome by calling
   `POST /api/v1/events/translation-job` with `X-Translation-Token` (`TRANSLATION_JOB_TOKEN`,
   compared timing-safe; empty rejects every callback). Live player cues arrive at
   `POST /api/v1/translator/cues` — the player's `TRANSLATOR_URL` points at AniDeck's
   `/api/v1/translator` prefix — where AniDeck records live activity (best-effort hub wake), holds
   new batch dispatch for 2 s, and forwards `POST {TRANSLATOR_URL}/cues` with a 30 s timeout, 4 MiB
   JSON limit and translator CORS headers. Translator statuses/bodies pass through intact; client
   failures answer 503 `{error:'model_not_loaded'}` so the player keeps the original subtitle.
   `OPTIONS` answers 204.
5. **Callback → status → playback.** The callback validates the body, finds the job and checks the
   lease token; unknown jobs and stale tokens answer 200 `accepted:false` and change nothing. An
   accepted outcome maps `done→ok`, `skipped→skipped`, `deferred→deferred`, `failed→failure`, applies
   the backoff policy (`no_space` 15m → 1h → 6h → 12h without consuming attempts; transient failures
   at most 3 attempts with 1m and 10m delays, then `failed`), publishes `subtitle.status`
   (`source:"anideck"`, `event:"translation"`, file/path/reason/seconds/tvdb_id) and records it
   locally in `queue_item_translations`. The next playback sees the stored `ok` delivery and serves
   `ptbr/translated`; terminal `skipped` reasons stop further requests. A legacy
   `POST /api/v1/events/subtitle.status` delivery still records the same way for older publishers.

The hub is the maestro of the executor lifecycle: it wakes it through the gate and its reaper stops
the container after ~5 minutes idle; the heartbeat keeps it awake while a job runs, and the
scheduler releases the lease when the job finishes so the executor can sleep.

### 5. Read paths

The web bundle is served by the api itself (single ingress). Static files are tried first,
then `index.html` for GET/HEAD paths whose last segment has no dot; `/api`, `/health` and
`/config` are reserved and keep their own routing/404. The queue page holds one SSE connection
(`GET /api/v1/queue/stream`) and has no timer: the api pushes the rows after every write and the
download numbers as the hub samples them, and a connect answers with a fresh list (that is also the
"Atualizar" button). The library page reads the same contract endpoints the api serves.

`/logs` applies the same single-ingress rule to logs: the api is the only service that talks to
the hub (`GET ${HUB_URL}/logs`, `/logs/export`, `/logs/stream`, `/health`, and `POST ${HUB_URL}/logs`
for outbound forwarding), always forcing `service=anideck` and attaching the scoped
`HUB_LOGS_TOKEN` as `x-log-token`. The Nest logger keeps painting stdout/stderr and mirrors
application logs through `HubLogsLogger`/`HubLogEmitter` in bounded best-effort batches (canonical
context→module mapping, framework bootstrap noise dropped, failures swallowed, flush on shutdown).
There is no local durable log buffer or console in the api or web: the screen reads the hub
history, tails its SSE stream, and copy/export go through `/api/v1/logs/export`. “Limpar console”
only empties the local table.
The sequence — connect, write, push, debounce — is drawn in `docs/queue-stream.mmd`
(render: `docs/evidence/queue-stream.png`).

## Invariants

1. **No direct app ↔ Transmission link.** The api never speaks RPC to Transmission and does
   not know its address. The only bridge is the `download.queued` → `transmission-add`
   command subscriber, the mechanism prod already uses for `prioritize-episodes`.
2. **No script in a service container.** No business logic is baked into or exec'd inside a
   running service. The app never execs into Transmission; the done hook is a read-only,
   one-line producer. All decision logic is in the api or in the executor image. A new
   behaviour means a new subscriber/command, not a patch to a running container.
3. **Sandbox/dev goes through compose and scripts; deploy goes through the hub pipeline.** The
   sandbox is one compose project with its own network, ports, DBs and bind mounts. No host
   daemon, package, cron or sudo. Prod is untouched by default: the media-stack side is opt-in
   (`ANIME=1`) and renders the old compose byte-identically when off. Production deploy/publish
   uses the hub pipeline (central rule in `/home/ravi/AGENTS.md`), not manual compose/build.
4. **Persistence before publication.** Series adds, queue rows, imports and translation jobs
   are committed before the hub sees an event. A hub outage never rolls back a user-visible write;
   it leaves an audit trace (`last_error`, delivery status) and stays retryable.
5. **AniDeck owns translation; the translator executes.** `media.imported` never requests
   translation; import/playback enqueue `translation_jobs`, the DB-backed `translator` lease
   serializes batch work, the executor reports through the authenticated callback, and AniDeck is
   the producer of `subtitle.status`. The player's live `/cues` go through AniDeck
   (`POST /api/v1/translator/cues`), and production's `TRANSLATOR_URL` points at the hub ephemeral
   gate (`http://hub:8091`).
6. **Idempotency at every hop.** Hub keys are global; the queue is idempotent per active
   release; the importer is idempotent by sha256; `transmission-add` is idempotent by infohash.
7. **Path containment.** A completion `dir` is only trusted inside `DOWNLOADS_PATH`; a delete
   only unlinks inside `LIBRARY_PATH`. Anything outside is refused/logged, not followed.

## Queue state machine

`packages/domain/src/queue-state.ts` is the single table; the api only chooses which legal
edge a request uses.

| From | To | Trigger / condition |
|---|---|---|
| `queued` | `published` | `download.queued` accepted by the hub; event id recorded |
| `queued` | `cancelled` | `POST /queue/:id/cancel` |
| `published` | `downloading` | **defined but not emitted in v1** — no code writes it |
| `published` | `importing` | `download.completed` subscriber; the normal v1 edge |
| `downloading` | `importing` | accepted by the subscriber if a future producer writes `downloading` |
| `importing` | `imported` | importer succeeded (files placed or already identical) |
| `importing` | `failed` | importer rejected/threw; `last_error` carries the code |
| `queued`/`published`/`downloading` | `cancelled` | `POST /queue/:id/cancel`; `last_error='cancelled_by_user'` |
| `queued`/`published`/`downloading` | `failed` | explicit failure path |
| `published`/`downloading` | `swapped` | the torrent watchdog replaced the row with the next candidate (T28.3) |
| `failed` | `queued` | `POST /queue/:id/retry` (only edge out of `failed`) |
| `imported`/`cancelled`/`swapped` | — | terminal; retry/cancel answer 409 |

Rules encoded around the table:

- `cancel` is legal only from `queued|published|downloading` and moves the row to `cancelled`;
  `importing` is past the point and answers 409, as do the terminal states `imported`, `failed`,
  `cancelled` and `swapped`. A cancelled row never retries; the release can be grabbed again because
  `cancelled` is not an active state.
- `retry` is legal only from `failed`; it bumps `attempts`, clears `last_error`, moves the row
  to `queued` and re-arms (or creates) its `download.queued` outbox `pending` in **one SQLite
  transaction** with the same idempotency key (`origin='retry'`, attempts/backoff reset), then
  attempts a publish. The hub deduplicates, so a retry does not create a second event row. A
  second DB-only `queued → queued` transition records the new event id; a hub outage keeps the
  row `queued` with `lastError='hub_unavailable'` and the outbox pending for the automatic retry.
- A hub outage during grab leaves the row `queued` with `lastError='hub_unavailable'` and its
  outbox `pending` with a persisted backoff; the request still answers 202 so the user does not
  create a duplicate grab. While the outbox is pending, a second grab/watch of the same release
  reuses the row and `extend` refreshes the pending payload (`episodes`/`active_episodes`) instead
  of creating a second key; cancel marks the pending outbox `cancelled` in the same transaction,
  dismiss/delete cascades it, and `queue.reconcile` never marks such a row `torrent_missing`. On
  boot, any `queued` row without an active (`pending|delivered|cancelled`) outbox — a legacy
  `queued`+`hub_unavailable` row or one left by a crash between writes — is rebuilt as `pending`
  (a `failed` outbox is re-armed in place) or fails with `hub_unavailable` when unrecoverable
  (never silently dropped). A row cancelled while its ack was in flight wins: the worker re-reads
  before `episode.grabbed` and the audit transition is conditional on the row still being
  `published`.
- Deleting a library file purges the settled queue row that imported it (a multi-episode pack row
  is trimmed to its remaining episodes) with its transition history, clears the episode's
  `removedEpisodes` stamps and drops the blocklist refusals of that torrent's hash plus the series'
  `target_exists` rows; a live row is left alone because it is a running download. The `file.removed`
  event also carries the pack verdict (T25.3): `torrent_action='keep'` while another episode of the
  same torrent still has a file, so the executor deselects just that file and the pack keeps running;
  `'remove'` only when the deleted file was the last one, which is when the client may drop the
  torrent. Deleting the torrent payload (`DELETE /queue/:id/file`) stamps `downloadRemovedAt` and is
  legal only from a terminal state, so an `importing` copy is never raced.
- A repeated completion for an `imported` row is `200 {ok:true,imported:true,
  reason:'already_imported'}`; a completion for a non-eligible state is `200 not_eligible`;
  an unknown torrent is `200 unknown_download`.

## Torrent watchdog

A torrent that nobody seeds sits at 3 % forever, so the api probes it instead of waiting. The clock
lives in the hub: the `torrent-watchdog-tick` activity publishes `torrent.watchdog.tick` every 60 s
and delivers it to the api, which runs one pass at a time over the `published`/`downloading` rows
older than `TORRENT_WATCHDOG_MIN_AGE_SECONDS` (default 60). For every due row the pass first checks
pack coverage (real torrent file list against the season's active episodes, spec 62): a missing or
ambiguous episode preempts health, removes the torrent entry-only and falls back to the next ranked
candidate or fails the row with `pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`; a torrent
still used by another active row keeps the payload. Rows that pass coverage then get the hub's
synchronous `POST /run` for the `torrent-health` of **all** their infohashes in one command (one
disposable container per pass), and the verdict snapshot plus a strike count is recorded. Healthy
rows at or above 90% or making progress reset strikes; below 90% with no progress for
`TORRENT_WATCHDOG_STALL_SECONDS` (default 60, `0` disables) triggers the stall fallback. With
nothing in `queued`/`published`/`downloading` a pass pauses the activity, and a grab or a retry
resumes it; the boot reconciles the state so a restart never leaves the clock frozen. A hub failure
is a failed probe, not a failure: strikes stay untouched and nothing is swapped — and only the rows
a partial answer left out keep their strikes.

`healthy`/`complete`/`stopped` reset the strikes; `no_peers`/`idle`/`missing` add one. At
`TORRENT_WATCHDOG_STRIKES` the api removes the torrent, picks the best remaining candidate through
the one selection rule, and queues it through `GrabService` (chain fields on the new row, old row
`swapped`). Past `TORRENT_WATCHDOG_MAX_SWAPS` (or with no candidate) the old row fails with
`no_healthy_peers` and the airing scan owns the episodes again. A hash is never blocklisted for a
transient health or coverage failure. Every attempt lands in `download_swaps`, which backs both the
chain history and the notification feed.

## Storage layout

Sandbox host paths (all outside the repo except the two `data` roots):

| What | Host | Container |
|---|---|---|
| hub DB + backups | `infra/sandbox/data/hub/` (root-owned, git-ignored) | `/data` |
| api SQLite | `infra/sandbox/data/api/anideck.db` | `/data/anideck.db` |
| Transmission config/resume | `infra/sandbox/data/transmission/` | `/config` |
| downloads | `/mnt/hdd/anime-tracker-sandbox/downloads` | `/downloads` |
| library | `/mnt/hdd/anime-tracker-sandbox/animes` | `/animes` |
| topology + hook | `infra/sandbox/{events.json,transmission/on-torrent-done.sh}` | `/data/events.json`, `/config/on-torrent-done.sh` (ro) |

The dev compose at the repository root is a separate project (`anideck-dev`): one api
service, a named database volume and `./data/{downloads,animes}` binds. It never shares state
with the sandbox.

Library layout is flat, matching prod: `<LIBRARY_PATH>/<titleRomaji>/<titleRomaji> -
S{ss}E{ee} - <Episode Title>.<ext>`. There is no `Season 01` directory.

## Event idempotency

The hub deduplicates idempotency keys **globally**, not per topic. That is why
`episode.grabbed` cannot reuse `download_id`: it would collide with `download.queued` and be
silently dropped.

| Event | Key | Producer | Consumer |
|---|---|---|---|
| `download.queued` | `download_id` | api grab/retry | `transmission-add` (command) |
| `episode.grabbed` | `<download_id>:grabbed` | api grab | audit/UI consumers |
| `media.added` | `series:<id>:added` | api add series | Sonarr-shaped subscribers |
| `media.imported` | `import:<download_id>:<episode>` | importer (one event per file) | library refreshers |
| `series.removed` | `series:<id>:removed` | api delete | Sonarr-shaped subscribers |
| `file.removed` | `file:<fileId>:removed` | api delete with files | Sonarr-shaped subscribers; `transmission-remove` drops the torrent by `info_hash` only on `torrent_action='remove'`, and deselects the file on `'keep'` |
| `download.completed` | producer-defined; not re-published by the app | transmission hook → hub | api webhook |

Subscriber idempotency is separate from hub dedupe, because the hub retries a delivery whose
HTTP call failed:

- resolve by `download_id`, else infohash; unknown → 200 (do not retry forever);
- already `imported` → no-op;
- same source content already at the target → skipped, counted as imported;
- different content at the target → `target_exists`, never overwrite, no blocklist row (T25.1): the
  user deletes the file and grabs again;
- permanent failure → blocklist by infohash; a later grab gets `409 release_blocked`.

## Scheduled activities

The sandbox topology is the single source of the clock: `infra/sandbox/events.json` declares the
`airing.scan` topic, its `anideck-airing` webhook subscriber and the `airing-scan` activity
that publishes to it. There is no host cron and no side channel — the hub owns the schedule.

- On boot the hub reconciles the `activities` section **by `slug`**: an absent slug is created, a
  declared one is patched only where the file says something, and a second boot creates nothing
  twice. The slug is therefore the activity's identity and never changes afterwards;
  `--config-prune` retires whatever disappeared from the file.
- `airing-scan` runs `{"kind": "interval", "interval_minutes": 30}` with action
  `publish_event` and payload `{"reason": "schedule"}`. Any other field inside the schedule
  object is rejected by the hub (`unsupported_schedule_field`).
- A firing publishes an ordinary event, so the api's scan is a webhook subscriber exactly like
  `download.completed`: same HMAC contract, same delivery rows, same retries and `/deliveries`
  visibility. That subscriber carries `timeout_ms: 120000` (the scan walks up to 25 series
  against AniList) and `max_attempts: 3` (the next slot is 30 minutes away, so a fourth attempt
  buys nothing).
- The activity does not only refresh: each due episode of a monitored series whose
  `auto_download` is on is queued in the same run through `GrabService`, the same writer the
  download button uses.
- The same clock can be advanced by hand: `POST /api/v1/queue/refresh` runs
  `download-progress-tick` now, so the queue screen never waits up to 15 s for the next slot. The
  api only triggers the activity; the sample itself still travels through the hub.

## When the hub is down

The api treats the hub as best-effort and keeps the local truth in SQLite.

- **Boot / `/health`:** the api still starts and `/health` reports the dependency honestly: with
  `"hub":"down"` it answers HTTP 503 and `"status":"unhealthy"`. The api keeps serving local reads
  and writes; the healthcheck and deploy gate see the dependency failure instead of a false 200.
- **Grab:** `EventPublisher` retries once on a transport error, then returns
  `{eventId:null,status:0}` instead of throwing. The queue row stays `queued` with
  `lastError='hub_unavailable'` and its durable `download.queued` outbox stays `pending`; the
  endpoint answers 202. `OutboxService` retries automatically with the same idempotency key and
  persisted exponential backoff (`OUTBOX_RETRY_BASE_MS`..`OUTBOX_RETRY_MAX_MS`), on boot for due
  rows and on its single unref'd timer, single-flight per item. Success moves the grab row to
  `published` and publishes `episode.grabbed` (retry only audits `queued → queued`). At
  `OUTBOX_MAX_ATTEMPTS` the outbox and row become `failed` with `lastError='hub_unavailable'`;
  `POST /queue/:id/retry` re-arms the same key and commits the `failed → queued` transition with
  that re-arm in one transaction. Cancel marks a pending outbox `cancelled` in the transition
  transaction; dismiss of a `failed`/`cancelled` row cascades the outbox row. A cancel that lands
  after the ack re-reads before `episode.grabbed` and the audit transition is conditional on the
  row still being `published`, so `cancelled` is never overwritten.
- **Import:** the files and DB rows are written first. Publishing `media.imported` is
  best-effort: a failure is logged and lost (the outbox is dedicated to `download.queued`; the
  other topics remain best-effort). The import itself still answers 200 and the queue row stays
  `imported`.
- **Legacy rows:** on boot, any `queued` row without an active (`pending|delivered|cancelled`)
  outbox — a legacy `queued`+`hub_unavailable` row or one left by a crash between writes — gets a
  `pending` outbox with payload rebuilt from the row (a `failed` outbox is re-armed in place) or
  becomes `failed` with the same visible reason when unrecoverable, so nothing stays silently
  stuck.
- **Recovery:** start the hub; due pending outboxes are drained automatically on boot or on the
  next backoff expiry (or retry a `failed` row explicitly). The `transmission-add` executor and
  the importer are both idempotent, so a repeated delivery is safe.

## Failure modes

| Failure | Observable | Behaviour | Recovery |
|---|---|---|---|
| Hub down at boot | `/health` answers 503 with `"status":"unhealthy"` and `"hub":"down"` | api keeps serving reads/writes; publishes return `eventId:null` | start hub; retry the queue row |
| Hub down during import publish | `media.imported` missing; import still succeeded | logged, not retried | re-publish manually or wait for the next import; DB is correct |
| Hub webhook non-2xx | hub `deliveries` shows attempts/backoff | hub retries (`max_attempts=5`, `backoff_ms=2000`) | fix api, let it retry; delivery is idempotent |
| Wrong HMAC secret | webhook answers 401 | hub retries then gives up | set the same secret in `HUB_SUBSCRIBER_SECRET` and `events.json` |
| Transmission RPC down | `transmission-add` delivery fails with exit code | hub records the command output; retries | start Transmission; retry the queue item |
| Torrent not ours / unknown hash | `200 unknown_download` | deliberately not an error | nothing to do |
| Download dir missing | `last_error='download_dir_missing'`; not blocklisted | import fails, hub already got 200 | fix the path/torrent, re-send `download.completed` or retry after the file lands |
| Target exists, different content | `last_error='target_exists'`; not blocklisted | import fails, the file on disk is untouched | delete the file from the series screen, then grab the release again |
| No video files / sample-only | `last_error='no_video_files'` | blocklisted | inspect the release; do not re-grab blindly |
| Any other import exception | `last_error` = message, blocklist row | treated as non-transient | fix cause; delete the blocklist row to allow a re-grab |
| AniList down / 429 | metadata/add returns an error (Nest 500) | client retries one 429, then typed error | retry later; cached answers still serve |
| Indexer feed drift | probe fails / `IndexerUnavailableError` | adapters reject instead of silently returning fewer rows | fix adapter/fixture; probes catch drift weekly |
| Disk full / permission denied | import `failed` | exception is non-retryable and gets blocklisted | free space/fix ownership, then clear that infohash from the blocklist |
| SQLite unavailable | `/health` answers 503 with `"status":"unhealthy"` and `"db":"down"`; routes fail | api stays up, reads/writes error | fix the volume/permissions; restart |

## Trust and secrets

The only inbound authenticated surface is the hub webhook. `HUB_SUBSCRIBER_SECRET` enables
HMAC-SHA256 verification over the **raw** request body; an empty value disables verification
and logs one warning at boot. The sandbox uses the literal `sandbox-secret` in both
`infra/sandbox/.env` and `events.json` because event-hub 1.4.0 does not interpolate
environment variables into the topology. Prod must use its own secret through `.env` and
never reuse the sandbox literal.

`GET /config` intentionally exposes only the non-secret subset (`libraryPath`,
`downloadsPath`, `hubUrl`, `importMode`, `version`, `indexers`). Credentials stay in the
environment; they are never serialised into a response or a DTO.