# API + event contracts (v1)

Status: **frozen** for P1–P8. Every task implements against this file; if something here is wrong,
change this file in the same branch and say so in the commit body — never diverge silently.

## Runtime configuration

The names below are what `apps/api` reads: `config.ts` turns 36 of them into `AppConfig`, and seven are
read at their use site (`APP_VERSION`, `DB_CLIENT`, `DB_URL`, `SEASON_CACHE_PATH`,
`TRANSMISSION_USER`/`TRANSMISSION_PASS`, `WATCHED_REMAINING_RATIO`). A deployment is allowed to expose them under a different name — check
[Deployment aliases](#deployment-aliases) before writing a runbook line, because the container key
is not always the knob an operator sets.

| Variable | Default | Consumed by |
|---|---|---|
| `API_PORT` | `8481` | `apps/api` listen port |
| `API_HOST` | `0.0.0.0` | `apps/api` bind address |
| `DB_PATH` | `./data/anideck.db` | knex/better-sqlite3 file (dir is created if missing) |
| `SEASON_CACHE_PATH` | beside `DB_PATH` (`season-cache.json`) | file of the season listing cache (T63): per-window TTLs that must survive a restart; `:memory:` keeps it in the process |
| `HUB_URL` | `http://127.0.0.1:8095` | event-hub client (sandbox: `http://hub:8095`) |
| `TRANSMISSION_URL` | `http://127.0.0.1:9091/transmission/rpc` | Transmission RPC read by pack-file selection (sandbox: `http://transmission:9091/transmission/rpc`) |
| `TRANSMISSION_USER` | *(empty = no auth)* | Basic-auth user for that RPC; ignored unless `TRANSMISSION_PASS` is also set. Production sets both from the stack `.env` (the same pair the hub hands its executor); the sandbox sets neither, and its RPC has no credentials |
| `TRANSMISSION_PASS` | *(empty = no auth)* | the password of that pair |
| `HUB_SUBSCRIBER_SECRET` | *(empty = verification disabled)* | HMAC check of `X-Event-Hub-Signature` |
| `HUB_LOGS_TOKEN` | *(empty = logs disabled, 503 `logs_unavailable`)* | scoped service token sent as `x-log-token` to the hub logs API (`service=anideck`) by both the read proxy and outbound API log forwarding; empty disables forwarding/proxy; never exposed by `/config`, logs, URLs or errors. The sandbox compose forwards `${HUB_LOGS_TOKEN:-}` and `.env.example` documents the empty key; production reads it from the stack env; no token value is committed |
| `LIBRARY_PATH` | `./data/animes` | import target root (sandbox: `/animes`) |
| `DOWNLOADS_PATH` | `./data/downloads` | torrent data dir root (sandbox: `/downloads`) |
| `WEB_DIST` | `../web/dist` | static dir served by the api at `/` |
| `CORS_ORIGINS` | *(empty = any origin echoed)* | comma-separated `scheme://host[:port]` allowlist for the single ingress; empty or `*` echoes the caller's origin (never a literal `*`), an entry with a path or a bad scheme fails the boot; no deployment sets it |
| `IMPORT_MODE` | `copy` | `copy` \| `hardlink` \| `auto` (auto = hardlink only on the same device) |
| `ANIME_INDEXERS` | `nyaa,tokyotosho` | comma-separated indexer ids exactly as in the registry (`nyaa`, `tokyotosho`), read in `config.ts` and validated against the registry at boot: an unknown or research-only id (`anidex`, `animetosho`) fails the boot naming the implemented ids, never a silent fallback; empty/absent (or only blanks/commas) keeps every implemented indexer. Feeds the release search (`getIndexers`) and `GET /config` (`indexers`). Production reaches the container through the media-stack setup (`.env` → `docker-compose.anime.yml`, same name); the sandbox sets it in `infra/sandbox/.env.example` and forwards it in compose |
| `ANIME_INPLACE` | `1` | `1` downloads straight into `<LIBRARY_PATH>/<Series>/` and the import only records the file; `0` restores download-then-copy/hardlink from `DOWNLOADS_PATH`. Both deployments hand the api the **same expression** the downloader reads (sandbox `${ANIME_INPLACE:-1}` to the api and transmission, production `${ANIME_INPLACE:-0}` to `anime-tracker`, transmission and the hub executor), so the api's `dir` and the client's destination cannot disagree; the sandbox `.env.example` sets the knob and the production `setup.sh` writes it into the generated `.env` (`apps/api/test/config/deployment-env.spec.ts` compares the two sides) |
| `LIBRARY_SCAN_ON_BOOT` | `1` | `0` disables the boot scan (T91): without it the api adopts nothing from disk until someone calls `POST /api/v1/library/scan` — a stack pointed at a folder full of anime would show no episodes and no series. On by default because that is the state the operator expects after pointing a stack at a library; neither deployment sets the key, so both boot the same way |
| `MEDIA_LINKS_DIR` | *(empty = off)* | optional media view: after placing, each file is hardlinked (symlink across devices / `EPERM`, never overwritten) at `<MEDIA_LINKS_DIR>/<romaji>/<romaji> - S{ss}E{ee} - <title>.<ext>` so Plex/Jellyfin can parse an in-place library; the library file and the torrent are never renamed, copied or removed. The sandbox sets `/animes/media-links` inside the shared library volume (`scripts/sandbox-up.sh` creates it), so a Plex/Jellyfin library can be pointed at it; production ships the key **commented** in `docker-compose.anime.yml` because no media server there has a library at that path yet |
| `LOG_LEVEL` | `info` | pino-style level strings |
| `WATCHED_REMAINING_RATIO` | `0.15` | remaining fraction (`(1 - position/duration) <= ratio`) below which an episode counts as watched; read at call time in `db/config.ts`, so changing it re-judges the library without a backfill. An unparseable value or one outside `[0,1]` falls back to `0.15` instead of failing the boot; not set by either deployment |
| `TORRENT_WATCHDOG` | `1` | `0` disables the peer-health probe (and therefore every swap), and pauses the hub activity |
| `TORRENT_WATCHDOG_MIN_AGE_SECONDS` | `60` | a queue row younger than this is never judged |
| `TORRENT_WATCHDOG_STRIKES` | `2` | consecutive bad verdicts before a swap |
| `TORRENT_WATCHDOG_MAX_SWAPS` | `2` | swaps allowed per chain; past it the row fails |
| `TORRENT_WATCHDOG_PROBE_TIMEOUT_MS` | `20000` | budget of one synchronous `POST /run` |
| `TORRENT_WATCHDOG_STALL_SECONDS` | `60` | while healthy but under 90%, no progress for this long triggers the stall fallback (`0` disables) |
| `TORRENT_RECONCILE_MIN_AGE_SECONDS` | `60` | grace window of the orphan reconcile: a `queued`/`published` row whose torrent the client does not list fails with `torrent_missing` only after this long in its state. `0` is legal and fails a row the executor has not added yet; neither deployment sets it. A row whose durable `download.queued` outbox is still `pending` is never failed as an orphan (spec 59) |
| `OUTBOX_RETRY_BASE_MS` | `5000` | first backoff after a failed durable `download.queued` delivery (ms); each retry doubles up to `OUTBOX_RETRY_MAX_MS`; `next_attempt_at` is persisted so a restart keeps the delay. Positive integer; invalid fails the boot naming the variable (spec 59) |
| `OUTBOX_RETRY_MAX_MS` | `3600000` | cap of the persisted exponential outbox backoff (ms); positive integer; invalid fails the boot naming the variable (spec 59) |
| `OUTBOX_MAX_ATTEMPTS` | `20` | failed attempts before the outbox and queue row become `failed` (`last_error='hub_unavailable'`, visible to manual retry); positive integer; invalid fails the boot naming the variable (spec 59) |
| `PLAYER_ENABLED` | `0` | `1` answers the playback routes; `0` answers `503 player_disabled` on both. Both deployments set `1` for the api (the sandbox literally, production in `docker-compose.anime.yml`), because each declares a `player` service — a stack with a player and no flag answered 503 with a healthy player next to it |
| `PLAYER_URL` | *(empty)* | public player origin the web mounts (answered as `playerBaseUrl` — no token — and as `playerUrl`, which carries it); empty = the bundle carries it |
| `PLAYER_INTERNAL_URL` | `http://player:8080` | in-stack player address the api calls (never the ingress) |
| `PLAYER_TOKEN` | *(empty)* | sent as `X-Player-Token`; empty = the player runs without a token (standalone). Both deployments pass the api the **same** `.env` key the player container gets (`setup.sh` generates it with `PLAYER=1`), so enabling playback cannot turn the 503 into a 401 |
| `TRANSLATOR_URL` | `http://translator:8080` | translator executor address used by the translation control plane and the metadata refresh: `POST /jobs` (batch submit), `GET /health` (heartbeat probe) and `POST /cues` (live player proxy and synopsis translation, T41). The sandbox points directly at the translator service; production points at the hub ephemeral gate (`http://hub:8091`). When the explicit wake answers 404 (a hub without the ephemeral service, e.g. the old sandbox) the scheduler submits directly here |
| `TRANSLATION_JOB_TOKEN` | *(empty = every callback rejected)* | shared token of the translator executor callback (`X-Translation-Token`), compared timing-safe; never logged, exposed by `/config`, or placed in a URL. Empty makes `POST /api/v1/events/translation-job` answer 401 to every request |
| `TRANSLATION_LEASE_TTL_MS` | `300000` | DB-backed `translator` lease TTL (ms); heartbeat renews it while one batch job is running. Integer 1000..86400000; invalid fails the boot naming the variable |
| `TRANSLATION_HEARTBEAT_MS` | `60000` | interval of the chained heartbeat (lease renewal + `GET /health`) for a running batch job; integer 1000..86400000 |
| `TRANSLATION_EPHEMERAL_NAME` | `translator` | hub ephemeral service name used by `POST ${HUB_URL}/ephemeral/services/{name}/wake`; 404 falls back to submitting directly to `TRANSLATOR_URL` |
| `APP_VERSION` | *(unset → `apps/api/package.json`)* | release/build version baked into the image as a build arg (mirrored in the OCI `org.opencontainers.image.version` label). Accepts `X.Y.Z` or `vX.Y.Z` (normalized without the leading `v`); reported by `GET /health` and `GET /config`. Blank falls back to the package version; a non-semver value fails the boot naming `APP_VERSION` instead of silently reporting a stale version |

### API log forwarding (outbound)

The api's Nest logger keeps writing its normal stdout/stderr through `ConsoleLogger` and also
forwards application logs to the hub through `HubLogsLogger` + `HubLogEmitter` (spec 58):

- each forwarded record is `{ts, service:"anideck", module, level, message, attrs?}` where
  `level` is canonical `debug|info|warn|error` (`log`→`info`, `verbose`→`debug`, `fatal`→`error`)
  and `module` is derived purely from the Nest context (`GrabService`/`Queue*`/`Download*`/
  `Torrent*`→`downloader`; `Import*`/`Library*`→`importer`; `Release*`/`Airing*`/`Scoring*`/`Series*`→
  `tracker`; `Player*`/`Playback*`/`Subtitle*`/`Watch*`→`player`; `Hub*`→`hub`; `Bootstrap`/`Health*`/
  routes/unknown→`system`). Framework bootstrap mapping noise (`RoutesResolver`, `RouterExplorer`,
  `InstanceLoader`, …) is stdout-only and never forwarded.
- records are posted asynchronously in batches (`batchSize` 50) to `POST ${HUB_URL}/logs` with
  `content-type: application/json` and `x-log-token: HUB_LOGS_TOKEN`, short timeout (2 s). The
  in-memory queue is bounded at 500 records (oldest dropped, `droppedCount`), messages longer than
  16 KiB are truncated safely, and the configured token is scrubbed from message/attrs; it is never
  in the URL, body or emitted errors. Empty `HUB_LOGS_TOKEN` disables forwarding with no fetch.
- forwarding is best-effort: transport errors, non-2xx responses and timeouts are swallowed (no
  retries, no recursive log, no exception to callers); `flush()` drains pending records on demand
  and on shutdown. `main.ts` wires `bufferLogs: true` + `app.useLogger(new HubLogsLogger(emitter))` +
  `app.flushLogs()`, preserving Nest stdout and flushing the emitter on `beforeExit`. The hub stays
  the single source of truth; there is no local durable log buffer.

### Deployment aliases

Compose renames some of those knobs before the container sees them. The api still reads the left
column; the value is written by whoever sets the right column. **Setting the container key in a
deployment `.env` is inert** where compose interpolates the alias — a runbook that says
`LOG_LEVEL=x` on the sandbox changes nothing.

| Container key | Sandbox (`infra/sandbox/docker-compose.yml`) | Production (`media-stack/docker-compose.anime.yml`) |
|---|---|---|
| `LOG_LEVEL` | `API_LOG_LEVEL` | `ANIME_LOG_LEVEL` |
| `HUB_URL` | *(literal `http://hub:8095`)* | `ANIME_HUB_URL` |
| `IMPORT_MODE` | `IMPORT_MODE` (same name) | `ANIME_IMPORT_MODE` |
| `PLAYER_URL` | `PLAYER_PUBLIC_URL` | *(never set — empty means the bundle carries the origin)* |
| `TORRENT_WATCHDOG` | `TORRENT_WATCHDOG` (same name) | `ANIME_TORRENT_WATCHDOG` |
| `TORRENT_WATCHDOG_MIN_AGE_SECONDS` | same name | `ANIME_TORRENT_WATCHDOG_MIN_AGE_SECONDS` |
| `TORRENT_WATCHDOG_STRIKES` | same name | `ANIME_TORRENT_WATCHDOG_STRIKES` |
| `TORRENT_WATCHDOG_MAX_SWAPS` | same name | `ANIME_TORRENT_WATCHDOG_MAX_SWAPS` |
| `TORRENT_WATCHDOG_PROBE_TIMEOUT_MS` | same name | `ANIME_TORRENT_WATCHDOG_PROBE_TIMEOUT_MS` |

`KNOB=${KNOB:-default}` is a default, not an alias: `TORRENT_WATCHDOG` in the sandbox names itself,
and `ANIME_INPLACE` in the production base compose likewise. Of the seven production alias sources,
only `ANIME_IMPORT_MODE` is written into the generated `.env` by `setup.sh` — `ANIME_HUB_URL`,
`ANIME_LOG_LEVEL` and the five `ANIME_TORRENT_WATCHDOG*` names exist only inside the overlay, so a
deploy from `.env.example` cannot discover or change them and silently keeps the compose fallback
(equal to the code default today). Both facts are pinned as ratchet entries in
`apps/api/test/config/deployment-env.spec.ts` (`KNOWN_SPLITS`), which fails if a pin stops
reproducing as well as if an unpinned split appears.

## HTTP conventions

- Every route lives under `/api/v1`, except `/health`, `/config` and the TV diagnostic sink
  `/__tvdiag`.
- JSON in, JSON out, `camelCase` at the API boundary. `snake_case` is used **only** in hub event
  payloads and DB columns.
- Errors are JSON, but **not one shape** — see [Errors](#errors). Three families exist and a client
  must read all three: a token-only body, Nest's `{statusCode, error, message}` and a validation
  array.
- List endpoints return a plain JSON array plus `X-Total-Count`; `?limit` (default 50, max 200) and
  `?offset` (default 0) are accepted where it makes sense.
- Timestamps are ISO-8601 UTC with milliseconds (`2026-10-30T03:00:00.000Z`).

## Errors

Every failure is a JSON body, but there is **no single envelope**. `HttpException.createBody` returns
an object argument **verbatim** (only a string/array argument is wrapped), and the api uses both
styles, so a client sees three families:

| family | thrown as | body keys (exactly) | example |
|---|---|---|---|
| **token** | `new NotFoundException({ error: 'not_found' })` — the api's own refusals (~40 sites) | `error` | `{"error":"not_found"}` |
| **message** | `new BadRequestException('monitored must be true or false')`, `ParseIntPipe`, the subscriber guard | `statusCode`, `error`, `message` | `{"statusCode":400,"error":"Bad Request","message":"monitored must be true or false"}` |
| **array** | the global `ValidationPipe` (a `@Body()` DTO), and the scoring routes | pipe: `statusCode`, `error`, `message[]` · scoring: `error`, `message[]`, `errors[]` | `{"statusCode":400,"error":"Bad Request","message":["id must be an integer number"]}` · `{"error":"invalid_score_profile","message":["preferPtbr:expected_boolean"],"errors":["preferPtbr:expected_boolean"]}` |

- **token**: `error` is a stable snake_case token; there is **no `message` and no `statusCode`** — the
  status line carries the status. This is the family the api's services throw, and the one the route
  table below quotes as `{error:'…'}`.
- **message**: `error` is Nest's phrase for the status (in practice always `Bad Request`), so the
  reason lives **only** in `message` and there is no machine token on the wire.
- **array**: `message` is an array because validation reports every problem at once; the scoring
  routes answer their own variant, which repeats the array as `errors` and omits `statusCode`.

Some token bodies carry fields beside `error`: `indexers_unavailable` adds `indexers: string[]`,
`already_active` adds `downloadId`, `state`, `episode` **and** `message`, `release_blocked` adds
`message`, `invalid_score_profile`/`invalid_profile` add `message[]` and `errors[]`.

**How the web reads a failure** (`apps/web/src/api/client/core.ts`): the code is
`normalize(body.error ?? body.code, status)` — `error` snake_cased (`Not Found` → `not_found`,
`already_active` unchanged), else a per-status table (`404` → `not_found`, `409` → `conflict`, …). The
displayed text is `message` (an array is joined with `; `), else `error`, else
`Request failed with status N`. So a token body yields a code but prints the token, and a message
body prints the sentence but codes as the generic `bad_request`. `apps/web/src/api/series/notices.ts`
keys its per-reason sentences by that code.

**Known gap:** no message-family route exposes a machine token, so `GET /api/v1/series?monitored=yes`,
`GET /api/v1/series/:id` with a non-numeric id and `POST /api/v1/queue/:id/files` with an empty
`wanted` all reach the web as `bad_request` with an English sentence the notice table has no row for.
Pinned as today's behaviour in `apps/api/test/contract/error-envelope.spec.ts`; fixing it is a
route-by-route change, not a doc change.

## DTOs

```ts
interface SeriesDTO {
  id: number; anilistId: number; malId: number | null;
  titleRomaji: string; titleEnglish: string | null; titleNative: string | null;
  synonyms: string[]; format: string; year: number | null; episodesTotal: number | null;
  season: number;
  rootFolder: string; monitored: boolean; autoDownload: boolean;
  coverImage: string | null;
  bannerImage: string | null;        // AniList bannerImage (T37 F5): the TV page's wide artwork; null when AniList has none
  genres: string[];                  // AniList genres, AniList order; [] when the entry has none (never null)
  description: string | null;        // AniList description as plain text (tags stripped, capped at 2000 chars); null when none
  descriptionPt: string | null;      // the same synopsis in pt-BR (T41); null when not translated yet — clients fall back to description
  studios: string[];                 // studio names, MAIN studio first: studios[0] is the one the facts line names
  averageScore: number | null;       // AniList averageScore 0–100; null when unrated (no badge, never 0)
  airingStatus: string | null;       // AniList status verbatim: RELEASING | FINISHED | NOT_YET_RELEASED | CANCELLED | HIATUS
  nextEpisodeNumber: number | null;  // first episode AniList reports as not yet aired
  nextEpisodeAt: string | null;      // its ISO-8601 UTC airing time
  // T48 card: airingStatus drives the status tag (RELEASING → "Em exibição", FINISHED → "Finalizado",
  // NOT_YET_RELEASED → "Anunciado") and nextEpisodeNumber/At drive the short countdown ("E07 em 3d 4h",
  // "12min"). No new field: the card only formats what the row already carries.
  createdAt: string;
}

interface SeriesRelationDTO {
  relationType: string; anilistId: number;
  titleRomaji: string; titleEnglish: string | null;
  format: string | null; year: number | null;
  coverImage: string | null; trackedSeriesId: number | null;
}

interface EpisodeDTO {
  id: number | null; seriesId: number; season: number; number: number;
  title: string | null; airDate: string | null; monitored: boolean; hasFile: boolean;
  watched: boolean;             // user's marker OR the player's watched verdict (T45); independent of hasFile
  file?: EpisodeFileDTO | null;
  status: 'imported' | 'downloading' | 'failed' | 'ready' | 'upcoming' | 'untracked';
  aired: boolean;             // has the episode already aired (T26.1)
  download: {                 // the covering queue row; phase is T71's derived state
    queueItemId: string; state: QueueState; infoHash: string | null;
    phase: QueuePhase;        // queued | preparing | downloading | importing | imported | failed | cancelled | swapped
    prepareError: string | null;  // why the player's preparation failed (player_unavailable, magnet_unavailable)
    jumpedAt: string | null;  // ISO-8601 UTC when the user jumped this download to the front; null otherwise
  } | null;
  pack: { position: number; total: number } | null;
  synthetic: boolean;
  progress: { positionSeconds: number; durationSeconds: number; watched: boolean } | null;  // T37 F5
  thumbUrl: string | null;   // absolute player URL of one frame (T37 F5); null when nothing is playable
  playback: {                // T47 + spec 58: file × player — the two facts behind "pronto" (always served;
                             // optional in the type only so older fixtures stay valid)
    state: 'no_file' | 'unverified' | 'player_unavailable' | 'ready';
    reason: 'player_unreachable' | 'player_refused' | 'file_missing' | null;
  };
}

interface EpisodeFileDTO {
  id: number; episodeId: number; path: string; size: number;
  quality: string | null; releaseGroup: string | null; importedAt: string;
}

interface ReleaseDTO {
  id: number; seriesId: number; indexer: string; title: string; guid: string;
  infoHash: string | null; size: number; seeders: number; category: string | null;
  parsed: ParsedRelease; score: number;
  verdict: 'accepted' | 'rejected' | 'unsure';
  rejectedReason: string | null; reasons: string[];
  file: string | null;  // the episode file a multi-episode row would fetch; null when unnamed
  fileSize: number | null;  // bytes of `file` as the release page states it; null when unknown
  publishedAt: string | null; fetchedAt: string;
}

interface CoverageEpisodeDTO {
  episode: number; releaseCount: number; acceptedCount: number;
  bestScore: number | null; hasFile: boolean;
}

interface CoverageDTO {
  seriesId: number; season: number | null;
  episodes: CoverageEpisodeDTO[]; packs: number; unnumbered: number;
}

interface DownloadAllResultDTO {
  seriesId: number;
  queued: number;                       // episodes this call put in the queue
  skipped: number;                      // already had a file / already queued / not monitored
  episodes: number[];                   // episode numbers queued, ascending
  failed: { episode: number; reason: string }[];  // no_release | release_blocked | grab_failed
}

interface QueueSeriesDTO {
  id: number;
  title: string;              // series.title_romaji; the NOT NULL FK guarantees the series
}

interface QueueSourceDTO {
  indexer: string;            // 'nyaa' | 'tokyotosho' | …
  title: string;              // verbatim release title
  pageUrl: string | null;     // releases.guid when it is an absolute http(s) URL, else null
  infoHash: string | null;
  size: number;
  category: string | null;
}

interface QueueTimelineEntryDTO {
  state: 'queued' | 'published' | 'downloading' | 'importing' | 'imported' | 'failed' | 'cancelled' | 'swapped';
  at: string;                 // ISO-8601 UTC with milliseconds
}

interface QueueFileInfoDTO {
  episode: number;            // episode number inside the row's own season
  name: string;               // basename of the library path
  size: number;               // bytes of the library file, not of the torrent
  path: string;               // episode_files.path
}

interface QueueItemDTO {
  id: string;                 // uuid, doubles as download_id in events
  seriesId: number; releaseId: number | null;
  season: number; episodes: number[];
  state: 'queued' | 'published' | 'downloading' | 'importing' | 'imported' | 'failed' | 'cancelled' | 'swapped';
  phase: QueuePhase;          // T71: the state with the player's preparation leg folded in —
                              // queued → preparing → downloading → importing → imported, else failed/cancelled/swapped
  prepareError: string | null;  // why the preparation failed (player_unavailable, magnet_unavailable, player_disabled)
  attempts: number; lastError: string | null;
  removedEpisodes: number[];      // episodes whose library file was deleted after this row imported them (T25.1)
  downloadRemovedAt: string | null;  // set when the torrent payload was deleted from the queue (T25.1)
  pausedAt: string | null;    // set when the user paused the download (T43); the state does not change
  queuePriority: number;      // higher first in GET /queue; 0 = never jumped
  jumpedAt: string | null;    // ISO-8601 UTC of the last jump; null when the row was never jumped
  chainId: string;            // root download id of the watchdog chain; the row's own id when root (T28.3)
  swap: {                     // watchdog swaps at or after this row; null when none (T28.3)
    count: number;            // swaps whose dropped row is in the chain with swap_index >= this row's
    reason: string;           // no_peers | idle | missing | no_candidate (newest of them)
    at: string;               // ISO-8601 of the newest of them
  } | null;
  createdAt: string; updatedAt: string;
  series: QueueSeriesDTO;
  source: QueueSourceDTO | null;  // null only when release_id was nulled by ON DELETE SET NULL
  timeline: QueueTimelineEntryDTO[];  // first transition into each state, chronological
  files: QueueFileInfoDTO[];  // imported files of the row's episodes, ascending; [] while none (T26.1)
  translation: {              // the last recorded subtitle.status for the row's files; null until one arrives (T26.1)
    status: 'ok' | 'skipped' | 'failure' | 'deferred';
    at: string;               // when the status was recorded
    reason: string | null;    // the executor's message when it did not translate, was deferred or failed
  } | null;
  transitions?: { from: string | null; to: string; eventId: number | null; at: string }[];
}
```

`timeline` is derived from `queue_item_transitions` ordered by `id`: for each `to` state only the
**first** row is kept, so the `published → published` audit rows the grab writes with a hub event
id never shift the timestamp. An empty array is legal (a row whose transitions were pruned) and is
never `null`. `pageUrl` is validated, not trusted: a guid that is not an absolute `http://`/
`https://` URL (a relative path or `urn:btih:…`) answers `null` instead of a dead link. The
queue row's `magnet`, `torrent_url` and `info_hash` stay internal.

```ts
interface QueueHistoryDTO {
  chainId: string;              // root download id
  items: {
    id: string; state: string; infoHash: string | null;
    title: string; indexer: string | null;   // release provenance, else the series title and null
    season: number; episodes: number[];
    swapIndex: number; swapReason: string | null;
    createdAt: string; updatedAt: string;
    health: { verdict: string; checkedAt: string; peersConnected: number; reason: string } | null;
  }[];
  swaps: {
    id: string; at: string; reason: string;
    from: { downloadId: string; infoHash: string | null; title: string; indexer: string | null };
    to: { downloadId: string | null; infoHash: string | null; title: string; indexer: string | null } | null;
    details: { verdict: string; peersConnected: number; ageSeconds: number } | null;
  }[];
}

interface QueueSwapFeedDTO {
  sinceHours: number; count: number;
  swaps: {
    id: string; at: string; reason: string;
    seriesId: number; seriesTitle: string; season: number; episodes: number[];
    chainId: string; downloadId: string;
    from: { infoHash: string | null; title: string; indexer: string | null };
    to: { infoHash: string | null; title: string; indexer: string | null } | null;
  }[];
}
```

```ts
interface EpisodeDownloadDTO {
  queueItemId: string;
  state: 'queued' | 'published' | 'downloading' | 'importing' | 'imported' | 'failed' | 'cancelled' | 'swapped';
  jumpedAt: string | null;              // ISO-8601 UTC when the user jumped this download to the front; null otherwise
  createdAt: string; updatedAt: string;
  pack: boolean;                        // episodes.length > 1
  season: number; episodes: number[];
  torrent: {
    indexer: string; title: string; guid: string; infoHash: string | null;
    size: number; seeders: number; category: string | null;
    publishedAt: string | null; score: number;
    verdict: 'accepted' | 'rejected' | 'unsure';
  } | null;
  transitions: { from: string | null; to: string; at: string }[];
  file: EpisodeFileDTO | null;
}
```

```ts
interface TorrentFileDTO {
  index: number;              // 0-based file index inside the torrent
  name: string;               // path as Transmission reports it ("Folder/file.mkv")
  size: number;               // bytes
  bytesCompleted: number;
  wanted: boolean;            // Transmission fileStats[i].wanted
}

interface AiringScanResultDTO {
  scanned: number;            // candidates attempted, never more than MAX_SCAN (25)
  changed: number;            // series whose three airing columns were rewritten
  unchanged: number;          // series AniList answered exactly what the columns already said
  skipped: number;            // series left out by the selection rule
  due: { seriesId: number; episode: number }[];      // aired, monitored, no file — reported and, with auto_download on, queued in the same run
  failed: { seriesId: number; reason: string }[];    // metadata_missing | metadata_unavailable
  grabbed: { seriesId: number; episode: number; releaseId: number; queueId: string }[];
  grabFailed: { seriesId: number; episode: number; reason: string }[];
                              // no_release | release_blocked | grab_failed | indexers_unavailable
  skippedAuto: { autoDownloadOff: number; inFlight: number; retry: number; capped: number };
}
```

## Endpoints

`SeriesDTO.synonyms` is the display/scoring alias subset of AniList's list — romaji/english are
separate fields, and translations/non-Latin titles are omitted; the database keeps the raw list.

`SeriesDTO.airingStatus` (T10.1) is AniList's `status` verbatim, and `nextEpisode*` is the first
episode AniList reports as not yet aired; all three are `null` until the series is added after T10.1
and refreshed by the scan. They are derived facts: no request body accepts them and `PATCH` cannot
change them.

`POST /api/v1/airing/scan` (T10.2) is the only writer of those three columns after the add (the
metadata refresh below writes appearance facts, never the airing state). It reads
`list()` once and keeps a series as a **candidate** only while `airingStatus === 'RELEASING'` **and**
(`nextEpisodeAt` is `null` or already in the past) — an unknown state is worth one question, a
finished show is never asked again. Candidates are ordered by `nextEpisodeAt` ascending with `null`
first, then by `id`, and capped at 25 (`MAX_SCAN`); everything else is counted in `skipped` and costs
no AniList request. The refresh is sequential (one pacer, one SQLite file): `getById` → `deriveAiring`
→ write only when one of the three columns differs, so a second run inside AniList's 30 min cache
answers `changed: 0`. One unreachable entry lands in `failed` (`metadata_missing` for a `null` answer,
`metadata_unavailable` for a throw) and never aborts the sweep or the HTTP status: the answer is 200
even when every candidate failed. `due` is the report the run exists for — monitored series, episode
without a file, already aired — and the same run acts on it (T10.5): a monitored series with
`auto_download` on queues its due episodes through `GrabService`, the single writer of a queue row and
of `download.queued`, exactly like the button. A season whose count AniList does not know has no
persisted row at all, so `due` is read from the same complete episode list the detail screen shows
(T9.10) for those series and from the persisted rows for a season with a usable count; either way an
episode is only due once `isAired` says its air date is at or before `now`, so a future episode is
never queued. The policy is `AiringGrabService`: at most 5 episodes
per run across all series, ordered `seriesId` then `episode` ascending; `queued|published|downloading`
episodes cost nothing; one stored release read per series plus one refresh only when a target episode
has no accepted stored release covering it; a series that queued nothing rests 6 h (`AUTO_RETRY_MS`,
in memory). `grabbed` names the queue row created for each episode, `grabFailed` the episodes the
run could not queue, and `skippedAuto` counts the due episodes left alone by each policy rule. An
`auto_download`-off series is reported in `due` and counted in `skippedAuto.autoDownloadOff`, and the
sweep still never publishes a `media.*` event of its own.

`EpisodeDTO` lists are complete by construction (T9.10) and cover exactly one season (T9.15):
`GET /api/v1/series/:id` and `GET /api/v1/series/:id/episodes` return the union of the persisted
`episodes` rows of `SeriesDTO.season` and the episode numbers the persisted releases of that season
name, expecting `1..N` with `N` the max of `episodesTotal`, the highest persisted number and the
highest number a same-season release names. That horizon grows while the series still airs: when
`episodesTotal` is unknown (`null` or zero) and `airingStatus` is `RELEASING`, the list is extended to
the last episode the AniList airing schedule names and to the series' `nextEpisodeNumber`, so a weekly
show carries the episode it is about to have as a row before it airs — with its `airDate`, and only
grabbable once that date has passed. A usable `episodesTotal` stays authoritative and a series that
stopped releasing gets no such row. Rows and releases of another `parsed.season` are
ignored; a release with no usable season belongs to the series' season. A number with no row is a
**synthetic** row: `id: null`,
`synthetic: true`, `title`/`file` null, `hasFile: false`, `monitored` copied from the
series. A synthetic row is read-only — there is no id to `PATCH`, no file to import and the api
never persists it; it exists so an episode the database already has releases for is selectable.
Persisted rows always carry `synthetic: false`, so the client never has to infer the row kind.

`EpisodeDTO.airDate` (T9.17) is the persisted `episodes.air_date`, else the AniList airing schedule
for that episode, else the `publishedAt` of the release behind the episode's covering download, else
`null`; the table formats it as `dd/MM/yyyy`. `aired` (T26.1) answers the question `status` cannot,
because it mixes files and downloads: whether the episode has already gone out. It is the `isAired`
rule read against the same clock — a known `airDate` at or before now is aired, an episode before the
series' `nextEpisodeNumber` is aired, and an episode with neither a date nor an anchor is **not**
aired: an unknown date is never a claim that the episode aired. `status` is derived in this order
(T20.1, T47, spec 58):
`hasFile` → `imported` **only** when the persisted playback state is `ready`; a file that is
`unverified` or `player_unavailable` (or a recorded file gone from disk → `no_file`) answers
`failed` (the disk truth stays visible on `hasFile`/`file`; `playback.state` is the readiness truth);
an active queue item (`published|downloading|importing`) whose
`season` matches and whose `episodes` contains the number → `downloading`; a covering queue item in
`failed` → `failed`; `monitored === false` → `untracked`; an `airDate` later than the read clock →
`upcoming`; else `ready`. On a fileless episode `status:'ready'` means only "aired and grabbable";
it is never playback readiness (`playback.state` is `no_file`). `upcoming` therefore needs a future
`airDate`: a missing, empty or unparseable date is `ready`, because the tracker can grab it and the
airing scan knows better.
`queued`, `cancelled` and `imported` queue rows never mean `failed`. `download` is the covering
queue row — the newest active one, else the newest in any state (`null` when none) — and is what the
row's cancel/retry action acts on. `pack` is non-null only when that covering download names more
than one episode, and carries the 1-based position of this episode inside the sorted `episodes`
array.

The releases search (T17.1) asks every alias of the series, in order — romaji, english, then the
synonyms, blanks trimmed and the list capped at three (`MAX_ALIAS_QUERIES`) — and merges one
indexer's answers into a single list that keeps that alias order, so a release naming only the
english title is not hidden by a romaji feed that already answered. A release seen twice is kept
once: two items are the same release when they share an infoHash (compared case-insensitively) or a
guid, and the first occurrence keeps its place. A TokyoTosho item carries the decoded `btih` of its
magnet, so the same torrent arriving from both indexers collapses onto the first occurrence — the
Nyaa row, because Nyaa is first in the configured order. One alias failing is not an indexer
failing — the remaining aliases are still asked, the outcome carries the first error only when
nothing at all was found, and an all-empty answer stays `error: null`, so the 502 rule is unchanged.
The cost is up to three requests per enabled indexer instead of one; the single-flight map keyed by
aliases, categories, season and episode remains the only coalescing, and no extra cache is layered
on top.

The search is **read-only** (T42): neither `/metadata/search` nor `/metadata/season` creates a
series or a queue row, and the web client's result cards only navigate. The verb "add" exists in
one place — the anime preview, `/anilist/:id` — and it always posts `{anilistId, mode}` with the
mode the user picked. The preview offers two choices: «Baixar e acompanhar» (`future`, follows the
airing scan) and «Adicionar» (`none`, only bookmarks) — it no longer offers the backlog sweep
(`all`), while `POST /api/v1/series` keeps accepting all three values. A click on "Adicionar à
biblioteca" opens those choices instead of adding with the api's `monitored`/`autoDownload`
defaults. The TV shelf obeys the same rule: OK on a search result opens the preview
(`/anilist/:id`) instead of minting a local id with `POST /series`.

**The TV series screen.** `/series/:id` offers exactly one monitoring toggle and «Remover da
biblioteca». The legacy `/tv/series/:id` redirect is broken and is not the route. The toggle reads
«Monitorando» when `monitored` is true and «Monitorar» when it is false; pressing it writes
`PATCH /api/v1/series/:id` with the canonical pairs `{monitored:true,autoDownload:true}` (on) and
`{monitored:false,autoDownload:false}` (off). The old «Automático» and «Pausada» options no longer
exist in the UI.

**The TV season screen (T63).** `/tv/season` («Lançamentos») is the same discovery route, walked page
by page instead of paged on screen: it asks for 50 entries at a time and loads the next page when the
wall reaches its end (a sentinel leaf plus the focus ring landing on the last tile), so there is no
pager and no cut — measured on FALL 2026, the cour is 117 entries and the screen paints all 117. It
offers three windows (current / next / the four most recent past cours) and keeps each window's pages
and scroll position while the viewer moves between them, which is why the cache above is per window
rather than a single 6-hour page.

The **Temporada tab** (T48, `/season`) reads this same discovery route twice: the current calendar
cour filtered to the entries whose `airDates` name today (an entry marked `RELEASING` without a
schedule is admitted — the page cannot know its weekday and hiding it would be a worse lie), and the
next cour (`FALL` wraps into `WINTER` of the following year). Its add button is the season screen's
own explicit call: `POST /api/v1/series` with `{anilistId, mode:'future'}`, so a discovery never
sweeps a backlog. The tab reads `GET /api/v1/series` to join by `anilistId`; a tracked entry gets a
distinct surface and loses the add button. Every card still opens `/anilist/:id` and creates nothing
by itself.

`AnimeMetadata` answers `airDates` (T48): the AniList airing schedule as `episode → ISO-8601 UTC`,
already derived by the metadata mapper and present on the three metadata routes. The web mirror
declares it optional (`AnimeMetadataDTO.airDates?`) so an api deployed before the field keeps
working; the search and the season tab only read it.

**The shell (T48).** The desktop chrome is a collapsible sidebar (`AppSidebar`), collapsed to a
64px icon rail by default and opened by pointer, keyboard focus or its toggle. Its items are
Biblioteca (`/`, the home screen), Temporada (`/season`), Fila (`/queue`) and Regras (`/scoring`) —
the old routes, unchanged — and exactly one item carries `aria-current="page"` (a series detail
belongs to Biblioteca). The anime search lives in the rail and writes its term to `?q=` on `/`; an
empty query is the unfiltered library, which is what the × button and Escape do. Only the rail is
`position: sticky`; the content column is ordinary flow, so a series page scrolls to the end with no
search bar pinned over it. TV mode renders no sidebar (the 10-foot screens own their chrome).

| Method | Path | Body / query | Success | Notes |
|---|---|---|---|---|
| GET | `/health` | – | 200 `{status:'ok',db:'ok',hub:'ok',version}` / 503 `{status:'unhealthy',db:'ok'\|'down',hub:'ok'\|'down',version}` | never throws; any `db`/`hub` `down` answers HTTP 503 with `status:'unhealthy'` (never 200 with a broken dependency); `version` is the canonical semver exposed by `/config` |
| GET | `/config` | – | 200 `{libraryPath,downloadsPath,hubUrl,importMode,version,indexers}` | no secrets |
| GET | `/api/v1/logs` | `?level=&module=&q=&limit=&cursor=&order=&since=&until=&trace_id=&container=` | 200 `{logs:[{id,ts,received_at,service,module,level,message,trace_id,container,attrs}],next_cursor,total,order,modules}` | read-only proxy of the hub `GET /logs`; browser-supplied `service` is ignored and `service=anideck` is always forced; only the listed filters are forwarded; `x-log-token` comes from `HUB_LOGS_TOKEN`; absent token/transport failure → 503 `{error:'logs_unavailable'}`, hub 401/403 → 502 `{error:'logs_upstream_auth'}`, hub 400 → 400 with sanitized `error`, other non-2xx → 502 `{error:'logs_upstream_error'}`; token/URL/raw body never echoed |
| GET | `/api/v1/logs/export` | same filters | 200 `text/plain; charset=utf-8` | same scoped `GET /logs/export` proxy; answers `Content-Disposition: attachment; filename="anideck-logs.log"` and `Cache-Control: no-store`; source of the TV “Copiar Logs” and “Exportar arquivo .log” actions (never DOM scraping, no mutation) |
| GET | `/api/v1/logs/stream` | same filters + `after` / `Last-Event-ID` | 200 `text/event-stream` | proxy of the hub SSE tail (`ready`, `log`, heartbeat); `Cache-Control: no-cache`, `X-Accel-Buffering: no`; chunks pass through; closing the client aborts the upstream and ends the response; errors before headers answer the documented JSON errors (503/502/400) |
| GET | `/api/v1/logs/status` | – | 200 `{live:boolean,uptime_s:number\|null,version:string\|null,checked_at:ISO}` | short probe (`GET ${HUB_URL}/health`, ~1500 ms budget) fed by `HUB_LOGS_TOKEN`; a down/hung hub answers 200 with `live:false` (never 5xx); absent token still answers 503 `logs_unavailable` |
| GET | `/__tvdiag?<fields>` | query | 204, empty body | TV-only diagnostic sink: logs one `[tvdiag] key=value&…` stdout line per beacon (webOS lifecycle + shell staging), values flattened/stripped of newlines; never returns HTML |
| GET | `/api/v1/metadata/search?q=&limit=` | – | 200 `AnimeMetadata[]` **plus `matchScore`** | T42: `q` is tokenised, the phrase AniList's `search:` can answer is the first three tokens (`yagate kimi ni naru bloom into you` → `yagate kimi ni`), and the answer is merged with a local fallback (every token across `title_romaji`/`title_english`/`title_native`/`synonyms` of the tracked rows) and ranked: exact title > prefix (in either direction) > every token > some tokens. `matchScore` is `tier + titleScore` (3.x/2.x/1.x/0.x) and is only present on this route. `limit` defaults to 10 and is clamped to 1..20; a non-numeric value falls back to 10. The client caches per derived prefix (30 min), so a longer query that starts with an already-answered one costs no AniList call. `400` is never raised for `q`; a blank query answers `[]` without calling AniList |
| GET | `/api/v1/metadata/season?season=&year=&limit=&page=&refresh=` | – | 200 `AnimeMetadata[]` + cache/page headers | T42/T63 discovery (never a refresh, never a write, never a cut): `Page(page:, season:, seasonYear:, sort: POPULARITY_DESC)` of that cour — ordering by popularity, **no** filter by popularity or status, so every entry of the cour is reachable by walking `page` 1..n. `season` is `WINTER\|SPRING\|SUMMER\|FALL` (case-insensitive) and `year` a four-digit year; both default to the current calendar cour. `limit` defaults to 20 and is clamped to 1..50 (AniList's own `perPage`); `page` defaults to 1 and is clamped to 1..500. Server-side cache **per window**, keyed by `season:year:page:perPage`, persisted on disk beside `DB_PATH` (`SEASON_CACHE_PATH`, default `season-cache.json`): **current 1 day, future 15 minutes, past 3 days**. Answers `x-season-window` (`current\|future\|past`), `x-season-cache` (`hit\|miss`), `x-season-cache-age-ms`, `x-season-cache-ttl-ms`, `x-season-page`, `x-season-per-page`, `x-season-has-next` (`true\|false`) and `x-season-total` (only when the source reported it; AniList's own `total`/`lastPage` are unreliable before the last page, so `x-season-has-next` is what a client must trust). `refresh=1` reads past the cache and replaces the stored page. 400 `{error:'invalid_season'}` / `{error:'invalid_year'}` |
| GET | `/api/v1/metadata/anilist/:id` | – | 200 `AnimeMetadata & {trackedSeriesId:number\|null}` | one AniList entry plus the local series id when tracked; 400 `{error:'invalid_id'}` for anything but a positive integer, 404 `{error:'anilist_not_found'}` when AniList has no such entry, 502 `{error:'anilist_unavailable'}` on an AniList failure |
| GET | `/api/v1/series` | `?monitored=` | 200 `SeriesDTO[]` | |
| POST | `/api/v1/series` | `{anilistId:number, monitored?:boolean, autoDownload?:boolean, rootFolder?:string, mode?:'all'\|'future'\|'none'}` | 201 `SeriesDTO` | fetches AniList, resolves `season` from its `PREQUEL` chain, materialises that season's `episodes`, publishes `media.added`; `autoDownload` defaults to `true` and, when on, launches the bulk download in the background (`201` never waits for the indexers; a failure is logged, never a failed add); `mode` wins over `monitored`/`autoDownload` — `all` monitors, enables `autoDownload` and sweeps the missing backlog now, `future` monitors and follows the airing scan without sweeping the backlog, `none` leaves it unmonitored and never sweeps (an unknown value is a 400 from the DTO); 409 `{error:'already_tracked'}` when `anilist_id` exists |
| POST | `/api/v1/series/refresh-metadata` | `?limit=` | 200 `MetadataBackfillDTO` | the status-agnostic metadata backfill: candidates are the series with `banner_image IS NULL`, empty `genres`, **or** a present `description` with no `description_pt` (T41), in **any** `airingStatus` (a `FINISHED` show is never visited by the airing scan, which is why it kept a `null` banner), ordered by `id` and capped by `limit` (default 10, max 50; anything else is a 400); each candidate is one paced AniList read and two additive writes (banner only when AniList answered one; `genres`/`studios`/`averageScore`/`description` only when the answer is non-empty), followed by the synopsis translation when the original changed or has no pt-BR yet, failures land in `failed` (`metadata_unavailable`\|`metadata_missing`\|`write_failed`) and never abort the run; `remaining` re-counts the predicate after the writes, so `updated:0, remaining:0` proves the library is complete and a second call is a no-op |
| POST | `/api/v1/series/:id/refresh` | – | 200 `SeriesRefreshDTO` | re-reads that series from AniList by `anilist_id` and applies the same two additive writes, answering `{series, changed, unchanged}` with the re-read row (`changed` names the fields this run actually moved, empty when the row was already complete); 404 `{error:'not_found'}` for an unknown series, 404 `{error:'anilist_not_found'}` when AniList no longer answers that entry, 409 `{error:'metadata_pending'}` for a series the library scan adopted while AniList was unreachable (`anilistId < 0`, so there is no entry to re-read yet), 503 `{error:'anilist_unavailable'}` when the AniList call fails (down, rate-limited, malformed); never deletes and never asks for a body |
| GET | `/api/v1/series/:id` | – | 200 `SeriesDTO & {episodes: EpisodeDTO[], relations: SeriesRelationDTO[]}` | 404 `{error:'not_found'}`; `relations` is `[]` when AniList is unavailable; `episodes` is the complete list of the series' one season, synthetic rows included (same list as `/episodes`) |
| PATCH | `/api/v1/series/:id` | `{monitored?:boolean, autoDownload?:boolean, titleRomaji?:string}` | 200 `SeriesDTO` | |
| POST | `/api/v1/series/:id/download-all` | – | 200 `DownloadAllResultDTO` | one release refresh for the whole series, then the best accepted release of every episode without a file is queued sequentially; episodes already `queued\|published\|downloading` count as skipped, so a second call is idempotent; 404 `{error:'not_found'}`; 502 `{error:'indexers_unavailable',indexers}` propagates from the refresh |
| DELETE | `/api/v1/series/:id` | `?deleteFiles=false` | 200 `{deletedFiles, deletedPayloads, torrentsRemoved, torrentsFailed:[{infoHash,error}]}` | removes the row and its bookkeeping; `deleteFiles=false` (the default) leaves every file on disk and answers `{deletedFiles:0, deletedPayloads:0, torrentsRemoved:[], torrentsFailed:[]}`, while `true` unlinks, for **both** file origins (T96), the library copy inside `LIBRARY_PATH` **and** the torrent payload named by `episode_files.source_path` inside `DOWNLOADS_PATH` (the same path for an in-place import and for a scanned row, so nothing is unlinked twice), answers how many of each it deleted, drops every torrent behind those files from the client once per `info_hash` (`torrent-remove` **without** `delete-local-data` — the two paths above already name every file the delete owns), and removes the directories the unlink emptied with `rmdir` only (a sibling file, or the shared `downloads/anime`, keeps the walk from going further). A file already gone (ENOENT) still counts as removed; a client that cannot answer or has no configured URL answers 200 with that hash in `torrentsFailed[].error` (`transmission_unavailable`, `transmission_not_configured`, …) and the row still goes — the inconsistency left behind is the client seeding files that no longer exist, which the still-published `file.removed` retries. Publishes `series.removed` (+ `file.removed` per deleted file); when several files of the same `info_hash` go, every one of their events is `torrent_action:'keep'` except the last, which is `'remove'`, so the client drops a shared torrent once (T25.3); a second call answers 404 `{error:'not_found'}` |
| GET | `/api/v1/series/:id/episodes` | `?season=` | 200 `EpisodeDTO[]` | complete list of the series' season (persisted rows plus synthetic rows for episodes only releases name); `season` absent means that season, an explicit other season answers `[]`; `airDate`, `status`, `download`, `pack`, `progress` and `thumbUrl` are derived as described above |
| POST | `/api/v1/series/:id/episodes/:season/:number/watch` | – | 202 `{queueItemId, state:'preparing', playback:null}` / 200 `{queueItemId, state, playback}` | "assistir enquanto baixa" (T37 F5, reworked by T71): guarantees a queue item for the episode through the same selection rule and grab path the bulk download uses, narrowed to that episode, and **never waits for the player** — the 202 answers as soon as the row exists, `playback` is `null` while `state` is `preparing`, and the add + playback resolution run in the background writing the row's phase (`preparing` → `ready`, read as `downloading`, or `failed` + `prepareError`); the stored release rows are read first, and only a series whose stored rows cover nothing pays one indexer refresh; an episode that already plays (library file) or already has a **download in flight** (`queued\|published\|downloading`, paused or not) answers 200 and **queues nothing**; a **settled** row (`imported\|importing\|failed\|cancelled\|swapped`) is not a download any more, so an episode with no file is grabbed again (T53 — this is what makes "baixar de novo" work after the file was deleted); 404 `{error:'not_found'}` for a number/season the series does not have, 404 `{error:'no_release'}` when no accepted release covers it, 409 `{error:'release_blocked'}` from the grab, 409 `{error:'already_active', downloadId, state, episode, message}` when another row is genuinely downloading the same episode; an episode the user unmonitored is **not** refused — it is monitored again and grabbed (T53), so `Baixar` and `Baixar e assistir` answer the same way; `playback` is the `GET …/playback` body, or `null` while the row is `preparing`; `reason` carries `prepareError` when the preparation already failed |
| PATCH | `/api/v1/series/:id/episodes/:season/:number` | `{monitored?:boolean, watched?:boolean}` | 200 `EpisodeDto` | writes the episode's flags and answers the re-read row; `watched` is the user's own "assistido" marker (T45), available for an episode with no file and independent of `monitored`; unmarking it also drops the stored playback progress, so the derived verdict cannot re-assert it; 400 when neither flag is present or a value is not a boolean (`monitored must be a boolean`, `watched must be a boolean`), 404 `{error:'not_found'}` for an unknown series or a number outside the series' season, 409 `{error:'synthetic'}` when the row has no persisted id (the api never invents one) |
| DELETE | `/api/v1/series/:id/episodes/:season/:number/file` | – | 204 | unlinks the file only when it is inside `LIBRARY_PATH` (a missing file still counts as removed; the resolved path and the `unlink` outcome are logged at info level — T47), deletes the `episode_files` row, drops the episode's `episode_progress` row **and** writes `episodes.has_file=0` + `episodes.watched=0` in one transaction (T47/T52, lane api-episode-lifecycle: "all data of the EP", so no resume timing and no ✓ may survive the file), drops the player verdict and the cached probe of the removed paths (T47), tells the player to stop its own session and drop the cached HLS of that file (T52 — `DELETE /api/local/session`; a player that is down leaves the stop pending, retried on the next cycle, and never fails the delete), publishes `file.removed` with the series delete's payload and key — including the `info_hash` and `download_id` of the torrent that produced the file, its `torrent_path` (the client's own name for it, read from `episode_files.source_path`), and the pack-aware `torrent_action` (T25.3): `'keep'` while another episode the producing queue row names still has a file, `'remove'` when this was the last one or no queue row covers the episode — then purges the queue-side data of the episode: the settled (`imported\|failed\|cancelled\|swapped`) row that imported it is deleted with its transition history (a multi-episode pack row is trimmed to its remaining episodes instead), the `removedEpisodes` stamps of the episode are cleared, and the blocklist refusals of that torrent's `info_hash` plus the series' `target_exists` rows are dropped, so the next grab is not refused `409` (lane api-episode-lifecycle); a live row (`queued\|published\|downloading\|importing`) is left alone — it is a running download, not stale history; the episode row itself stays (`has_file=0`) for the scan/redownload; 404 `{error:'not_found'}` when the episode has no file, 409 `{error:'outside_library'}` when the path is outside the library and nothing is deleted |
| GET | `/api/v1/series/:id/episodes/:season/:number/download` | – | 200 `EpisodeDownloadDTO` (`phase`, `prepareError` — T71) | the TV watch screen's **initial** read before the queue stream's first frame, and its **fallback** read while that stream is not live (`WATCH_FALLBACK_POLL_MS`) — the wait itself is fed by `event: queue` on `GET /api/v1/queue/stream`; answers the newest active (`published\|downloading\|importing`) queue row covering `(season, number)`, else the newest in any state so an imported episode still shows its torrent; `pack` is `episodes.length > 1`; `torrent` joins `release_id` and is `null` when that FK was nulled; `transitions` has `{from,to,at}`; `file` is the episode's `EpisodeFileDTO`; 404 `{error:'no_download'}` when no queue row covers it, 404 `{error:'not_found'}` for an unknown series |
| GET | `/api/v1/series/:id/releases` | `?season=1&episode=3&refresh=true` | 200 `ReleaseDTO[]` | `season` defaults to the series' `season`; a release naming a positive integer season strictly less than that whose title matches a series alias is rescued as the series' own earlier numbering (`seasonMatch` +3, reason `season:own`, not rejected — spec 63); a release naming another season that proves continuity by an absolute episode run inside `episodesTotal` keeps the `−10` and reason `season:absolute` (T18.3); every other release naming a positive season other than that is persisted `rejected` with `rejectedReason:'season_mismatch'`; searches all enabled indexers with the effective profile's `categories` and parses/scores with its `values`, persists `releases`, sorts accepted→unsure, then score desc, then seeders desc (the subtitle class is a price, not a key: T34.1); with `episode` in the query `file` names the episode file a season pack or multi-episode row would fetch (read from the release page through the description cache, at most five uncached pages per request, `null` when the page was not read or names no single file); without `episode` every `file` is `null`; `refresh=false` answers from the database only; 502 `{error:'indexers_unavailable',indexers}` when every enabled indexer failed (an empty 200 means the feeds answered and had nothing); the Nyaa search also reads its browse page in seeder order (up to two pages per category, primary title only), so packs outside the newest-75 RSS window are candidates, and the extra cost is at most four requests per search |
| GET | `/api/v1/series/:id/releases/coverage` | `?season=1` | 200 `CoverageDTO` | database only: never searches, never writes, `fetched_at` unchanged; prices the stored rows with the running rule and the series-level context (T18.7, cache-only page read, no network) so a profile change reaches the counts without a feed read; `season` defaults to the series' season and another season answers an empty episode list; `episodes` lists that season's complete episode list (synthetic rows included; a still-releasing season whose count AniList does not know may list fewer rows here than the detail screen, because this endpoint never asks AniList for the airing schedule) ascending, with `releaseCount`/`acceptedCount`/`bestScore`/`hasFile` (zero-release episodes included; a synthetic episode shows the releases that put it on the list); packs/batches and unnumbered releases are never attributed and are counted in `packs`/`unnumbered`; 400 on a non-positive/non-numeric `season`; 404 `{error:'not_found'}` for an unknown series |
| GET | `/api/v1/series/:id/scoring` | – | 200 `ScoringDTO` | database only; `profile` is the stored series patch over the one global profile over the app defaults (`source` names the last layer that contributed) and `weights` is always complete; `attributes` counts the stored releases over the effective value sets, one group per scorer signal; `stored:false` means the column is `NULL`; 404 `{error:'not_found'}` |
| PATCH | `/api/v1/series/:id/scoring` | `Partial<SeriesScoreProfile>` (`weights`/`values` may be partial) | 200 `ScoringDTO` | validated with `validateScoreProfile`; 400 `{error:'invalid_score_profile',message:[...],errors:[...]}` and nothing stored; **persists only the keys the body names**, merged over what the series already had, so every other key keeps inheriting the global profile; a patch that changes nothing over the global layer stores `NULL` (`stored:false`) |
| DELETE | `/api/v1/series/:id/scoring` | – | 204 | clears `series.score_profile` so the series follows the global profile again; 404 `{error:'not_found'}` |
| POST | `/api/v1/series/:id/scoring/preview` | `Partial<SeriesScoreProfile>`; `?season=&episode=` | 200 `ScoringPreviewDTO` | re-parses and re-scores the stored releases with the candidate and persists nothing; `rows` is the release ranking automatic download would try for `?episode=` (default: the next episode without a file), approved rows only, at most 20, so `rows[0]` is the release the grab takes; `episode` is `null` for a format with no episodes |
| GET | `/api/v1/scoring` | – | 200 `ScoringDTO` | the one global profile: `seriesId:null`, every attribute count `0`, `source` is `global` when the `settings` row exists and `defaults` otherwise; `stored` says whether that row exists |
| PATCH | `/api/v1/scoring` | `Partial<SeriesScoreProfile>` (`weights`/`values` may be partial) | 200 `ScoringDTO` | validated, merged over the stored global profile and written complete; 400 `{error:'invalid_profile',message:[...],errors:[...]}` and nothing stored |
| DELETE | `/api/v1/scoring` | – | 204 | removes the `scoring.profile` row; every series without an override falls back to `DEFAULT_SCORE_PROFILE` |
| POST | `/api/v1/scoring/preview` | `{seriesId:number, profile?:Partial<SeriesScoreProfile>, episode?:number}` | 200 `ScoringPreviewDTO` | re-parses and re-scores that series' stored releases with the candidate merged over its effective profile; persists nothing; `rows` is the ranking automatic download would try for `episode` (default: the next episode without a file), approved rows only, at most 20, so `rows[0]` is the release the grab takes; `episode` is `null` for a format with no episodes; 400 `{error:'invalid_series_id'}` without a valid series id, 400 `{error:'invalid_episode'}` for an episode that is not a positive integer, 404 `{error:'not_found'}` for an unknown series |
| POST | `/api/v1/queue` | `{releaseId:number, season?:number, episodes?:number[]}` | 202 `QueueItemDTO` | `episodes` is the caller's intent, never a re-read of the title: **omitted** is a season/pack grab (the row keeps what the parser read and the whole torrent downloads), **present** records exactly those numbers and the executor narrows the torrent to their files (the payload's narrowing flag). A second POST for an active (`queued\|published\|downloading`) release **unions** the requested episodes onto the row and publishes `download.files-selected` with only the episodes that were new (200); a request that names nothing new writes and publishes nothing. A **settled** row (`imported\|importing\|failed\|cancelled\|swapped`) never blocks a grab: it is history, and the new download gets its own row and download id (T53) — that is what lets an episode whose file was deleted be downloaded again. 409 `{error:'already_active', downloadId, state, episode, message}` only when an explicit `episodes` list names one a row is **genuinely** downloading (`queued\|published\|downloading`, a paused row included) from any release of the series, and nothing is written; a season grab is never refused that way (the bulk path has its own per-episode skip rule). Fresh grabs publish `download.queued` then `episode.grabbed`; `{event_id}` captured per transition |
| GET | `/api/v1/queue` | `?state=` | 200 `QueueItemDTO[]` | order is `queue_priority DESC, created_at DESC, id DESC`: a never-jumped queue keeps today's newest-first order and a jumped row moves to the top; `?state=` filters with the same order |
| GET | `/api/v1/queue/:id` | – | 200 `QueueItemDTO` | includes `transitions` |
| GET | `/api/v1/queue/:id/history` | – | 200 `QueueHistoryDTO` | the watchdog chain of any row in it: `chainId` is the root download id, `items` ascending by `swapIndex` (state, infohash, title/indexer from the release or the series, `health` snapshot or `null`), `swaps` ascending by `at` (`from`/`to` provenance, `to:null` for `no_candidate`, `details:{verdict,peersConnected,ageSeconds}`); 404 `{error:'queue_item_not_found'}` for an unknown id |
| GET | `/api/v1/queue/swaps` | `?sinceHours=24&limit=50` | 200 `QueueSwapFeedDTO` | the notification feed, newest first; `sinceHours` clamped 1..168, `limit` clamped 1..200, non-numeric values fall back to the defaults; each entry carries the series, season, episodes, chain/download ids and both torrents' provenance |
| POST | `/api/v1/queue/:id/retry` | – | 202 `QueueItemDTO` | only from `failed`; bumps `attempts`, clears `lastError`, moves `failed → queued` and re-arms (or creates) the `download.queued` outbox as `pending` with the same idempotency key (`origin='retry'`, attempts/backoff reset) in one transaction; success records `queued → queued` with the event id, a hub outage keeps the row `queued`/`lastError='hub_unavailable'` with the outbox pending (spec 59); 409 otherwise |
| POST | `/api/v1/queue/:id/cancel` | – | 202 `QueueItemDTO` | from `queued\|published\|downloading`; sets `cancelled` + `lastError='cancelled_by_user'` in the same transaction that marks its pending outbox `cancelled` (spec 59, so no later worker publishes it) and then removes the torrent from Transmission with `delete-local-data`, stamping `downloadRemovedAt`; a row without an infohash skips the torrent call. The library files **attributed to this row** (`episode_files.queue_item_id`, T65) are then removed with the episode delete's own flow — unlink inside `LIBRARY_PATH`, the file/progress rows, the player stop, `file.removed` and the `removedEpisodes` stamp — best effort, so a failure is one `warn` line and the row still ends `cancelled`; a file whose origin is `null` (every row imported before the column existed) is never touched, and so is a file another row imported, even when this row's roster names that episode; a dead or slow client never fails the request — the row stays `cancelled` with `downloadRemovedAt:null`, one `warn` line is logged, and `DELETE /api/v1/queue/:id/file` cleans the payload later; 409 from terminal states (`imported`, `failed`, `cancelled`) and from `importing`; the cancellation also stops the delivery retry: the executor's `transmission-add` reads this row through `GET /api/v1/queue/:id` and answers the cancelled id with exit 0 without adding (and removes a torrent that a retry had already brought back), so `downloadRemovedAt` and the client agree |
| POST | `/api/v1/queue/:id/episodes/:number/cancel` | – | 202 `QueueItemDTO` | **S73 (spec 51).** Cancels one episode inside a multi-episode item: from `queued\|published\|downloading` (409 `not_cancellable` otherwise, `importing` included) when the item names the episode (409 `episode_not_in_item` otherwise; 404 for an unknown id). The episode is trimmed from the item's roster first (`setEpisodes`), then the torrent's `files-wanted` is re-selected to the item's remaining episodes plus the active siblings on the same hash — a client failure is one `warn` and the trimmed item still answers, and a paused item stays paused. Only that episode's copies are cleaned: its library and payload files when an `episode_files` row names them (payload inside `DOWNLOADS_PATH` only), otherwise the payload resolved from the live torrent list under `DOWNLOADS_PATH`; `removeFile` drops its file/progress rows either way, and the player's thumbnails for its torrent index are purged (unresolvable index → skip with a warn; a refused purge stays pending, never a 5xx). No other episode's file is touched. When the trim empties the item the verb delegates to `POST /queue/:id/cancel` exactly once — one `cancelled` transition, one entry-only torrent removal (`deleteLocalData=false`), the `downloadRemovedAt` stamp and the attributed-files removal |
| POST | `/api/v1/queue/:id/pause` | – | 200 `QueueItemDTO` | **T43.** Stops the torrent in the download client (`torrent-stop`) and stamps `pausedAt`; it is not a cancel — nothing is removed, the state stays `queued\|published\|downloading` and the release remains occupied. Only an in-flight row that is not already paused is pausable (409 `{error:'not_pausable'}` otherwise, `importing`/terminal states included), and a row without an infohash answers 409 `{error:'info_hash_missing'}`. The client is called **before** the marker is written: a client that cannot answer is 502 `{error:'transmission_unavailable'}` and `pausedAt` stays `null`. A download the player's own client carries is refused with 409 `{error:'player_side_download'}` — `torrent-stop` would only stop Transmission's copy — and the web hides the button for that row |
| POST | `/api/v1/queue/:id/resume` | – | 200 `QueueItemDTO` | **T43.** `torrent-start` and `pausedAt` cleared; only a paused in-flight row is resumable (409 `{error:'not_paused'}` otherwise), 502 `{error:'transmission_unavailable'}` keeps the marker. It also wakes the watchdog's hub activity, because a paused row is not probed and therefore does not keep the clock awake |
| POST | `/api/v1/queue/:id/jump` | – | 200 `QueueItemDTO` | **T-jumpq.** Puts the torrent at the front of the client's download queue (`queue-move-top`) and writes `queue_priority = max(priority)+1` plus `jumpedAt`; the state does not change. Only an in-flight, not-paused row is jumpable (409 `{error:'not_jumpable'}` otherwise), a row without an infohash answers 409 `{error:'info_hash_missing'}`, and a client that cannot answer is 502 `{error:'transmission_unavailable'}` with nothing written. A row already carrying `jumpedAt` is answered as-is: idempotent, no second client call and no new rank. It wakes the watchdog clock because the jump is a download about to run |
| POST | `/api/v1/queue/refresh` | – | 202 `{requested:true}` | runs the hub activity `download-progress-tick` now (`POST ${HUB_URL}/activities/download-progress-tick/run`, 5 s budget) instead of waiting for the 15 s slot; the sample travels the normal `download.progress` path, so the screen updates without a second route; 502 `{error:'hub_unavailable'}` when the hub refuses or does not answer |
| DELETE | `/api/v1/queue/:id` | – | 204 | **dismiss.** Forgets the row when its state is `failed` or `cancelled` — the two that can never move again and had no verb: `cancel` answers 409 for both, and `DELETE :id/file` removes the payload but keeps the row. Deletes the `queue_items` row and its transition history (the FK cascades the row's `queue_outbox` row too, spec 59) and nothing else: the torrent stays in the client, the payload stays on disk, and `episode_files`/`episodes.has_file` and the library file are untouched, so an orphan torrent is simply forgotten. Every other state (`queued`, `published`, `downloading`, `importing`, `imported`, `swapped`) answers 409 `{error:'wrong_state'}` because it already owns a verb (`cancel`, or the episode delete for `imported`). Idempotent by effect: the second call answers 404 `{error:'not_found'}` — the row is gone, so there is nothing left to dismiss |
| DELETE | `/api/v1/queue/:id/file` | – | 204 | removes the torrent from Transmission with `delete-local-data` and stamps `downloadRemovedAt`; the library file is never touched. Only a terminal row (`imported\|failed\|cancelled`) is deletable — 409 `{error:'not_terminal'}` otherwise, `importing` included because the copy may still be running; 409 `{error:'hardlinked_import'}` under `IMPORT_MODE=hardlink` (the payload shares the inode with the library), 409 `{error:'info_hash_missing'}` without an infohash; already removed is a 204 no-op; 404 `{error:'not_found'}`; 502 `{error:'transmission_unavailable'}` and nothing stamped. **T43** gives it its first caller: the web queue row offers "Apagar arquivos" on a settled row (hidden under `IMPORT_MODE=hardlink` and once `downloadRemovedAt` is set) |
| GET | `/api/v1/queue/:id/files` | – | 200 `TorrentFileDTO[]` | live read of Transmission, index ascending; 404 `{error:'not_found'}` unknown queue id; 409 `{error:'info_hash_missing'}` row has no infohash; 409 `{error:'torrent_not_live'}` the client does not have the torrent; 502 `{error:'transmission_unavailable'}` |
| POST | `/api/v1/queue/:id/files` | `{wanted:number[]}` | 202 `{downloadId:string, files:number[]}` | indices validated against the live file list (ascending, de-duplicated); publishes `download.files-selected` with key `<downloadId>:files:<sorted.join('-')>`; never calls Transmission itself; 400 `wanted must be a non-empty array of file indices`; 404/409 as above; 502 `{error:'hub_unavailable'}` when the publish returns no event id |
| POST | `/api/v1/library/scan` | `{dryRun?:boolean, path?:string, adopt?:boolean}` | 200 `{scanned,registered,skipped,ambiguous:[{path,reason}],adopted:[{path,seriesId,title,metadataPending}],dryRun}` | registers the video files already in `LIBRARY_PATH` (or `path`) that no `episode_files` row knows, walking `<root>/<series folder>/[Season N/]<file>.<ext>` (T36); the folder is matched to a series by title (romaji/english/synonyms, exact then the scorer's own table), the name gives season/episode through `parseRelease`, and the row is the importer's own write with `method:'none'` and `path = source_path`; idempotent (a second run is all `skipped`) and never overwrites an episode that already has a file; read-only on disk — nothing is copied, renamed or deleted; `ambiguous` lists the folders/files it refused to decide (`title_ambiguous`, `title_unknown`, `no_episode`, `episode_unavailable`); `adopt:true` (opt-in, off by default) turns a `title_unknown` folder into a series titled after the folder — metadata through the same AniList client the add path uses, or, when AniList answers nothing, a row with the folder name and a negative `anilistId` (`metadataPending:true`, `anilistId < 0` meaning "no AniList identity yet"); adopted rows are `monitored:false`/`autoDownload:false`, never materialise episodes up front, and `title_ambiguous`/`no_episode`/`no_series_folder` stay refusals; a folder with **no** candidate video file is never adopted (T96 — an empty folder left by a delete must not bring the series back), so it is logged and skipped instead of counting as `title_unknown`; 400 `{error:'invalid_body'}` for a non-boolean `dryRun`/`adopt`, a non-string `path` or an unknown key, 400 `{error:'library_path_missing'}` when the root cannot be read |
| POST | `/api/v1/airing/scan` | – | 200 `AiringScanResultDTO` | one sweep: selection (`RELEASING`, next episode null or due, capped at 25), sequential AniList refresh, then the automatic download of `due` for monitored series with `auto_download` on (max 5 per run, through `GrabService`); 200 even when every candidate failed (`failed` carries the reasons); no query string, no body |
| POST | `/api/v1/events/airing.scan` | hub payload `{"reason":"schedule"}` (ignored) | 200 `AiringScanResultDTO` | the hub activity `airing-scan` (every 30 min) delivers here; same HMAC contract as `download.completed`; 200 even when individual series failed, because the hub retries any non-2xx forever |
| POST | `/api/v1/events/download.completed` | hub payload (verbatim) | 200 `{ok:true,imported:boolean}` | HMAC-verified when `HUB_SUBSCRIBER_SECRET` is set; 401 otherwise; idempotent |
| POST | `/api/v1/events/subtitle.status` | hub payload `{status, file?, path?, reason?, seconds?, tvdb_id?}` | 200 `{ok:true,recorded:boolean}` | legacy inbound route for a per-file subtitle result (T26.1); AniDeck now produces `subtitle.status` itself and records accepted executor callbacks locally, while this subscriber keeps accepting older or foreign publishers; `status` is stored verbatim (`ok`, `skipped`, `failure`, `deferred`, `translating`, or any other non-empty string); HMAC-verified like `download.completed`; `tvdb_id` is the series anchor the trace correlates on (`null` when the producer could not resolve it from the path); `file ?? path` resolved to the `episode_files` row (exact, else basename), then to the newest queue row covering that episode, and upserted on `(download_id, file)`; 200 `recorded:false` for a file the tracker never imported or a delivery naming no file — the hub retries any non-2xx forever |
| POST | `/api/v1/events/translation-job` | `{job_id, lease_token, status, reason?, seconds?, tvdb_id?}` | 200 `{ok:true, accepted:boolean}` | authenticated translator executor callback (Task 4): `X-Translation-Token` is compared timing-safe with `TRANSLATION_JOB_TOKEN` (empty rejects every request with 401); malformed body 400 `{error:'invalid_body'}`; `status` is `ok`, `skipped`, `deferred` or `failure`; unknown job or stale lease answers 200 `accepted:false` and changes nothing; an accepted transition applies the job policy/backoff, publishes `subtitle.status` (`done→ok`, `skipped→skipped`, `deferred→deferred`, `failed→failure`) and records it locally, both best effort. This route uses the shared callback token, not the hub HMAC envelope |
| POST | `/api/v1/translator/cues` | `{cues:[{id,start,end,text}]}` | 200 `{cues,model}`; 400/413/502/503 identical to the translator | live player cues forwarded through AniDeck (Task 5); the player's `TRANSLATOR_URL` points at the AniDeck `/api/v1/translator` prefix, so its `/cues` lands here instead of on the translator: validates `cues` (400 `{error:'cues required'}` before calling the executor), records live activity with `TranslationScheduler.noteLiveCue` (best-effort hub wake + 2 s batch hold-off), then forwards to `POST {TRANSLATOR_URL}/cues` with a 30 s timeout. The translator's status/body pass through intact (`400`, `413`, `502`, `503`); client/network failures answer 503 `{error:'model_not_loaded'}` (never 500) so the player keeps the original subtitle. The route accepts JSON bodies up to 4 MiB (above that: 413 `{error:'corpo grande demais', limit}`; invalid JSON: 400 `{error:'json invalido'}`) and answers with the translator CORS headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers: Content-Type`, `Access-Control-Allow-Methods: POST, OPTIONS`) |
| OPTIONS | `/api/v1/translator/cues` | – | 204 | CORS preflight of the live cues route with the translator headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers: Content-Type`, `Access-Control-Allow-Methods: POST, OPTIONS`) |
| GET | `/` | – | 200 `index.html` | static web build (`WEB_DIST`), SPA fallback for non-`/api` paths; 404 if the build is absent. Cache policy follows the URL: the document answers `Cache-Control: no-cache` (plus the `ETag` it revalidates against) and every content-hashed file under `/assets/` answers `public, max-age=31536000, immutable` — conditional and `Range` requests are answered from the file, and an unknown `/assets/` path is a 404, never the document |

The four hub subscriber routes share one delivery envelope. `X-Event-Hub-Event` must be a numeric
event id (400 otherwise, never a silent 200: the hub would retry forever a delivery it cannot fix),
`X-Event-Hub-Attempt` is the 1-based retry counter and defaults to `1`, and `X-Event-Hub-Signature`
is an HMAC over the exact raw body — verified while `HUB_SUBSCRIBER_SECRET` is non-empty (401 when
absent or wrong) and skipped while it is empty. `200` means the work for that delivery finished; the
hub retries every other status, so a subscriber must be idempotent for the same event id (a repeat
of `download.completed` answers `already_imported` and adds no transition).

Every queue response carries the same enriched `QueueItemDTO`: `GET /api/v1/queue`, the detail
endpoint, `POST /api/v1/queue` on both the fresh 202 and the idempotent 200, `retry` and `cancel`
all fill `series`, `source` and `timeline`; only `GET /api/v1/queue/:id` also includes
`transitions`. `downloading` is a legal state with no producer yet — the api learns about a torrent
when `download.completed` arrives — so a row can walk `published → importing` without ever showing
`Baixando`. A user cancel is its own terminal state, `cancelled` (with `lastError='cancelled_by_user'`),
not a failure: it can never be retried and the release becomes grabbable again because `cancelled`
is not an active state. `translation` (T26.1) is the last recorded `subtitle.status` for the row's
files — recorded locally when an executor callback is accepted, or delivered to the legacy inbound
route — `null` until one arrives, and never `null` for a row whose file was translated (see
"Subtitle translations" below). The api never sends `progress` or `translating` in the DTO, so the
wire carries the four verdicts (`ok`, `skipped`, `failure`, `deferred`) and no measured share; `translating` is only published on the
`subtitle.status` topic when the scheduler dispatches a job. `files` (T26.1) is the imported library file of every
episode the row covers, ascending: `[]` while nothing imported, never `null`, and filled from one
query per list read — every read is followed by an SSE frame to each open tab, so a file lookup per
row would be a measurable regression.

**Durable `download.queued` outbox (spec 59).** A fresh grab writes its `queue_items` row and one
`queue_outbox` row (`topic='download.queued'`, unique `idempotency_key = queue_item_id`, frozen
`payload`, `state pending|delivered|failed|cancelled`, `origin grab|retry`, `attempts`,
`last_status`, `last_error`, `next_attempt_at`, `hub_event_id`, timestamps) in the same SQLite
transaction, then attempts the publish immediately. A 200/202 with a numeric `eventId` (duplicate
included) marks the outbox `delivered` and applies the normal queue effect (`grab`: `queued →
published` + `episode.grabbed`; `retry`: `queued → queued` audit); any other answer keeps it
`pending`, sets `lastError='hub_unavailable'` on the row and persists the exponential
`next_attempt_at` (network/timeout/5xx/408/429 retryable; contract 4xx fails immediately). One
Nest `OutboxService` drains due rows on boot and on a single unref'd `setTimeout` (no host
cron/daemon/`setInterval`), single-flight per item, waking on grab/retry/cancel; success is only
ever recorded with a numeric event id and the same key. At `OUTBOX_MAX_ATTEMPTS` the outbox and
row become `failed` (`last_error='hub_unavailable'`, visible to retry); the row stops retrying
until `POST /api/v1/queue/:id/retry` commits the `failed → queued` transition and re-arms `pending`
with the same key and reset attempts in one transaction. Cancel marks a pending outbox `cancelled`
in the transition transaction and the worker re-reads the row so a cancelled/deleted item is never
published; a cancel that lands after the ack wins — the worker re-reads before `episode.grabbed`
and the audit transition is conditional on the row still being `published`. Dismiss/delete
cascades the outbox row. While a row has a pending outbox it is reused by extend/watch of the same
release (no second row or key) and `extend` refreshes the pending `payload`
(`episodes`/`active_episodes`/selection) before the next attempt; `queue.reconcile` never marks it
`torrent_missing`. On boot, any `queued` row without an active (`pending|delivered|cancelled`)
outbox — legacy `queued`+`hub_unavailable` rows or a row left by a crash between writes — is
reconciled: a payload rebuilt from the row becomes `pending` (a `failed` outbox is re-armed in
place), an unrecoverable row becomes `failed` with the same visible reason. Logs are
structured JSON with `download_id`, `attempt`, `status`, `next_attempt_at` and never the payload
or a secret. The wire `QueueItemDTO` and its `lastError`/`state` fields are unchanged.

**Pause (T43).** Pausing is an operation on the torrent, not an edge of the state machine:
`pausedAt` is a marker and the row keeps `published`/`downloading`, so the release stays occupied and
the same row is the one `resume` continues. The watchdog skips a row with `pausedAt` set — a torrent
stopped on purpose is not a dead swarm, and judging it would swap or fail the row within
`strikes × 60 s` — and a paused row does not keep the hub activity awake either, which is why
`resume` wakes it. `downloading` remains a legal state with no producer, as before.

**Jump (T-jumpq).** The tracker has no download queue of its own: every grab publishes
`download.queued` and the executor adds the torrent to Transmission at once. The queue the user sees
is the client's: with `download-queue-enabled`, a torrent held back waits in status 3
(`TR_STATUS_DOWNLOAD_WAIT`), and `queue-move-top` is what makes it the next one started.
`queue_priority` is only the API's record of that intent, so `GET /queue` keeps the order the client
is about to follow (a later jump still lands ahead of an earlier one); `jumpedAt` is what the screens
read to draw the jumped state. The episode row and the queue row read `Fila de download` while the
client still answers status 3 and drop the word the moment it reports status 4 — a jumped row whose
torrent has not started keeps the tag (the jump changed the icons, not the fact) and only the
transfer itself ends the wait. Removing a row from the queue is the existing cancel
(`POST /api/v1/queue/:id/cancel`) — it removes the torrent and the executor's pre-add gate stops a
retry from adding it again — so the jump adds no route of its own beyond `POST /:id/jump`.

**Removal markers (T25.1, changed for the episode file by the api-episode-lifecycle lane).** Two
distinct deletions exist:

- deleting the *library* file (`DELETE /api/v1/series/:id/episodes/:season/:number/file`) purges the
  queue-side data of the episode: every **settled** (`imported|failed|cancelled|swapped`) row of the
  same series and season that listed it is deleted with its transition history, while a multi-episode
  pack row is trimmed to its remaining episodes; a live row (`queued|published|downloading|importing`)
  is left alone because it is a running download. The episode's `removedEpisodes` stamps are cleared,
  the blocklist refusals of that torrent's `info_hash` and the series' `target_exists` rows are
  dropped (that refusal means a *different* file occupied the target path — exactly the clash the
  delete resolved — and keeping it would answer `409 release_blocked` on the re-grab the user is
  about to make), and `episodes.watched` returns to `0` with the file rows. A re-grab therefore
  starts from zero.
- deleting the *payload* (`DELETE /api/v1/queue/:id/file`) stamps `downloadRemovedAt` and removes the
  torrent from the client; the library copy of an `imported` row is untouched. A queue **cancel**
  still stamps `removedEpisodes` on the row it cancelled, because that row survives as `cancelled`.

`removedEpisodes` is always an array (empty, never `null`) and `downloadRemovedAt` is `null` until the
payload is deleted.

**`deleteFiles` and the removal answer (T49, extended by T96).** Deleting a *series* is a choice about
the disk, and the default is the conservative one: `DELETE /api/v1/series/:id` (or
`?deleteFiles=false`) removes the tracked row, its episodes, its releases and its queue bookkeeping and
**never unlinks a file**. Only `?deleteFiles=true` deletes the files, and only the ones the api can
name safely: the library copy inside `LIBRARY_PATH` and, for a file a torrent placed, its payload
inside `DOWNLOADS_PATH` (the same path under an in-place import, so it is not touched twice). A path
outside both roots is logged and left on disk while its row still goes away with the cascade. The
route answers `200` with four counts — `deletedFiles` (library copies, the number the screen prints),
`deletedPayloads` (torrent payloads), `torrentsRemoved` and `torrentsFailed` — and the library screen
prints `deletedFiles` ("3 arquivos apagados") instead of letting the removal be silent. The web never
sends `true` on its own default: the card's removal dialog asks for one of two explicit choices
("remover só da lista" × "remover e apagar os episódios") and passes `deleteFiles` from that answer
only.

**Pack-aware torrent removal (T25.3).** A season pack backs several episodes at once, so the delete of
one library file must not take the whole torrent down. The `torrent_action` of `file.removed` says
what the executor does with the client:

- `keep` — the pack lives on: the producing queue row names another episode that still has a file in
  the library. The executor drops only the deleted file from the torrent's selection — matched by
  `torrent_path`, the client's own name for it — and leaves the torrent running; a later re-grab of
  that episode can fetch just that file again.
- `remove` — no file of that torrent is left in the library: the deleted episode was the last named
  one still on disk, or no queue row covers the episode at all (then `info_hash` is `null` and the
  executor skips it). The client may drop the torrent and its local data.

The verdict is deliberately read from the episode roster the *producing* queue row declared, not from
"the season has another file": an episode grabbed in a separate torrent must not keep an unrelated
pack alive. A series delete publishes one event per unlinked file; when two of those files share an
`info_hash`, the earlier events are `keep` and only the last is `remove`, so a shared torrent is
dropped exactly once.

**Subtitle translations (T26.1, control plane since Task 1–5).** AniDeck is the translation control
plane and the producer of `subtitle.status`; the translator is a stateless executor driven by the
scheduler. Import and playback enqueue jobs directly in `translation_jobs` — `media.imported` is no
longer a translation request and the old translator webhook on that topic is retired. The legacy
inbound route `POST /api/v1/events/subtitle.status` remains for older or foreign publishers, and
records the same way the accepted callback does.

The queue and semaphore live in two SQLite tables:

- `translation_jobs` — one row per library `path` (unique), fingerprinted as `size:mtime_ns` of the
  file when requested, with `status` `queued | running | done | skipped | deferred | failed`,
  `attempts`, `defer_count`, `priority`, `next_attempt_at`, `reason`, `lease_token`,
  `lease_expires_at` and `last_error`. Every placed import file is enqueued best effort by the
  importer (`TranslationService.enqueueForFile`); playback calls `TranslationService.requestForPlayback`
  (`QueueTranslationDispatcher`), which validates the absolute path, stats the file and queues or
  prioritizes the row. A missing/unreadable file creates no job and never fails import or playback.
  Same fingerprint: `queued`/`running`/`deferred` bump priority, `done`/`skipped` are terminal and
  ignored, `failed` resets to `queued` with attempts 0; a new fingerprint resets the row to `queued`.
- `translation_lease` — the single DB-backed `translator` lease (`name`, `owner`, `expires_at`).
  `claimDue` acquires the lease and claims one due job atomically in the same transaction, so two
  API replicas never run two batch jobs at once. A busy executor (HTTP 409 from `POST /jobs`)
  requeues the job after 30 s without consuming an attempt.

The scheduler uses one unref'd timer and a serialized single-flight tick. On dispatch it calls
`POST ${HUB_URL}/ephemeral/services/{TRANSLATION_EPHEMERAL_NAME}/wake` (404 means the hub has no
ephemeral service and the submit goes straight to `TRANSLATOR_URL`), then submits
`POST {TRANSLATOR_URL}/jobs` with `{job_id, lease_token, path, fingerprint}`; 202 is accepted and
409 is busy. A chained heartbeat every `TRANSLATION_HEARTBEAT_MS` pings
`GET {TRANSLATOR_URL}/health` and renews the lease, keeping it and the hub's idle reaper alive
during long jobs. An unhealthy probe (false or error) logs a redacted warning naming the job; on
the third consecutive unhealthy beat the heartbeat does not renew, stops and clears the active job,
so the lease expires at the last renewed expiry. An expired lease (`TRANSLATION_LEASE_TTL_MS`) is
recovered on the next tick as a transient failure (`unexpected`) and publishes the resulting
`subtitle.status`. The scheduler publishes `translating`
on dispatch (idempotency key `translation:<jobId>:translating:<leaseToken>`) and the final mapped
status on callback, recovery or dispatch failure.

`POST /api/v1/events/translation-job` is the authenticated executor callback: the body is
`{job_id, lease_token, status, reason?, seconds?, tvdb_id?}`, `X-Translation-Token` is compared
timing-safe with `TRANSLATION_JOB_TOKEN` (empty rejects all with 401), and malformed bodies answer
400 `{error:'invalid_body'}`. Unknown jobs and stale lease tokens answer 200 `{ok:true,accepted:false}`
without changing anything. An accepted transition maps `done→ok`, `skipped→skipped`,
`deferred→deferred` and `failed→failure`, applies the backoff policy below, publishes
`subtitle.status` (`event:'translation'`, `source:'anideck'`, `status`, `file`, `path`, `reason`,
optional `seconds` and `tvdb_id`) with key `translation:<jobId>:<status>:<leaseToken>`, and records
the result locally.

Backoff policy (`TranslationPolicy`): `deferred` with `no_space` does not consume `attempts` and
defers on the `15m → 1h → 6h → 12h` ladder (12 h repeats); a `failure` or any other `deferred`
reason is transient, at most 3 attempts with `1m` and `10m` delays (`deferred`/`retry_wait`) before
becoming `failed` with the reason preserved. `ok` (`done`) and `skipped` are terminal for the same
fingerprint; documented skipped reasons are `has_pt`, `no_translatable_subtitle` and
`original_replaced`, and playback stops requesting translation for the first two.

The recorded outcome lives in `queue_item_translations`, keyed by `(download_id, file)`: a
re-delivery of the same file rewrites its status instead of appending a second row, and there is
deliberately no foreign key to `queue_items` — a queue row is pruned with its release, while the
translation is a fact about a file that stays in the library. The delivery names a *file*, not a
download, so resolution goes through the `episode_files` row whose `path` matches (exact, else
basename — a legacy translator may see the library under another mount), the episode that row
belongs to, and the newest queue row covering that episode (the same rule
`GET …/episodes/:season/:number/download` uses, so the screen and the callback always agree).
`status` is stored verbatim (`ok` / `skipped` / `failure` / `deferred` / `translating`), `reason` is
the executor's message, and `translated_at` is when the status was recorded. Documented reasons:
`has_pt`, `no_translatable_subtitle`, `original_replaced` (`skipped`); `no_space`, `retry_wait`
(`deferred`); `qa_systemic`, `timeout`, `mux_failed`, `unexpected` (`failure`); `fallback_lines=N/M`
(`ok`). A legacy delivery that resolves to nothing is still a `200 {ok:true,recorded:false}`: the
hub retries any non-2xx forever, and a file the tracker never imported is not an error a retry
could fix. A pack translates one file at a time, so `QueueItemDTO.translation` shows the **most
recent** recorded status of the row's files.

**Torrent watchdog and swaps (T28.3, clock moved to the hub in T28.5).** The api probes the peer
health of every in-flight (`published`/`downloading`) row older than
`TORRENT_WATCHDOG_MIN_AGE_SECONDS`, one pass at a time, and the **hub owns the clock**: the activity
`torrent-watchdog-tick` publishes `torrent.watchdog.tick` every 60 s and delivers it to
`POST /api/v1/events/torrent.watchdog.tick`, which runs one pass and answers its counters
(`{ok, skipped, inFlight, probed, swaps}`). The api pauses the activity when a pass finds no row in
`queued`/`published`/`downloading` and resumes it when a grab (or a retry) enqueues one; the boot
reconciles the same state, because a paused activity survives a hub restart. A delivery that arrives
while a pass is still probing answers `200 {skipped:true}` — a hub retry never double-counts strikes.
The probe is the hub's synchronous `POST /run`
with the `torrent-health` command (T28.1/T28.2), **batched per pass since T30.1**: one event carries
every infohash the pass has to judge, so N due rows cost one disposable container instead of N.

```json
{ "command": "torrent-health", "event": { "info_hashes": ["…", "…"] }, "timeout_ms": 20000 }
```

The command answers `{ok, exit_code, timed_out, ms, stdout, result}`; the api reads `result` as the
documented batch — `{event, checked_at, count, torrents[]}` — and validates it entry by entry
(`verdict` ∈ `healthy|no_peers|idle|complete|stopped|missing`, plus `found`, `peers_connected`,
`status`, `status_name`, `percent`, `rate_download`, `age_seconds`, `idle_seconds`, `trackers[]`,
`reason`), keyed by the normalised `info_hash`. There is exactly one entry per requested hash, in the
requested order, and a hash the client does not have is `missing` in its own slot. A malformed entry
is dropped on its own; a document with no `torrents` array is a failed probe for the whole pass. In
both cases the affected rows keep their strikes untouched and no swap can follow. Tracker
`seeds`/`leechers` of `-1` stay unknown, never `0`.

`healthy`/`complete`, and `stopped` at `percent >= 100`, reset the row's `strikes` to 0;
`no_peers`/`idle`/`missing`, and `stopped` while incomplete, add one. A paused and incomplete
torrent downloads nothing — the add command leaves it paused when metadata never arrived (T31.2) —
so it is never health: `stopped` is the fix for a row that stayed `published` for days while every
tick read it as good and zeroed its strikes (T39). While a healthy torrent is making progress
(`rate_download > 0`) or already at/above 90%, strikes reset to 0. Under 90% with no progress for
`TORRENT_WATCHDOG_STALL_SECONDS` (comparing consecutive probe snapshots), the watchdog runs the
stall fallback (`torrent_stalled:<percent>%_<seconds>s`); `0` disables it.

**Pack coverage preempts health (spec 62).** For every due row (`published` or `downloading`), the
watchdog first reads the torrent's real file list and classifies it against the season's active
requested episodes (`activeEpisodesForHash`). `not_ready` (`listFiles === []`, absent torrent or
metadata still being fetched) leaves the row untouched. A pack missing or ambiguously naming an
episode fails coverage with `pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`: the loop
removes the torrent entry-only (`deleteLocalData:false`), attempts a fallback to the next covering
candidate through `GrabService` (same chain, `excludeDownloadId` so `already_active` skips the row
being replaced; the fallback grab does not blocklist the hash), or ends the row `failed` with the
legible reason when no candidate exists. A torrent still needed by another active row/season is
kept (hash-wide guard). Coverage failure preempts the health verdict and applies to rows already in
`downloading` as well.

At `TORRENT_WATCHDOG_STRIKES` the watchdog drops
the torrent (Transmission removal, best effort) and picks the best remaining candidate for the
row's episodes (the one selection rule, excluding the current and every hash the `blocklist`
refuses for a non-transient reason; one refresh only when nothing usable is stored) and queues it
through `GrabService`. The dropped hash is **not** written to `blocklist`: "no peers now" is
transient, the peers return, and the old `no_healthy_peers` row made a few bad minutes a permanent
`409 release_blocked`. The chain is what stops the loop — the swap table caps it at
`TORRENT_WATCHDOG_MAX_SWAPS`.
The replacement row carries `chain_id` (root download id), `swap_index` (previous + 1) and
`swap_reason`; the dropped row becomes `swapped` with `last_error='torrent_swapped:<verdict>'`.
When the chain already performed `TORRENT_WATCHDOG_MAX_SWAPS` swaps, or no candidate can be grabbed,
the dropped row becomes `failed` with `last_error='no_healthy_peers'` and the episodes stay due for
the airing scan. Every attempt appends a `download_swaps` row, including `reason='no_candidate'` with
`next_download_id=NULL`.

**Orphan rows (`torrent_missing`).** The same pass first reconciles the rows the client is supposed
to hold against the torrents it actually lists (`torrent-get` with `fields:["hashString"]`, one RPC
per pass). A `queued`/`published` row with a well-formed infohash that the client does not list —
after `TORRENT_RECONCILE_MIN_AGE_SECONDS` in that state, from the transition that put it there —
becomes `failed` with `last_error='torrent_missing'`. Nothing is deleted and nothing is re-grabbed:
the payload may still be on disk and the retry is the explicit `POST /api/v1/queue/:id/retry`. The
pass writes nothing when the client cannot answer (a network/RPC error is not "the torrent is
gone"), never touches a row inside the window, a paused row, a row that already settled
(`failed`/`imported`/…) or one whose infohash is not a v1 hex hash, and re-reads a row's state
before failing it, so a pass that races an import or a retry can never overwrite it. `TORRENT_WATCHDOG=0`
disables the pass altogether, and with it this reconcile.

`swapped` is terminal, not retryable and not active: it means "this row was replaced by the next
candidate", distinct from `failed`. `QueueItemDTO.chainId` is always present (the row's own id when it
is the root). `QueueItemDTO.swap` counts the swaps whose dropped row belongs to the same chain with
`swap_index >= this row's`, and names the newest one (`reason`/`at`); a row with none answers `null`.
`GET /api/v1/queue/:id/history` returns the whole chain and its swaps; `GET /api/v1/queue/swaps` is the
newest-first notification feed.

### Queue live stream (rows in T29.1, numbers in T24.1)

```
GET /api/v1/queue/stream   (text/event-stream, no replay of its own; same-origin, no auth)

event: ready     data: {"subscription":["download.progress"],"hint":"live rows and numbers — no polling"}
event: snapshot  data: {"topic":"download.progress","seq":41,"receivedAt":"…","payload":{…}}
event: queue     data: {"revision":7,"generatedAt":"…","count":12,"items":[QueueItemDTO…]}
event: progress  data: {"topic":"download.progress","seq":42,"receivedAt":"…","payload":{…}}
event: lag       data: {"skipped":3}
event: hub       data: {"state":"reconnecting","attempts":2}
: ping                                            (every 15 s)

payload = {"source":"transmission","sampledAt":"…","count":1,"torrents":[
  {"infoHash":"…","name":"…","percent":42.7,"rateDownload":1250000,"rateUpload":34000,
   "etaSeconds":3600,"status":4,"leftBytes":…,"totalBytes":…,"downloadedBytes":…,
   "downloadDir":"/downloads/anime","error":0,"errorString":""}]}
```

The order above is the order a connection writes: `ready` first, then the replayed `snapshot` (when the
api has one), then the rows. The exact bytes of every frame — data and separators — are frozen in
`contracts/http/sse-frames.v1.json`, which the controller spec regenerates
(`UPDATE_CONTRACT_FIXTURES=1`) and the web parser spec consumes, so a renamed event or field fails
on both sides.

**Rows.** This route is the queue screen's only source of rows: there is no `GET /api/v1/queue`
poll. `items` is exactly what `GET /api/v1/queue` answers — same DTO, same order, no `?state=`
filter — and the api pushes a new frame after every write that can change one (grab, transition,
health probe, swap, translation delivery, payload removal). The writes of one action are coalesced
over 100 ms, so a swap is one frame and not four. `revision` grows by one per build: a client that
receives two frames keeps the higher one, because around a connect the older read can arrive last.
A connect (including a reconnect) always reads the list again and answers with `queue` after
`ready`; a client whose read fails simply gets no frame and keeps what it has. `GET /api/v1/queue`
stays in the contract for a one-shot read outside the live screen.

**Numbers.** Join rule: `torrents[].infoHash` = `QueueItemDTO.source.infoHash`, both lowercase. A
row without a match shows no bar. `snapshot` is the last sample the api saw, not a fresh one:
`sampledAt` is the truth for freshness, and `hub` frames say whether the upstream is live. A
transport error closes the numbers *and* the rows until `EventSource` reconnects; the browser
reports it as a connection state, not as a hub verdict.

### Playback (T36)

```
GET /api/v1/episodes/:id/playback      → 200 PlaybackDTO
GET /api/v1/queue/:id/playback         → 200 PlaybackDTO

503 {"error":"player_disabled"}        PLAYER_ENABLED=0 (checked before any read)
404 {"error":"not_found"}              episode/queue row does not exist (also for a malformed episode id)
502 {"error":"player_unreachable"}     the player did not answer the torrent list or the subtitle probe
```

```ts
interface PlaybackDTO {
  enabled: boolean;                    // true only when hls_url is present and verified (T47)
  mode: "live" | "file" | "none";      // live = torrent still downloading, file = complete, none = unplayable
  hash: string | null;                 // lower-case infohash the player keys the torrent by
  file_index: number | null;           // index of the video file inside the torrent (Transmission numbering)
  title: string;                       // player's torrent name, else the episode title ("" when neither)
  hls_url: string | null;              // {PLAYER_URL}/hls/{hash}/{index}/master.m3u8 (?token=…), or /player/hls/… on a *.localhost base; null when unplayable
  subtitle: {
    state: "ptbr" | "live" | "none";
    source: "embedded" | "translated" | "none";
    translated: boolean;               // false exactly when the file's own PT-BR track is served (T41)
    track: {                           // the chosen PT-BR track; null while there is nothing to serve
      ordinal: number;                 // 0-based position inside the file's track list (what the bundle selects)
      index: number | null;            // absolute stream index; null for a stored translation
      lang: string; title: string;     // as the file carries them; pt-BR/Português for a translation
      source: "embedded" | "translated";
    } | null;
  };
  playerUrl: string | null;            // PLAYER_URL already carrying ?token=… (legacy iframe/deep-link consumers)
  playerBaseUrl: string;               // PLAYER_URL with NO credential: the library's `baseUrl` ("" when unset); "/player" on a *.localhost base
  playerToken: string;                 // PLAYER_TOKEN verbatim, "" when the player runs without one
  reason?: string;                     // comma-separated notes, never an error code
}
```

`file_index` and `hls_url` keep the snake_case spelling the T36 plan freezes; every other field of
the api stays camelCase. `playerUrl` is the one addition to the frozen shape (the web falls back to
`VITE_PLAYER_URL` when it is `null`). The api injects its own `PLAYER_TOKEN` into that URL
(`?token=<url-encoded>`, `&` when `PLAYER_URL` already has a query, nothing when the token is empty),
so a web deploy needs neither `VITE_PLAYER_TOKEN` nor a rebuild when the token rotates.

**`playerBaseUrl` + `playerToken` (T38)** are the same pair, *apart*: the player UI library takes
`mount(el, {baseUrl, token, target})` and appends the credential itself, so a base that already
carried `?token=` would produce `?token=a&token=b`. Both fields are plain strings — empty means "not
configured" (no `PLAYER_URL`) or "no token" — and both are present on **every** answer, including
`mode:"none"` and a library file (`mode:"file"`, `hash:null`), because the screen needs the pair to
mount before anything is playable. `playerUrl` stays for the old consumers and for a manual
`curl`; nothing in this repo navigates with it any more.

Two fields are deliberately **derived and kept**, not removed: `playerUrl` is the old single-string
form of `playerBaseUrl` + `playerToken`, and `subtitle.source` repeats `subtitle.track.source`
(`"none"` when there is no track). Both remain on every answer so an older web bundle or a manual
consumer keeps working; the in-repo web reads the apart pair and the track's own source, and never
recomputes either field. Removing them would break the frozen HTTP shape, so any future removal is
a contract change that has to be versioned here first.

**The row behind an episode.** `GET …/episodes/:id/playback` resolves the episode to the queue row
that produced it with the same rule `GET …/download` and the subtitle-status recorder (executor
callback or legacy `subtitle.status` subscriber) use: the
rows of that `(series, season)` that name the episode, an `imported` row winning over a newer re-grab.
An episode no queue row covers answers `mode:"none", reason:"no_download"`. The queue route uses the
row as is. Both go through one decision function, so the two routes cannot drift.

**Without a file there is no player (T45).** `hasFile` is the authority, never a cached torrent
identity and never a client-side progress marker. An episode whose file was deleted (`hasFile:false`)
answers `mode:"none", reason:"no_file"` even while the player still lists the torrent that produced
it, and even when the queue row that imported it is still there as history; only a download still in
flight (`queued|published|downloading|importing`) may play before the file is imported. After a new
import the ordinary `file`/`live` answers return. This is what keeps `▶ Assistir` from opening a file
that no longer exists.

**`enabled` is "the player confirmed there is something to open" (T47, tightened by T52).** It is
`true` only on an answer that carries a usable `hls_url` **and** a library file the player's own probe
accepted — never on a URL the config could build. `mode:"none"`, a playable mode whose `PLAYER_URL` is
unset, and a library file the player refused (`reason` carries `player_refused`, `player_unreachable`
or `file_missing`) all answer `enabled:false` with the reason that says why. That is the flag the web
hides `▶ Assistir` on, which is what removes the black player with a "download parado" caption: the
screen never opens a player the api has not confirmed.

**File × player (T47, spec 58).** `has_file` says the bytes are in the library; it does not say the
player can read them. The importer asks the player to open every placed file and persists the
verdict in `episode_files` (`playback_state`, `playback_reason`, plus the identity snapshot
`playback_path`/`playback_size`/`playback_mtime`), keyed by canonical `realpath` + size + `mtimeMs`
while the row lookup/persist uses the recorded `episode_files.path` (a configured `LIBRARY_PATH`
may be a symlink); the episode list reads it without touching the network:

- `unverified` — a file row with no durable verdict (legacy rows after the additive migration, a
  scan/boot row, an import where playback was not configured, or a replaced file whose identity no
  longer matches the stored verdict). Silence is never `ready`. A `PLAYER_ENABLED=1` probe with a
  public `PLAYER_URL` that succeeds writes `ready`; a failed probe writes `player_unavailable` (or
  `file_missing`, which the list maps to `no_file`).
- `player_unavailable` — file in place, last probe failed: `reason` is `player_unreachable` (the
  player did not answer) or `player_refused` (a 404/403/409 for that ref). The row's `status` is
  `failed` and the screen says "Falha no preparo" with a retry that probes again;
- `no_file` — no `episode_files` row (`reason:null`), or a recorded path that is not a regular file
  inside `LIBRARY_PATH` (`reason:"file_missing"`). The second case is the same `realpath` + `stat`
  the playback route makes, answered on **every** list read: a file that vanished without a `DELETE`
  (a wiped pack folder, an unmounted library) can never keep the row `ready` — `has_file` stays the
  stored claim, and the playback field is the api's own refusal. `file_missing` ignores/clears the
  old verdict.
- `ready` — file in place and the last durable probe succeeded against the same identity, with
  playback configured at read time (`PLAYER_ENABLED=1` and a non-empty `PLAYER_URL`;
  `enabled:true` in the playback contract). A persisted `ready` whose stack no longer configures
  playback is read as `unverified` (never `ready`). It is the only state that leaves
  `status:'imported'` and the only one the UI may paint as downloaded/playable.

**Anti-regression and identity (spec 58).** A file already `ready` with the same path/size/mtime
does not regress to `unverified`/`player_unavailable` because a later probe failed transiently
(`player_unreachable`); the persisted verdict survives restarts and eviction. A refusal
(`player_refused`, 403/409/404) is a fact about this file and replaces `ready` with
`player_unavailable`. Replacing the file (path, size or mtime changed)
invalidates the old verdict on read (it answers `unverified` until a new successful probe writes
`ready`). A delete (`DELETE …/file`, cancel cleanup) removes the file row and its persisted verdict
together; `forgetFiles` clears the stored verdict for the removed paths. A probe that cannot run
because the stack has no player configured records no verdict (never a fabricated `ready`).

**A deleted file never plays (T47).** When `DELETE …/episodes/:s/:n/file` removes a library file it
stamps `removedEpisodes` on the queue rows that imported it. A playback read of that episode (or of
such a queue row with no imported file left) answers `mode:"none"`, `enabled:false`,
`reason:"no_file"` **even while the player still carries the finished torrent** — the torrent being
complete is what made the old file open "instantly" after a delete. That is the same refusal
`has_file=0` already produces (T45); the removal stamp is what extends it to a queue row read where
no episode is in hand. A torrent still downloading is a new download of the episode and keeps the
`live` path.

**The player's copy goes with the file (T52).** The delete flow also stops the player's session of
the removed file (`DELETE /api/local/session?ref=<base64url>`), so its cached HLS segments do not
outlive the bytes. Three rules make it safe: the call never throws and never fails the delete; a
player that cannot be told (down, or a version without the route) is logged and the ref stays pending,
retried on the next delete and on the next playback read; and the answer about the episode never
depends on it, because `has_file=0` already refuses it. A removal stamp is cleared as soon as the
episode has a file again — by the importer or the library scan, on **every** row of the series — since
it only means "the copy the player still carries is not ours any more".

**Mode.** `live` while `percentDone < 1` in the player or the row is `downloading`; `file` when the
torrent is complete; `none` when there is no `info_hash` (`reason:"no_info_hash"`), when the player
does not carry the torrent (`reason:"torrent_not_in_player"` — removed, or an episode imported before
this feature existed) or when the torrent has no video file (`reason:"file_unknown"`). `mode:"none"`
always carries `hls_url: null` and `enabled: false`.

**File index.** `episode_files.source_path` names the file the import actually kept, so its basename
is matched against the torrent's file list first; with no such name the largest video file of the
torrent is played (the fallback the plan allows). Subtitle/`readme` entries are never chosen.

**The subtitle decision, in order:**

1. the player's `GET …/subtitle-info` says `ptbr:true` → `{state:"ptbr",source:"embedded",
   translated:false,track:{ordinal,index,lang,title,source:"embedded"}}`, served as is. The chosen
   track is resolved with the **same predicate the engine uses** — language tag **and** stream title
   split into whole tokens (`pt`, `ptbr`, `por`, `pob`, `pb`, `bra`; `portug*`, `brazil*`, `brasil*`),
   preferring the engine's default among the matches — so a Portuguese track tagged `und` and titled
   "Português" is named too. This is the tracker's own negative rule: with PT-BR present, neither
   live nor permanent translation is requested, and the verdict records `translated:false`;
2. otherwise a terminal `skipped` delivery stops before live and permanent translation:
   `no_translatable_subtitle` (or legacy `sem subtitle EN…`) → `{state:"none",source:"none",
   translated:false,track:null}` with note `no_translatable_subtitle`; `has_pt` (or legacy
   `ja tem PT…`) → the same empty verdict with note `portuguese_track_present`. `original_replaced`
   is **not** terminal and falls through to step 4;
3. otherwise `queue_item_translations` of the row holds a successful delivery (`ok`) →
   `{state:"ptbr",source:"translated",translated:true,track:{ordinal:0,index:null,lang:"pt-BR",
   title:"Português",source:"translated"}}` and the player is not asked for a translation;
4. otherwise (including `deferred`, `failure`, `translating`, or no delivery) →
   `{state:"live",source:"none",translated:true,track:null}`: the api calls
   `POST …/translate` for that `(hash, index)` (idempotent) **and** asks the permanent path through
   `TranslationService.requestForPlayback` (the `QueueTranslationDispatcher`): it validates the
   absolute library path, stats the file fingerprint and queues or prioritizes the row in
   `translation_jobs` so the next play has a stored track. It never publishes `media.imported` for
   translation. Idempotency comes from the unique path plus fingerprint: a terminal `done`/`skipped`
   row for the same fingerprint is ignored, a different fingerprint resets the row, and a repeated
   play of the same file only bumps priority. A player that refuses the live pair (409
   `no_text_track`, 503 probe pending) turns the answer into `{state:"none",translated:false}` with
   `reason:"live_translation_unavailable"`; playback still works. A refused or failed permanent
   request is `reason:"translation_request_failed"`, and an episode with no library file yet is
   `reason:"translation_pending_import"`.

**Library files (`mode:"file"`, `hash:null`) get the same verdict (T41).** The api probes the player's
`GET /api/local/subtitle-info?ref=<base64url>` with the same 404/503 split plus the refusal a real
deployment produces: a 403 `outside_library` (or 409) means the player is up and rejects that exact
path — usually because the api and the player mount the library at different paths — so it answers
`reason` with `player_refused:<code>` and the log line names the rejected path, never
`player_unreachable`/502. The answer is cached for 30 s **per absolute path and mtime** — a replaced
file is a new key, so a stale track list is never served. A pending probe is
`reason:"subtitle_pending"`, a 404 is `reason:"library_file_unknown"`; all three keep the file
playable. The local answer carries the same
`track`/`translated` shape, and a library file with no PT-BR track is `{state:"none"}` (it is not
live-translated: the file is already on disk and the importer already enqueued its translation job
in the control plane; the library probe does not request a new one).

**`reason`** is a comma-separated list of notes, never a status: `no_info_hash`,
`torrent_not_in_player`, `file_unknown`, `no_download`, `no_file` (the episode has no library file —
never imported, or deleted, which the removal stamp on the queue row confirms — T45/T47),
`file_missing` (the episode's recorded library file is gone from disk — T47), `player_url_unset`
(`PLAYER_URL` empty, so
no absolute `hls_url`), `live_translation_unavailable`, `translation_request_failed`,
`translation_pending_import`, `no_translatable_subtitle` and `portuguese_track_present` (terminal
translation skips that stop live and permanent requests), and for a library file `subtitle_pending` (the player has not probed it
yet) / `library_file_unknown` (the player answered 404 for the ref) (T41) / `player_refused:<code>`
(the player answered 403 `outside_library` or 409: it is up and refuses that path, with its own code
in the note) / `player_refused`, `player_unreachable` or `file_missing` when that is why `enabled` is
`false` (T52). A 200 with a `reason` is a working answer; a 503/404/502 is not.

**The player calls** are bounded by 8 s each (`PLAYER_TIMEOUT_MS`, 3 s for the session stop) and carry
`X-Player-Token` when `PLAYER_TOKEN` is set. The api uses `GET /api/torrents` (percentDone + files),
the per-pair `subtitle-info`, the library-file `GET /api/local/subtitle-info?ref=…` (T41), `translate`,
and — only on the delete path — `DELETE /api/local/session?ref=…` (T52); the
media never passes through the api — the player's own `/hls/…`
playlist is fetched by the client (the library, see below), which the player serves with
`Access-Control-Allow-Origin: *` and `X-Player-Token` in the allowlist.

**The two payloads are pinned, not described (T1.3).** `contracts/player/torrents.v1.json` and
`contracts/player/subtitle-info.v1.json` are a capture of what the player answers (contract 1), and
both repositories assert against them: the player drives `_list_torrents` and the subtitle-info
handler and compares the JSON to its own vendored copy (`test/test_contract.py`), the api feeds the
same bodies through `parseTorrents`/`parseSubtitleInfo`
(`apps/api/src/player/player.contract.spec.ts`). A field renamed on one side turns one of the two
suites red. `files[].index` is the `{index}` every player route takes, so the parser keeps it and
falls back to the array position only when the payload omits it — the two stopped agreeing the day a
torrent list stopped being the identity permutation.

### Player UI library (T38) — the UI contract

The player's **UI** is consumed as a package, not embedded from another origin:

```
vendor/liveplay-player-0.6.20.tgz    ← the artifact that ships (copied, never edited)
  package/dist/player-ui.js          ← ES module: `mount(container, options)`
  package/dist/player-ui.css         ← everything under `.lp-root`
apps/web  "@ravileal/liveplay-player": "file:../../vendor/liveplay-player-0.6.20.tgz"
```

`pnpm add --filter @ravileal/anideck-web "file:../../vendor/liveplay-player-0.6.20.tgz"` is the
only install step; the CSS is imported once, in `apps/web/src/main.tsx`, for its side effect.

**Updating the player UI is dropping a new tarball in `vendor/`** (new file name, new version in the
`pnpm add`), never copying code out of the player repository and never patching `player-ui.css`:
the library is the contract, and a local edit is drift the next `pnpm add` silently deletes. Bump
the version in the file name so the diff says which artifact is running.

The surface the app relies on (frozen in `apps/web/src/player/liveplay-player.d.ts`):

```ts
const p = mount(el, {
  baseUrl,                    // = PlaybackDTO.playerBaseUrl  (never carries ?token=)
  token,                      // = PlaybackDTO.playerToken    ("" when the player has none)
  target: { kind: 'torrent', hash, index } | { kind: 'local', ref },
  autoplay: true,
  title,                      // raw name OR { episode, series } — the bar's label, host-owned
  tv: true,                   // TV chrome: no fullscreen button and no (x) in the markup at all
  onClose(),                  // Esc: the host decides where to go (and paints no close button)
  onNext(),                   // the "Próximo episódio" pill; no callback, no pill
  onReport({ position, duration }),
});
p.handleKey('ArrowRight');    // true = the player consumed it, the host must swallow it too
p.title;                      // the label the bar is showing (0.4.0): the host owns the tab title
p.destroy();                  // removes the subtree, its listeners and its timers
```

**The `/player` proxy is a full pipe, body included.** On a `*.localhost` public base the api
serves `PLAYER_INTERNAL_URL` under `/player/*`: method, query, request headers and the request
body travel through, and the upstream's status, headers and body come back. Nest's body parser runs
before module middleware and drains JSON/urlencoded POST streams, so the proxy replays the exact
bytes `rawBodyOptions` captures in `req.rawBody` (falling back to streaming only when no parser
touched the request); without that, `POST /api/local/hls/seek` reached the player empty, answered
400 and kept the player's seek latch stuck.

**The host's `title` is authoritative (0.4.0).** The library no longer replaces it with the local
file name — it only falls back to that name (or to `/api/torrents`) when the host sends nothing —
and it paints the label as the hierarchy it was handed: `{episode, series}` becomes
`.pl-title-ep` (episode, biggest) · `.pl-title-sep` · `.pl-title-series`, so the TV's
`T4 · EP06 · Série` is composed by the screens, not guessed from a sentence. A plain string is
still accepted (0.3.x hosts, the desktop modal's release name) and is split on ` · ` only when it
leads with an episode marker.

**There is no subtitle option (0.3.12).** The library derives the track from the file itself: a pt-BR
track (language tag or title) is played and nothing is translated over it, and a file without one gets
the automatic `Português (auto)` rendition while it downloads. The host passes no `translate` and
re-applies no track — the library confirms the choice by the document — and the api's verdict
(`playback.subtitle`) stays what the screens show as a badge. The TV's old subtitle chip is gone with
the preference it stored.

**Where it is mounted.** Two hosts, one library: `/tv/play` (a route of this app, full screen, keys
routed by `usePlayerKeys`) and the desktop `PlayerModal` (the same mount inside a 16:9 box; the
modal's own `playerModal.css` re-anchors `.lp-root .pl` with a higher-specificity rule, which is the
only place the library's CSS is overridden). Both build the target with the same pure helper,
`apps/web/src/player/playbackTarget.ts`, so they cannot disagree about what is playing.

**What the api must keep true for that mount:** `playerBaseUrl` without a query (the library appends
`?token=` itself), `playerToken` verbatim (`""` allowed), `hash`+`file_index` for a torrent and
`hls_url`/`playerUrl` carrying `local=<ref>` for a library file. A reload of `/tv/play` has no route
state, so it paints a sentence and a way back — the route is entered from the series screen.

**Progress.** `onReport` posts `{positionSeconds,durationSeconds}` to
`POST /api/v1/episodes/:id/progress` with `X-Player-Token`, from the app's own origin: the `&report=`
deep-link parameter is legacy. The route itself, its 204 and its `503 player_token_unset` are
unchanged (see §Episode progress).

## Player image, version and health contract

The player is a separate repository (`ghcr.io/ravileal/liveplay`) and this stack runs a **published
release** of it, never the checkout. The compose service resolves as
`${PLAYER_IMAGE:-ghcr.io/ravileal/liveplay}:${PLAYER_VERSION:-0.1.0}`, so the tag is the truth about
what is running, and the same value is handed to the container as `PLAYER_VERSION` — `/api/health`
therefore names the release the tag promised instead of drifting from it.

**What the player publishes about itself.** `GET /api/health` (always open, no token) answers:

```json
{"ok": true, "version": "0.1.0", "contract": 1}
```

`ok` is liveness (what the compose healthcheck reads). `version` is the release the image was cut
from. `contract` is the integer revision of the HTTP surface this api drives — bump it in the player
whenever a route it uses changes shape, and raise `PLAYER_CONTRACT_MIN` here in the same change.

| Variable | Default | Consumed by |
|---|---|---|
| `PLAYER_IMAGE` | `ghcr.io/ravileal/liveplay` | repository part of the image reference, **without** a tag (the tag is `PLAYER_VERSION`) |
| `PLAYER_VERSION` | `0.1.0` | image tag, the container's `PLAYER_VERSION` env and therefore what `/api/health` reports |
| `PLAYER_FROM_SOURCE` | `0` | `1` = build from `PLAYER_BUILD_CONTEXT` through `infra/sandbox/docker-compose.player.source.yml` (image `liveplay:source`) instead of pulling |
| `PLAYER_BUILD_CONTEXT` | `../../../torrent-play-poc` | only with `PLAYER_FROM_SOURCE=1`: root of the player checkout |
| `PLAYER_CONTRACT_MIN` | `1` | `scripts/check-player-contract.sh`: oldest `contract` this repo accepts |

**Upgrading is one variable.** In the sandbox (`infra/sandbox`), with the player already running
(dev/test only; production upgrades deploy through the hub pipeline per `/home/ravi/AGENTS.md`):

```bash
PLAYER_VERSION=0.2.0 docker compose --env-file .env up -d player
bash scripts/check-player-contract.sh     # player contract ok: v0.2.0 (contract 1)
```

`scripts/sandbox-up.sh` does the same thing when given the variable (`PLAYER_VERSION=0.2.0 bash
scripts/sandbox-up.sh`) and records `PLAYER_IMAGE`/`PLAYER_VERSION`/`PLAYER_FROM_SOURCE` in the
sandbox `.env`, so a later bare `docker compose up -d` (sandbox dev/test only) keeps the pinned
version. Rolling back is the same command with the old tag: images are tagged, nothing is rebuilt.

**Going back to compiling from source** is opt-in and never implicit:

```bash
PLAYER_FROM_SOURCE=1 bash scripts/sandbox-up.sh
# or, manually:
PLAYER_FROM_SOURCE=1 docker compose -f docker-compose.yml -f docker-compose.player.source.yml \
    up -d --build player
```

The override tags the build `liveplay:source`, deliberately **not** a published version: a local
build must not shadow `ghcr.io/ravileal/liveplay:<tag>` on the host, or the next `pull` would be a
no-op and dev code would answer for a release. With `PLAYER_FROM_SOURCE=0` the override leaves the
compose chain (the script only passes the `-f` with the flag) and `up -d player` returns to the
published image.

**`scripts/check-player-contract.sh`** is the contract gate: it reads `GET
${PLAYER_URL:-http://127.0.0.1:8498}/api/health`, sends `X-Player-Token` when it has one (from
`PLAYER_TOKEN`, else from the sandbox `.env`), and answers

- exit `0` — `player contract ok: vX.Y.Z (contract N)`;
- exit `1` — the player answered but cannot be driven: no `version`, no/invalid `contract`, or
  `contract < PLAYER_CONTRACT_MIN` (real drift, always a failure);
- exit `2` — nothing answered at `PLAYER_URL` (down, wrong URL, network).

`scripts/gate.sh` runs it as the last step and keeps the difference: an unreachable player is a
**warning** (the gate also runs with no infrastructure — clean clone, CI) while a player that answers
with the wrong contract fails the gate. `PLAYER_CONTRACT_STRICT=1` turns "not reachable" into a
failure too, which is how an environment that does have the sandbox up enforces it.

## Episode progress, banner and thumbnails (T37 F5)

```
POST /api/v1/episodes/:id/progress   {positionSeconds:number, durationSeconds:number}  → 204
GET  /api/v1/episodes/:id/progress                                                     → 200 {positionSeconds, durationSeconds, watched, updatedAt}
                                     404 {"error":"not_found"}   episode unknown, or never played
                                     400 {"error":"invalid_body"} non-finite/negative position, or duration <= 0
                                     401 {"error":"unauthorized"}        X-Player-Token missing or wrong
                                     503 {"error":"player_token_unset"}  this api has no PLAYER_TOKEN
```

**Who writes it.** Only the player: it POSTs the report every 15 s of playback and on
`pause`/`ended`/`pagehide`. Both routes therefore require `X-Player-Token` equal to this api's
`PLAYER_TOKEN`, checked **before** the id and the body — a client without the token learns nothing
about the request it just sent. A `503` means the variable is unset (nothing to compare against), a
`401` means it is set and the header did not match. The write has no side effect anywhere else: no
queue row, no file, no hub event.

**The watched verdict is derived, never stored.** `episode_progress` holds
`(episode_id, position_seconds, duration_seconds, updated_at)` and one row per episode, so a rewatch
overwrites the position instead of growing a history. `watched = duration > 0 && (duration -
position)/duration <= WATCHED_REMAINING_RATIO` (`0.15` by default, read from the environment in
`apps/api/src/db/config.ts`), which is the contract's `1 - position/duration <= ratio` written so the
exact 15% boundary stays inclusive; a position at or past the end is watched by the same expression.
Changing the variable re-judges the whole library without a migration.

**The user marker is a column, and the file takes its progress with it (T45).** `episodes.watched`
is the explicit "assistido" the row's icon toggles through the episode PATCH; it needs no file and is
never inferred from a download. `EpisodeDTO.watched` is that marker **OR** the derived progress
verdict, so one field answers the icon. Deleting an episode's file removes its `episode_progress` row
in the same transaction that removes `episode_files`; there is nothing to resume without a file, and
a later re-import starts from zero. `DELETE …/file` therefore makes the next read answer
`progress:null`, and the row falls back to the download/player gate on `hasFile`. The user's own
marker is **not** cleared by that delete: it is a fact about the episode, not about the file (T52).

**`EpisodeDTO.progress`** is that same verdict per episode, `null` when nobody played it (and always
`null` on a synthetic row, which has no id to store anything against). The contract's list order is
built from it by the screen: the last episode with progress that is not watched, else the first
unwatched episode after it, else the first episode of the season.

**"Continuar assistindo" on the desktop library (T49).** The section is built only from the
server's persisted progress — never `localStorage`, which no other screen writes. For each tracked
series it shows **one** entry: the last episode (highest `number` in the series' season) whose
`progress` is not `null`, whose `progress.watched` is `false` and whose `hasFile` is `true`. An
episode whose file no longer exists (`hasFile:false`) never appears, so the section cannot offer a
dead file. The entry names the episode as `T{season} · EP{number}` plus the percentage already
played, and the click opens the **player of that episode**
(`GET /api/v1/episodes/:id/playback`), not the series page and never the first episode. The section
disappears entirely when no series has a resumable episode.

**The library card's episode menu (T49).** The card's action menu carries, next to the removal, the
episode list of that series (`GET /api/v1/series/:id`, the same read the mode dialog does) with two
verbs per episode, both on the path the series page already uses:

- **Baixar** — the approved options of that one episode (`GET …/releases?season=&episode=`, the
  stored rows or the one `refresh=true` search) and the first row of the api's order grabbed with
  the narrowed selection (`POST /api/v1/queue {releaseId, season, episodes:[number]}`), so a pack
  fetches only the clicked file;
- **Baixar e assistir** — `POST /api/v1/series/:id/episodes/:season/:number/watch`, which
  guarantees the queue row through the same selection rule and answers the playback to open while
  it downloads (`202`) or the existing one (`200`).

A failure names the real reason, never "não foi possível baixar": `404 no_release` says the
indexers returned no approved release and offers a fresh search, `409 release_blocked` prints the
api's stored blocklist reason, `409 already_active` says another download is already fetching that
episode (T53), `502 indexers_unavailable` says the indexers did not answer, `503 player_disabled`
says the player is off the air, and a transport/hub failure says the tracker/hub did not answer.
**Pack coverage failures:** `pack_missing_episode:<n>` says the pack lacks the requested episode
`<n>`; `pack_ambiguous_episode:<n>` says the pack has multiple files for episode `<n>` (no
version rule resolves it). **Swap failures:** `torrent_swapped:pack_missing_episode:<n>` or
`torrent_swapped:pack_ambiguous_episode:<n>` says the row was swapped due to coverage failure.
**Watchdog failures:** `no_healthy_peers` says the chain exhausted its swaps with a bad torrent;
`torrent_missing` says the client no longer has the torrent; `hub_unavailable` says the hub
was unreachable. **User actions:** `cancelled_by_user` says the user cancelled. **Swap failures:**
`torrent_swapped:<verdict>` says the row was swapped due to health verdict. **Orphan failure:**
`torrent_missing` says the client no longer has the torrent. **User cancel:** `cancelled_by_user`.
Every reason is its own sentence with its own next step, and the TV reads the **same** table (T53):
one reason can never be two different sentences on two screens. An unmonitored episode is no longer
a refusal: an explicit download always goes ahead (T53), and the `/watch` route — the one the TV's
`Baixar` also uses — re-arms the episode's monitoring once the grab is real, so `Baixar` and
`Baixar e assistir` never disagree about what an unmonitored episode means. Only a reason the screen
cannot classify falls back to a generic sentence carrying the api's own message.

**`EpisodeDTO.thumbUrl`** is an absolute player URL — `PLAYER_URL` with its `?token=` — naming one
frame of the episode:

- `/thumb/<hash>/<index>?t=…` while the player still carries the torrent (a download in flight has no
  library file yet). `index` is the video of that torrent, resolved with the same rule the playback
  route uses (`episode_files.source_path`, else the largest video);
- `/thumb/local/<ref>?t=…` for an episode already in the library, `ref` being the absolute path in
  base64url — the same value `/hls/local/…` takes, so the player validates it against its own
  `LIBRARY_ROOT`;
- `null` when there is nothing to grab a frame from, when `PLAYER_URL` is unset, or when the player
  is off/unreachable — a thumbnail is decoration and never fails the episode list.

`t` is 10% of the duration the progress row knows, else 30 s.

**`SeriesDTO.bannerImage`** is AniList's `bannerImage`, stored in `series.banner_image` and answered by
the detail and the list. `null` when AniList has none; the screen falls back to `coverImage`. Rows
created before the column existed are backfilled by the existing metadata refresh — the airing scan
writes it when AniList answers a banner the row does not carry (a `null` answer never clears a stored
one). Nothing invents a URL.

**`SeriesDTO.genres`, `studios` and `averageScore`** are AniList's `genres`, `studios.edges` (the
`isMain` flag lives on the edge, the name on the node — main studios are ordered first) and
`averageScore`, stored as `series.genres` / `series.studios` (JSON arrays, `'[]'` by default) and
`series.average_score` (`INTEGER NULL`). The add writes them from the payload it already fetches, and
the same metadata refresh as the banner backfills them for older rows, additively: an empty array or
a `null` score never clears a stored value. `averageScore` is `null` for an unrated entry, never `0`.

**`SeriesDTO.description`** is AniList's `description` reduced to plain text — tags stripped, entities
decoded, whitespace collapsed, capped at 2000 characters — stored in `series.description` (`TEXT
NULL`). AniList ships the synopsis as HTML and every consumer prints it as text, so normalising it
once at the mapper keeps the HTML out of the database and out of the web app. `null` when the entry
has no synopsis; the refresh never clears a stored one.

**`SeriesDTO.descriptionPt` (T41)** is that synopsis translated to pt-BR, stored in `series.description_pt`
(`TEXT NULL`) together with `series.description_translated_at` (ISO-8601 UTC, internal — not part of
the DTO). The original `description` is preserved verbatim as the fallback: when `descriptionPt` is
`null` the screens print `description`, so a translator outage never blanks the synopsis. Translation
reuses the translator through `TranslatorClient` (`apps/api/src/series/series.translation.ts`;
`POST {TRANSLATOR_URL}/cues`, one text cue, the same contract the player's live subtitles use
through AniDeck) and runs inside the metadata refresh,
after the original write: it translates when the original changed or no translation exists yet, skips
an unchanged original that already has one, and clears a stale translation when the original changed
but the translator did not answer. A translator failure never fails the refresh.
`changed`/`unchanged` of the refresh include `descriptionPt`.

**Who backfills it.** Two writers, both additive and both reusing the payload's already-fetched
fields: the airing scan (for the `RELEASING` series it visits anyway) and the explicit metadata
refresh — `POST /api/v1/series/:id/refresh` for one row, `POST /api/v1/series/refresh-metadata` for
the batch. The batch exists because the scan's selection rule (`RELEASING` only) is the right cost
rule for airing state and the wrong one for appearance data: a `FINISHED` show is never asked again,
so its banner would stay `null` forever and the TV page would keep falling back to the cover. The
batch walks `banner_image IS NULL` or empty `genres` in every status, paced by the AniList client's
own queue (700 ms, `X-RateLimit-*`, 30 min cache), so `limit` is also the request budget of one run.
The banner is the one field with an overwrite rule: AniList answering a *different* URL replaces the
stored one (artwork can be replaced), while a `null` answer never does.

## Scoring DTOs (T9.11, global profile in T11.2)

```ts
interface ScoringDTO {
  seriesId: number | null;              // null on the global routes
  source: 'series' | 'global' | 'defaults';  // the last layer that contributed
  profile: SeriesScoreProfile;          // series patch over global over defaults; weights always complete
  defaults: SeriesScoreProfile;         // what "Restaurar padrão" restores
  stored: boolean;                      // true when the series column / the settings row exists
  attributes: ScoringAttributeGroup[];  // counts from the stored releases only (global: all 0)
  releaseCount: number;
}
interface ScoringAttributeGroup {
  key: string;                          // subs | resolution | codec | source | seeders
                                        // | trusted | category | size | group
  label: string;                        // PT-BR
  values: {
    value: string; label: string; count: number; weight: number;
    key: string | null;                 // the weight this value edits, null for trusted/category/size/group
  }[];
}
interface ScoringPreviewDTO {
  releaseCount: number;                 // stored rows re-scored
  approvedCount: number;                // approved rows for `episode` (the source of `rows`, before the 20 cap)
  episode: number | null;               // null for a format with no episodes (a film)
  rows: {
    id: number; title: string;
    score: number;                      // the candidate profile's score, season/episode in context
    seeders: number;
    url: string | null;                 // the release page (the stored guid); null when the feed sent none
    isPack: boolean;
    file: string | null;                // pack rows only: the file `episode` maps to, from the release page
    reasons: string[];
  }[];                                  // approved only, the download's own order, at most 20
  describedRows: number;
  descriptionFetches: number;
  descriptionCacheHits: number;
  descriptionFailures: number;
  descriptionElapsedMs: number;
}
```

**Evidence is not decoration (T17.2):** two page maps, two roles. `pages` is **evidence** — a page
the second level bought because it could still change the answer — and it is the only map that
reaches `parseRelease`, and therefore the score and the order. `decoration` is a page read only so a
pack row can name `file`; it never reaches the parser, so naming a file cannot move a subtitle class
or a verdict. The feed and the preview finally agree on such a row.

**The second level is one walk (T17.2):** `apps/api/src/scoring/second-level.ts` exports
`walkSecondLevel({candidates, rank, readPage, budget, evidence})`, and the refresh, this preview and
the per-series preview all call it. It ranks the level-1 rows (`rankSecondLevel` = `compareReleases`),
reads the page of the row that could still change the answer, prices that page into **that row only**,
re-ranks the whole list, and compares the analyzed row against the **new leader** — never against its
previous neighbour. A page that does not move the row's price is zero gain for that row only: the walk
continues to the next unexamined candidate while the ceiling allows, and stops before a request that
cannot reach the leader (`stoppedBy: 'ceiling'`), at the cap (`'budget'`), or when every candidate was
examined (`'exhausted'`). Evidence
is bought for the **first place only** (T34.1): the walk no longer ends with a sweep over `multi`-titled
rows — that pass lives on as the exported `sweepMultiPages`, with its own budget, for the fallback when
the first choice fails after the download starts. A
criterion whose `source` is `description` is enough for a page to be worth a request — the walk is not
gated on the subtitle class any more. What a page does to its row: `multi` + a PT-BR track → `ptbr` at
the full weight; `multi` + anything else → the same class at **half** the multi weight (26 → 13,
reason `page_no_ptbr:multi_half`, a per-row price from `halveWeightFor`, never a new profile value);
`unknown` → the class the page names; `ptbr`/`eng`/`raw` → unchanged. A failed page is no evidence:
the row keeps its level-1 price and is never punished. When the fetched page states no subtitle class
at all, the service follows its first readable reference — the `Website:` link a TokyoTosho row points
at the same torrent's Nyaa page — one hop, never a chain (T33.1). The referenced page becomes the
release's evidence and is stored under the release's URL, so the refresh and the cache-only reprice
agree; `fetched` counts both reads. A hop that throws, answers nothing or names a host this module
cannot read leaves the release's own page exactly as it was. Both maps share one hard ceiling
(`PREVIEW_DESCRIPTION_FETCHES` here, `DESCRIPTION_FETCH_LIMIT` on a refresh), and each path logs one
line with the pages read and how the walk stopped.

**Own-season rescue (spec 63):** with a season context, a release naming a positive integer season
strictly **less** than `context.season` whose title still matches an alias of the series
(`titleMatchScore(raw.title, profile.aliases).score > 0`; a profile with no aliases never rescues) is
priced as a matching season: the profile's `seasonMatch` weight (+3 default) applies instead of
`seasonMismatch` (−10), the reason is `season:own` at the `season:match` position, and the season gate
does not reject it. The verdict still follows the additive table (e.g. a missing episode is `unsure`
`episode_missing`, not `accepted`). Equal seasons keep `season:match`; a later season stays
`season_mismatch` unless continuity rescues it with `season:absolute` and the −10 (T18.3); an earlier
season whose title does not match an alias stays `season_mismatch`.

**The page cache expires in a day (T17.2):** `release_descriptions` is keyed by URL and reused while
`fetched_at` is younger than `DESCRIPTION_CACHE_TTL_MS` (24 h); an older row — or one whose timestamp
does not parse — is read again and its clock restamped. A day is the unit a release list already moves
in, and it repairs pages stored by an older extractor without a migration. `used_at` stays the LRU
clock and eviction keeps at most 20 000 rows.

**One ranking (T15.2):** the preview is the download's own decision, not a second opinion about it.
Rows are re-scored with `season`/`episode` in context and ordered by `rankReleasesForEpisode` — the
single comparator `POST /series/:id/download-all`, the add-time download and the airing scan also
read — so `rows[0]` **is** the release the grab takes for that episode (`rows[0].id` equals
`selectBestReleaseForEpisode(approvedRows, episode).id`). Only `verdict === 'accepted'` rows reach
the payload, in one pool: a pack competes on points with an episode-specific release and is never
pushed behind it (T16.0 removed the pack rule), so a PT-BR multi pack can be `rows[0]` and the
English single-episode release the row after it. One table, no separate per-episode block.
`approvedCount` counts every approved row that can serve the episode (the
source of `rows`, before the 20 cap); a row naming another episode is no candidate for this one and
stays out of both numbers. `episode` is the body/query `episode` when named, else the
lowest episode without a file on the complete episode list the download walks (falling back to 1 when
the season is complete); a film (`MOVIE`), a music video and an unclassified format answer `null` and
the table is ordered by score/seeders, which is what the movie grab does. Every row is openable:
`url` is the stored `guid` (the nyaa `/view/<id>` page) and is never invented. A pack/batch row names
`file`: the file inside the torrent that corresponds to `episode`, matched on a `S01E03`/`E03`/` - 03 `
marker in the release page's file list (`ReleaseDescription.files`, read once by the preview's page
batch and cached in `release_descriptions`); no page, no match or two matching files answer `null`
rather than a guess. Nothing here writes, and the selection rule lives in
`apps/api/src/series/series.selection.ts` — one implementation for the grab and the preview.

**Inheritance (T11.2):** defaults → the one global profile → the series patch. The global profile
lives in the `settings` table under the key `scoring.profile` (JSON of a validated
`SeriesScoreProfile`); a row that no longer validates reads as `null` and the defaults still score.
`GET/PATCH/DELETE /api/v1/scoring` own that row, `PATCH /api/v1/series/:id/scoring` stores only the
keys the client named, and `DELETE /api/v1/series/:id/scoring` clears the column. A series profile
written before T11.2 is complete and therefore an override of every key (rows are not rewritten);
a series profile that deep-equals the resolved global reports `source:'global'` (nothing to reset).

`SeriesScoreProfile` carries the ordered value sets (`values.subtitles/resolutions/codecs/sources/
seederTiers`, each with `id`, `label?`, `patterns[]` and `weight`) and the Nyaa `categories` list
that the release search passes through. A seeder tier is a **numeric band**, not a threshold:
`{minSeeders, maxSeeders?, weight}` covers `minSeeders..maxSeeders` (both inclusive) and an absent
`maxSeeders` means "and above", so a row written before bands existed still reads as `10 or more`.
`ScoringWeights` is the runtime key list derived from those
sets plus the fixed signals (`packages/indexers/src/profile.ts`); every value is an integer in
`-100..100`. Validation errors are reported at once: `weights:unknown_key:<key>`,
`weights:<key>:expected_integer`, `weights:<key>:out_of_range`, `values:<set>:<id>:invalid_pattern`,
`values:seederTiers:<min>:max_below_min`, `values:seederTiers:<min>:max_out_of_range`,
`categories:invalid:<value>`, and the fixed-signal/list errors.

## Hub event payloads

Published with `publishEvent(topic, payload, {idempotencyKey})`. The key is `download_id` for the
queue events, `<download_id>:grabbed` for `episode.grabbed`, `<download_id>:files:<indices>` /
`<download_id>:files:e<episodes>` for `download.files-selected`, `series:<id>:added`,
`series:<id>:removed` and `file:<file_id>:removed`, and `import:<download_id>:<episode>` for
`media.imported` — the episode is part of that one because a pack imports several files under one
download id, and a key without it would make the hub drop all but the first event.

```jsonc
// download.queued (the boolean next to episodes: true = download only the files naming
// those episodes, false = the whole torrent). `dir` is optional and present only with
// ANIME_INPLACE=1: it is the series folder (`<LIBRARY_PATH>/<Series>`) where the client must write
// the torrent, so the importer later finds the files already at their final path and renames
// nothing. Omitted when in-place is off, and then the client keeps its configured download dir.
// `season_agnostic` (additive, optional) is `true` only for an explicitly unlabeled whole-series
// batch (`parsed.season === null`, pack/batch, multi-episode): the executor may ignore a single
// distinct `Sxx` label in the real file list but must keep the single-label guard (mixed S01/S02
// stays strict); omitted for labeled releases and by older publishers.
{"download_id":"<uuid>","title":"<release title>","magnet":"magnet:?xt=...","torrent_url":null,
 "info_hash":"abc...","series_id":12,"series_title":"Yagate Kimi ni Naru",
 "dir":"/animes/Yagate Kimi ni Naru","season":1,
 "episodes":[3],"narrow_to_episodes":true,"indexer":"nyaa","size":1234567890,"quality":"1080p"}

// episode.grabbed (mirrors today's Sonarr shape)
{"event":"Grab","title":"<series romaji>","series_id":12,"season":1,"episodes":[1],
 "download_id":"<uuid>","path":null}

// media.added
{"event":"SeriesAdd","title":"<romaji>","series_id":12,"anilist_id":104103,"path":"/animes/Yagate Kimi ni Naru"}

// media.imported
{"event":"Download","title":"<romaji>","series_id":12,"season":1,"episodes":[1],
 "path":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv",
 "download_id":"<uuid>"}

// series.removed
{"event":"SeriesDelete","title":"<romaji>","series_id":12,"path":"/animes/Yagate Kimi ni Naru","deleted_files":false}

// file.removed (api -> executor). `info_hash` is the torrent that produced the file, lower-case;
// `download_id` is the queue row of that torrent (uuid). Both are null when no queue row covers the
// episode, e.g. an event from Sonarr's `EpisodeFileDelete` payload, which has no hash — the
// `transmission-remove` command logs a skip and exits 0.
// `torrent_action` is the pack verdict (T25.3): `keep` means the pack lives on — another episode the
// same queue row names still has a file — so the executor only drops this file from the torrent's
// selection and leaves the torrent running; `remove` means no file of that torrent is left in the
// library, so the client may drop it (last event of a series delete, or no covering row at all).
// `torrent_path` is the name the torrent itself carries for that file, relative to its download dir
// (recorded at import in `episode_files.source_path`). It is the only key a `keep` can match: `path`
// is the library copy, which the importer renamed, so its basename is not a name the client knows.
// Null for a row imported before T25.3 (or not imported by this api) — the executor then falls back
// to the basename of `path`, which is right only when the importer kept the torrent's name.
{"event":"EpisodeFileDelete","title":"<romaji>","series_id":12,"season":1,"episodes":[1],
 "path":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv",
 "torrent_path":"[SubsPlease] Yagate Kimi ni Naru - 01 (1080p).mkv",
 "info_hash":"abc...","download_id":"<uuid>","torrent_action":"keep"}

// download.completed (produced by transmission/on-torrent-done.sh through the hub's transmission
// producer, consumed by the api). The done-hook posts `{"event":"torrent-done","hash":…}`, and the
// producer's field map (`infra/sandbox/events.json`) publishes `/hash` as `info_hash` — the topic
// therefore carries `info_hash`, and the api accepts either spelling
// (`apps/api/src/queue/importer.port.ts`, `queue.events.ts`). Exactly one of the two is required.
{"event":"torrent-done","info_hash":"abc...","name":"<torrent name>",
 "dir":"/downloads/anime/<torrent name>","download_id":"<uuid>"}

// download.files-selected (api -> executor; idempotency key `<download_id>:files:<indices>` or
// `<download_id>:files:e<episodes>`; either key, never both). The episodes shape may carry
// `season_agnostic:true` (additive, optional, Approach 2) with the same single-label Sxx guard as
// download.queued; omitted by older publishers.
{"download_id":"<uuid>","info_hash":"abc...","files":[3,4,5]}       // replaces the selection (T9.20)
{"download_id":"<uuid>","info_hash":"abc...","season":2,"episodes":[4]}        // full active set of the hash, applied as replace (T19.3 + S71)
{"download_id":"<uuid>","info_hash":"abc...","season":2,"season_agnostic":true,"episodes":[4]} // unlabeled whole-series batch

// airing.scan (hub activity `airing-scan`, every 30 min; consumed by the webhook subscriber
// `anideck-airing` at http://api:8481/api/v1/events/airing.scan)
{"reason":"schedule"}

// subtitle.status (produced by AniDeck's translation control plane, one event on dispatch and one
// per settled executor callback/recovery; `source:"anideck"`; the legacy inbound subscriber
// POST /api/v1/events/subtitle.status still accepts older `source:"translator"` events).
// `file` is the library path; `path` is the same fact (same value from AniDeck, the translator
// mount's name on legacy events), and the api accepts either. `seconds` is informational; `tvdb_id`
// is the series anchor the trace correlates on (null when it could not be resolved).
// `status`: ok | skipped | failure | deferred | translating (the api records any non-empty string;
// `translating` is published on dispatch and is not stored in QueueItemDTO);
// reasons: has_pt, no_translatable_subtitle, original_replaced (skipped); no_space, retry_wait
// (deferred); qa_systemic, timeout, mux_failed, unexpected (failure); fallback_lines=N/M (ok).
{"source":"anideck","event":"translation","status":"ok|skipped|failure|deferred|translating",
 "file":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv",
 "path":"/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Something.mkv",
 "reason":null,"seconds":12.3,"tvdb_id":123456}

// download.progress (produced by the hub command `anime-download-progress`, one event per 15 s tick
// while a torrent is in flight — the hub samples the client only while this topic has a consumer:
// a declared subscriber here or a live SSE connection on it. Not published when nothing is
// downloading: completion is `download.completed`, not a bar at 100%.)
{"event":"download.progress","source":"transmission","sampled_at":"2026-11-04T22:14:14Z","count":1,
 "torrents":[{"info_hash":"1111...","name":"<torrent name>","percent":42.7,"rate_download":1250000,
 "rate_upload":34000,"eta_seconds":3600,"status":4,"left_bytes":500000000,
 "total_bytes":1200000000,"downloaded_bytes":700000000,"download_dir":"/downloads/anime",
 "error":0,"error_string":""}]}
// join by `info_hash` (lowercase) = queue row `info_hash`; `status` is the Transmission one
// (4 downloading, 3 download-wait, 2 checking, 1 check-wait, 5/6 seeding); `percent` is 0..100.
```

## Import contract

- Target path: `<LIBRARY_PATH>/<titleRomaji>/<titleRomaji> - S{ss}E{ee} - <Episode Title>.<ext>`,
  flat (no `Season 01` folder, plan §7/F13). A missing episode title falls back to
  `Episode {number}`; a missing extension is taken from the source file.
- In-place (`ANIME_INPLACE=1`, the default): the torrent is downloaded into
  `<LIBRARY_PATH>/<Series>/` (the `dir` of `download.queued`), so the target path **is** the
  downloaded file's real path — the import never copies, hardlinks or renames, and `episode_files`
  records the file where the client left it (`method: none`). `download.completed` may report either
  the series folder or the torrent's own child folder; both resolve, but a whole series folder is
  never swept when the payload names a torrent that is not there. With `ANIME_INPLACE=0` the old
  flow applies: only `DOWNLOADS_PATH` is accepted and the file is copied/hardlinked into the layout
  above.
- **Media view (`MEDIA_LINKS_DIR`, opt-in).** An in-place library keeps the torrent's names —
  `[Erai-raws] Mono - 01 (1920x1080 V_MPEG4 ISO AVC) [D4505F66].mkv` — which is what keeps it
  seeding and what Plex/Jellyfin cannot parse. When the variable is set, every file the placement
  settled is linked at `<MEDIA_LINKS_DIR>/<romaji>/<romaji> - S{ss}E{ee} - <title>.<ext>`
  (hardlink; symlink when `fs.link` answers `EXDEV`/`EPERM`, as on a separate media mount). The
  link is a no-op when it already points at the file, an unrelated file at that path is a
  `conflict` (never overwritten), and any failure is a warning on the import: the library file is
  placed and seedable either way, and the view can be rebuilt. Unset means nothing is created.
- Existing target with the **same sha256** → no-op (idempotent, counts as imported). Different content
  → `failed` with `last_error='target_exists'`, nothing overwritten, and **no** blocklist row (T25.1).
- `IMPORT_MODE=copy` by default (NTFS target has no hardlinks); `hardlink` falls back to copy across
  devices; `auto` picks hardlink only when `st_dev` matches.
- Success sets `episode_files`, `episodes.has_file=1`, queue state `imported`, publishes `media.imported`.
  **T47 + spec 58 add the player half:** once the files are placed and before the rows are written, the player
  is asked to open each one (`GET /api/local/subtitle-info?ref=…`) and `ImportFiles.verify` returns the
  verdicts per placed file; `ImportRecorder` persists each verdict with its `episode_files` row
  (`playback_state`/`playback_reason`/identity). A player that does not answer
  (`player_unreachable`) or refuses the ref (`player_refused`) does **not** fail the import — the
  bytes are good and a completion cannot be re-delivered — but the verdict is persisted and the
  episode row answers `playback.state:'player_unavailable'` with `status:'failed'`. A 503 (probe
  pending) is not a failure; a file with no verdict (legacy/scan/stack with `PLAYER_ENABLED=0`)
  answers `unverified`, never `ready`. The retry of a preparation failure is a new playback read of
  that row (which persists the new verdict), not a download. Only a file whose probe succeeded and
  matches the persisted identity answers `ready`; a later transient failed probe cannot regress a
  same-identity `ready` file, and a replaced file invalidates the old verdict. Delete/forget clears
  the persisted verdict with the file row; `file_missing` ignores it and answers `no_file`.
- Failure sets queue state `failed`, `last_error`, and writes a `blocklist` row (`info_hash` unique,
  `series_id`, `release_id`, `reason`, `created_at`) so the same infohash is not grabbed again.
  `download_dir_missing`, `requested_files_missing` and `target_exists` are transient and never
  blocklisted (a clashing file is
  the user's to delete; blocking it turned "delete and download again" into a permanent 409;
  `requested_files_missing` means the payload resolved but holds none of the requested episodes
  yet — a completion fired on a stale 100% of a shared pack torrent before the requested files
  landed — so the row defers to `downloading` and a later completion imports it);
  `no_video_files` and any other import exception are blocklisted. `no_healthy_peers` is **not** a
  blocklist reason either (T39): it only means the watchdog found no peers at that instant, and the
  peers come back — the swap chain bounds the retries instead. The T39 migration deletes the rows
  the old watchdog path wrote with that reason.
- `POST /api/v1/queue` for a blocklisted `info_hash` answers `409 {"error":"release_blocked"}`, with
  the stored `reason` in the message, and creates no queue row.

**Attribution (T65).** Every `episode_files` row the importer writes carries `queue_item_id`, the
queue row that imported it; the library scan and an in-place import leave it `null` (no queue row
brought that file). It is what lets `POST /api/v1/queue/:id/cancel` remove **its own** files and only
them: an episode pack keeps the parser's whole range, so two rows routinely name the same episode and
a roster match is not an origin. A `null` origin is never removed by a cancel.

**Library scan (T36).** The library is not empty on the day the tracker is installed: `POST
/api/v1/library/scan` reads `LIBRARY_PATH` (default `/animes`) and writes the `episode_files` row
every file there already deserves. `episode_files.method` records how a file arrived — `copy` /
`hardlink` for the importer, `none` for this scan and for an in-place import, `null` for rows
written before the column existed. The scan is the **only** port for this operation (there is no
wrapper script, so nothing can drift from the route); `dryRun:true` answers the same counts and
writes nothing. It is strictly read-only on the filesystem, idempotent (the second run is all
`skipped`), and it never replaces a file row the user already has for an episode. A folder that
names two series, a name with no episode number and a root that cannot be read are reported, never
guessed — an episode registered against the wrong series is worse than one left unregistered.

**Boot scan (T91).** The api runs the same use case once at startup (`LibraryBootScanService`, on
unless `LIBRARY_SCAN_ON_BOOT=0`), with `adopt: true`: a stack pointed at a folder that already holds
anime comes up with its series and episodes, instead of answering "nothing to play" until an
operator curls the route. It is the *same* `LibraryScanService`, so there is no second walk to
drift; the trigger only decides when. Three properties it keeps: the hook starts the run and returns
before it finishes, so `/health` answers while the tree is walked (the compose healthcheck's boot
order depends on that); a run never overlaps another scan, boot or manual — `scan()` queues behind the
run in flight; and the write is a conditional insert (`saveFileIfAbsent`), so a file the importer
registered while the scan was walking is never overwritten. Idempotent across restarts (the second
boot finds every series and link already written) and logged with the counts the operator needs:
`library boot scan finished in <ms>: N file(s) scanned, N linked, N skipped, N ambiguous, N series
adopted`.
