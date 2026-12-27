# Runbook — AniDeck sandbox stack

How to boot, verify, probe, reset and troubleshoot the isolated stack (`infra/sandbox`), plus the
pipeline deploy preflight notes (§11). Everything below was run on this box (CachyOS, Docker
29.7.2, Compose 5.5.0) unless a section says otherwise. Commands are written for the
repository root; the scripts resolve their own directory, so they also work from another cwd.

The sandbox commands in this runbook are **dev/test only**. Deploy and publish of this ecosystem
go through the hub pipeline, under the central rule in `/home/ravi/AGENTS.md`
(`## Deploy e publicação (ban global)`); the only documented exceptions are explicit operator
authorization and the hub self-deploy (`hub-deploy.sh` with gate, snapshot and rollback).

The stack runs real services — event-hub `ghcr.io/ravileal/event-hub:1.13.1`,
`lscr.io/linuxserver/transmission`, the Nest api, the liveplay player, the stateless translator
executor, and Jellyfin/Plex — on their own ports, network and state. There is **no `web`
service**: the api is the single HTTP ingress and serves the built web bundle itself.

**Rules this stack respects**

- No host service, daemon, package install or sudo: everything is in compose.
- Prod is never touched: 32560/32561 (nginx), 32400 (Plex), 8989 (Sonarr), 9091 (prod
  Transmission), 8095 (prod hub), `/opt/stacks/plex`.
- State lives in `infra/sandbox/data` (hub DB, transmission config, api DB) and
  `/mnt/hdd/anime-tracker-sandbox` (downloads, library).
- Every script is idempotent. `sandbox-up.sh` keeps an existing `.env` and live settings.

## 1. Port map and paths

| Service | Host (loopback) | Container | Purpose |
|---|---|---|---|
| web dev server | `127.0.0.1:8480` | – | Vite dev only; **no service in the stack** |
| api | `127.0.0.1:8481` | 8481 | `/health`, `/config`, `/api/v1/*`, SPA at `/` |
| jellyfin | `127.0.0.1:8496` | 8096 | library consumer; 8096 belongs to **prod**, never reuse it |
| plex | `0.0.0.0:8497` | 32400 | library consumer; 32400 belongs to **prod**, never reuse it |
| player | `0.0.0.0:8498` | 8080 | liveplay; token-gated (`X-Player-Token` / `?token=`); live cues go through AniDeck |
| translator | not published | 8080 | stateless translation executor (`POST /jobs`, `POST /cues`, `GET /health`); en→pt-BR inside the library file, driven by the AniDeck control plane |
| transmission RPC | `127.0.0.1:8491` | 9091 | no credentials → localhost only |
| hub | `127.0.0.1:8495` | 8095 | `/health`, `/topics`, `/deliveries`, `/ingest`, `/metrics` |
| transmission peer | not published | 51413/tcp+udp | torrent traffic stays inside compose |

| What | Where |
|---|---|
| hub DB + backups | `infra/sandbox/data/hub/` (git-ignored, root-owned) |
| api SQLite | `infra/sandbox/data/api/anideck.db` |
| transmission config/resume | `infra/sandbox/data/transmission/` |
| jellyfin config/db | `infra/sandbox/data/jellyfin/` (git-ignored) |
| downloads | `/mnt/hdd/anime-tracker-sandbox/downloads` → `/downloads` |
| library | `/mnt/hdd/anime-tracker-sandbox/animes` → `/animes` |
| topology | `infra/sandbox/events.json` (15 topics, 2 producers, 9 subscribers, 3 activities) |
| static ffmpeg/ffprobe | named volume `anideck-sandbox-ffmpeg-bin` → `/opt/ffmpeg` (populated by the `ffmpeg-tools` one-shot from the translator image; read-only in the player) |
| done hook | `infra/sandbox/transmission/on-torrent-done.sh` → `/config/on-torrent-done.sh` (ro) |

## 2. Boot (sandbox dev/test)

```bash
pnpm install --frozen-lockfile
bash scripts/sandbox-executor.sh build
bash scripts/sandbox-translator.sh build
bash scripts/sandbox-up.sh
curl -fsS http://127.0.0.1:8495/health
curl -fsS http://127.0.0.1:8481/health
curl -fsS http://127.0.0.1:8496/health
```

`pnpm install` is only needed once per checkout. `sandbox-executor.sh build` and
`sandbox-translator.sh build` need the media-stack checkout at `~/projects/media-stack`; without
those images the stack still boots, but `download.queued` deliveries fail with "image not found"
and the translator container never becomes healthy. `sandbox-up.sh` creates `infra/sandbox/.env`
from `.env.example` on first boot, seeds the Transmission settings template, creates the host
directories, builds the translator image when the tag is missing, runs `docker compose up -d`
(the `ffmpeg-tools` one-shot copies static `ffmpeg`/`ffprobe` into the player's read-only
`/opt/ffmpeg` volume), waits up to 90 s for the hub, provisions Jellyfin
(`scripts/sandbox-jellyfin.sh`), waits for the jellyfin/translator/player health and prints the
port map.

### 2.0 After the rename (anime-tracker → AniDeck)

The compose project, network, containers, volumes, API image and SQLite file were renamed, and the
sandbox `.env` is not versioned — an existing one still pins the old names. Before pulling the
merged code, clean the old stack and the old file:

```bash
docker compose -p anime-sandbox down        # old project label; the new tree cannot see it otherwise
rm infra/sandbox/.env                       # sandbox-up.sh recreates it from .env.example
bash scripts/sandbox-up.sh
```

`sandbox-up.sh` also drops a stale `HUB_EXECUTOR_NETWORK` line from an existing `.env`, because the
old value (`anime-sandbox-net`) names a network that no longer exists and every `command` delivery
(`transmission-add`) would fail with "network not found". The key is gone from `.env.example`; the
compose default (`${SANDBOX_NETWORK:-anideck-sandbox-net}`) is the only source now.

State written under the old names is orphaned, not migrated:

- API database: `infra/sandbox/data/api/anime-tracker.db` is no longer opened (the api uses
  `anideck.db`). Reset it (`rm -rf infra/sandbox/data`, §8) or move the file to `anideck.db` if the
  sandbox rows still matter.
- Transmission label: the download label default changed from `anime-tracker` to `anideck`; torrents
  added under the old label are invisible to the importer until they are re-added (or relabelled by
  hand). The sandbox fixture is disposable, so a reset is the normal path.
- Dev stack volume: the root `docker-compose.yml` volume is now `anideck-dev-api-data`; the old
  `anime-tracker-dev-api-data` is orphaned. After `docker compose down` remove it with
  `docker volume rm anime-tracker-dev-api-data` if its dev database is not needed.

Expected tail of the first run:

```
[sandbox-up] created /…/infra/sandbox/.env from .env.example
[sandbox-up] seeded data/transmission/settings.json from transmission/settings.template.json
[sandbox-up] docker compose up -d
 Container anideck-sandbox-hub Started
 …
[sandbox-up] hub healthy with 15 topics
[sandbox-jellyfin] waiting for Jellyfin on http://127.0.0.1:8496
[sandbox-jellyfin]   wizard ja completado (admin existe)
[sandbox-jellyfin]   biblioteca 'Animes' ja existe
[sandbox-jellyfin]   API key 'sandbox-refresh' ja existe
[sandbox-up] stack is up:
  hub           http://127.0.0.1:8495          (health, /topics, /deliveries)
  transmission  http://127.0.0.1:8491  (RPC, no auth, localhost only)
  api           http://127.0.0.1:8481           (/health, /config, /api/v1/*, and the web bundle at /)
  jellyfin      http://127.0.0.1:8496          (library "Animes" -> /animes; admin from .env)
  translator    -                                (container anideck-sandbox-translator: stateless en->pt-BR executor, POST /jobs + /cues)
  web           -                                (single ingress: served by the api; WEB_PORT 8480 is reserved for the Vite dev server)
  downloads     /mnt/hdd/anime-tracker-sandbox/downloads
  library       /mnt/hdd/anime-tracker-sandbox/animes
  hub db        /…/infra/sandbox/data/hub/event-hub.db
```

The sandbox api image is built by `docker compose build api` (dev/test only, not a deploy),
which uses the versioned `apps/api/Dockerfile` (context: the repo root). That file is the single
recipe: it compiles `packages/{domain,indexers,event-hub}` first and then the api from the repo
root (`--rootDir ../..`), which is the same override the api's `build` target and `api:typecheck`
carry. `docker build -f apps/api/Dockerfile .` produces the same image, and the media-stack
service builds from that same file. First boot may take a few minutes while that image builds.
Production deploy uses the image produced by the hub pipeline, never this local build.

## 2.1 The import fan-out (library consumers)

The api publishes **`media.imported`** when a file lands in the library for library consumers. In
the sandbox that topic has the library refresh subscribers prod has:

| Subscriber | Kind | What it proves |
|---|---|---|
| `jellyfin-refresh` | command → `jellyfin-refresh` in the disposable executor | `POST /Library/Refresh` on the sandbox Jellyfin, so the new episode appears without waiting for the periodic scan |
| `plex-refresh` | command → `plex-refresh` in the disposable executor | `POST /Library/Sections/<id>/Refresh` on the sandbox Plex, so the new episode appears without waiting for the periodic scan |

Translation is **not** a subscriber of `media.imported`: the importer enqueues one `translation_jobs`
row per placed file directly in the translation control plane (§2.2), and the old `translator`
webhook on that topic is retired. The sandbox topology (`infra/sandbox/events.json`) already
reflects that: `media.imported` keeps only the library consumers, and `subtitle.status` is
published by AniDeck (`source:"anideck"`) with no hub subscriber. AniDeck publishes through the
SDK's `POST /events/{topic}`, not `/ingest?origem=`, so a `400 producer unknown` for
`subtitle.status` means a pre-control-plane translator container is still posting
`/ingest?origem=translator` to a hub whose current topology no longer declares that producer;
recreate the translator with the new image instead of the hub. Recreate the hub after
`events.json` changes so it reconciles missing topics and subscribers.

Prerequisites, all automated by `scripts/sandbox-up.sh` (re-runnable at any time):

```bash
bash scripts/sandbox-jellyfin.sh            # admin + library "Animes" + API key -> .env
bash scripts/sandbox-jellyfin.sh --status   # read-only: reports what is missing
bash scripts/sandbox-translator.sh auto     # sandbox dev helper: build the translator image if absent
```

`JELLYFIN_API_KEY` is written into `infra/sandbox/.env` and the hub is recreated, because the hub
is what forwards the variable to the executor (`--executor-env JELLYFIN_API_KEY`). A delivery
that finds the key empty fails with `JELLYFIN_API_KEY nao definido` after the event was already
consumed — if that shows up in `/deliveries`, re-run `sandbox-jellyfin.sh`.

```bash
# what the hub did with the last import
curl -s 'http://127.0.0.1:8495/deliveries?limite=5' | python3 -m json.tool
# the library the sandbox Jellyfin serves
curl -s -H "Authorization: MediaBrowser Token=\"$JELLYFIN_API_KEY\"" \
  'http://127.0.0.1:8496/Items?Recursive=true&IncludeItemTypes=Episode&Fields=Path&Limit=5'
```

Jellyfin state lives in `infra/sandbox/data/jellyfin`, so `rm -rf infra/sandbox/data` resets it
together with the hub and the api; the next `sandbox-up.sh` re-provisions from scratch.

## 2.2 Translation control plane

The AniDeck api is the translation control plane: import/playback enqueue rows in
`translation_jobs`, the scheduler claims one batch job under the DB-backed `translator` lease,
wakes the translator through the hub ephemeral gate and submits it; the executor reports back to
`POST /api/v1/events/translation-job` with `X-Translation-Token`, and AniDeck publishes
`subtitle.status` (`source:"anideck"`) and records the result locally. `media.imported` never
requests translation.

- **Job state:** `translation_jobs` has one row per library path (`queued | running | done |
  skipped | deferred | failed`). A play/import of the same file bumps priority; a new file
  fingerprint resets the row; `done`/`skipped` are terminal for that fingerprint.
- **Lease / heartbeat:** `translation_lease` holds the single `translator` lease. The heartbeat
  pings `GET {TRANSLATOR_URL}/health` and renews the lease every `TRANSLATION_HEARTBEAT_MS`; an
  unhealthy probe logs a redacted warning naming the job, and three consecutive unhealthy beats
  stop renewing and clear the active job so the lease expires at the last renewed expiry. A busy
  executor (409) requeues the job after 30 s without consuming an attempt. An expired lease is
  recovered by the next scheduler tick as a transient failure (`unexpected`).
- **Backoff:** `deferred` with `no_space` does not consume attempts and waits `15m → 1h → 6h → 12h`
  (repeating 12 h). A `failure` or other `deferred` reason is transient: at most 3 attempts with
  `1m` and `10m` delays (`deferred`/`retry_wait`), then `failed` with the reason preserved.
- **Live cues:** the player's `TRANSLATOR_URL` points at the AniDeck `/api/v1/translator` prefix, so
  live cues land on `POST /api/v1/translator/cues` (JSON up to 4 MiB, CORS preflight on `OPTIONS`).
  AniDeck records live activity (best-effort hub wake), holds new batch dispatch for 2 s and
  forwards `POST {TRANSLATOR_URL}/cues`. Translator statuses/bodies pass through; a client failure is
  answered as 503 `{error:'model_not_loaded'}` so the player keeps the original subtitle.
- **Addresses:** sandbox `TRANSLATOR_URL=http://translator:8080` and `HUB_URL=http://hub:8095`; a
  404 on `POST /ephemeral/services/translator/wake` falls back to direct submit. Production
  `TRANSLATOR_URL` points at the hub ephemeral gate (`http://hub:8091`), and the translator is an
  ephemeral service (`TRANSLATION_EPHEMERAL_NAME=translator`, idle ~5 min).

Observe the control plane:

```bash
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select id, status, attempts, defer_count, priority, next_attempt_at, reason, last_error, lease_expires_at, path from translation_jobs order by priority desc, next_attempt_at asc;"
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select name, owner, expires_at from translation_lease;"
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select download_id, status, reason, translated_at, file from queue_item_translations order by translated_at desc limit 10;"
# hub ephemeral status and manual wake/sleep (404 on an old sandbox hub = fallback path)
curl -fsS http://127.0.0.1:8495/ephemeral/services | python3 -m json.tool
curl -fsS -X POST http://127.0.0.1:8495/ephemeral/services/translator/wake
curl -fsS -X POST http://127.0.0.1:8495/ephemeral/services/translator/sleep
# logs: scheduler/callback lines in the api, executor output in the translator container
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 api | grep -E 'TranslationScheduler|translation'
docker logs --tail 50 anideck-sandbox-translator
```

**Lease recovery.** A lease whose `expires_at` is in the past is reclaimed automatically by the
scheduler's next tick (`recoverExpired`): the running job goes back through the transient backoff
and the resulting `subtitle.status` is published. Never delete a lease row while a job is running.
A `deferred` row waits for `next_attempt_at`; playing/importing the file again bumps priority and
wakes the scheduler, and a `failed` row with the same fingerprint is reset to `queued` with
attempts 0 on the next play/import. If the api was down across a lease expiry, restarting it (or
any scheduler tick) performs the same recovery.

**Deploy.** Ship the AniDeck image and the translator executor through the hub pipelines
(`anideck-release` and `translator-release`; nervature through its own pipeline), never manual
`docker build`/`docker compose up` in production. Contract details and env knobs are in
`docs/contracts.md` (`TRANSLATION_*`, `TRANSLATOR_URL`).

## 3. Verify

### 3.1 Compose file and one-screen status

```bash
docker compose -f infra/sandbox/docker-compose.yml config -q; echo "exit=$?"
bash scripts/sandbox-status.sh
```

`config -q` prints nothing and exits 0. `sandbox-status.sh` is read-only and exits 1 when the
hub does not answer. Measured output:

```
== services ==
NAMES                          STATUS                        PORTS
anideck-sandbox-hub            Up About a minute (healthy)   127.0.0.1:8495->8095/tcp
anideck-sandbox-player         Up About a minute (healthy)   0.0.0.0:8498->8080/tcp
anideck-sandbox-transmission   Up About a minute (healthy)   51413/tcp, 51413/udp, 127.0.0.1:8491->9091/tcp
anideck-sandbox-api            Up About a minute (healthy)   127.0.0.1:8481->8481/tcp
anideck-sandbox-translator     Up About a minute (healthy)   8080/tcp
anideck-sandbox-plex           Up About a minute (healthy)   … 0.0.0.0:8497->32400/tcp
anideck-sandbox-jellyfin       Up About a minute (healthy)   … 127.0.0.1:8496->8096/tcp

== hub http://127.0.0.1:8495 ==
health: {"ok":true,"version":"1.13.1"}
topics: 15
  - airing.scan: anideck-airing (webhook)
  - download.completed: anideck-api (webhook)
  - download.files-selected: transmission-select-files (command)
  - download.progress: -
  - download.progress.tick: anime-download-progress (command)
  - download.queued: transmission-add (command)
  - episode.grabbed: -
  - file.removed: transmission-remove (command)
  - file.renamed: -
  - media.added: -
  - media.imported: jellyfin-refresh (command), plex-refresh (command)
  - series.removed: -
  - subtitle.status: -
  - torrent.watchdog.tick: anideck-watchdog (webhook)
  - unclassified: -

== hub activities ==
activities: 3
  - airing-scan: Airing scan, every 30 min, next run 2026-12-25T17:05:32.996786Z, active
  - torrent-watchdog-tick: Torrent watchdog tick, every 60 s, next run 2026-12-25T16:36:46.245097Z, active
  - download-progress-tick: Download progress tick, every 3 s, next run 2026-12-25T16:36:03.273324Z, active
```

`version` is the `Cargo.toml` of the build, not the git tag. The sandbox pins
`ghcr.io/ravileal/event-hub:1.13.1`, which carries `interval_seconds` (the 3 s progress tick and
the 60 s watchdog) and reports `1.13.1`; the older `1.4.0` tag reports `1.4.0` and rejects
`interval_seconds` at boot. Trust `/activities` and `/topics` for what the hub can do, not that
string.

### 3.2 Health, topics and metrics by hand

```bash
curl -fsS http://127.0.0.1:8495/health
# {"ok":true,"version":"1.13.1"}

curl -s http://127.0.0.1:8495/topics | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))'
# 15

curl -s http://127.0.0.1:8495/metrics
# {"attempts_total":…,"deliveries":{…},"events_total":…,"proxied":{},"proxied_total":0,"subscribers":9,"topics":15}
```

`events_total` grows with every event; on a fresh DB it is 0. `/topics` must be back to 15
after any reset — the hub provisions the topology from `events.json` on boot.

### 3.3 Only the sandbox listens; prod is untouched

```bash
ss -ltnp | grep -E ':(8480|8481|8491|8495)\b'
docker ps --format '{{.Names}}' | grep -E '^(plex|sonarr|transmission|nginx|hub)$'
```

Measured (with the api up):

```
LISTEN 0 4096 127.0.0.1:8481 0.0.0.0:*
LISTEN 0 4096 127.0.0.1:8491 0.0.0.0:*
LISTEN 0 4096 127.0.0.1:8495 0.0.0.0:*
```

8480 stays closed on purpose: it is only the Vite dev port
(`pnpm -s exec nx run web:dev`), never a second server in the stack. The
`ss` rows show no process name because the sockets belong to dockerd's proxy, same as every
published container port on this box.

### 3.4 The api: single ingress, health, config, SPA

```bash
curl -fsS http://127.0.0.1:8481/health | python3 -m json.tool
curl -fsS http://127.0.0.1:8481/config | python3 -m json.tool
curl -sI http://127.0.0.1:8481/ | head -3
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8481/library/42
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8481/assets/nope.js
```

Measured:

```json
{"status": "ok", "db": "ok", "hub": "ok", "version": "0.0.0"}
{
  "libraryPath": "/animes",
  "downloadsPath": "/downloads",
  "hubUrl": "http://hub:8095",
  "importMode": "copy",
  "version": "0.0.0",
  "indexers": ["nyaa", "tokyotosho"]
}
```

`/health` answers 200 with `status: "ok"` only when both dependencies answer: `db` (`select 1`,
1 s budget) and `hub` (`GET ${HUB_URL}/health`, 1.5 s budget) are probed concurrently and reported
as `ok`/`down`. Any `down` answers HTTP 503 with `status: "unhealthy"`, so the container
healthcheck and the deploy gate refuse a wedged hub or database instead of trusting a 200.
`version` is the canonical semver from `APP_VERSION` (build arg, `v` prefix stripped) or
`apps/api/package.json`, the same value `/config` returns.

`/` is 200 `text/html` (the SPA shell), `/library/42` is 200 (SPA fallback, no dot in the last
segment), `/assets/nope.js` is 404 (a missing asset keeps its 404). `HUB_SUBSCRIBER_SECRET`,
`HUB_LOGS_TOKEN` and `DB_PATH` are never in `/config`.

The TV `/logs` screen is a read-only contextual view of the hub logs for `service=anideck`. On mobile
(or the app runtime), pulling the page down at the top reloads the feed in place; the same gesture
reloads the active screen's data on `/`, `/season` and the series/preview screens without remounting
the shell. Desktop mouse/keyboard is unaffected. The `/play` route's fullscreen button is host-owned
(the library runs in `tv: true` with no close/fullscreen chrome); it follows the player's OSD idle
state and, on Android, relies on the app's `WebChromeClient` fullscreen wrapper. The sandbox compose forwards
`HUB_LOGS_TOKEN: ${HUB_LOGS_TOKEN:-}` to the api and
`infra/sandbox/.env.example` documents the empty key; set the scoped hub log token in the stack's
untracked `.env` (never commit a value). Without it the proxy answers
`503 {"error":"logs_unavailable"}` and the screen shows a pt-BR error with `Tentar novamente`. The api forwards only documented filters (`level,module,q,limit,cursor,order,
since,until,trace_id,container` plus `after`/`Last-Event-ID` on the stream), always forces
`service=anideck`, and never echoes the token, upstream URL or raw hub body. The browser never
talks to the hub directly:

```bash
curl -fsS http://127.0.0.1:8481/api/v1/logs/status | python3 -m json.tool
curl -fsS 'http://127.0.0.1:8481/api/v1/logs?level=error&limit=20' | python3 -m json.tool
curl -fsS 'http://127.0.0.1:8481/api/v1/logs/export?q=episodio' -o anideck-logs.log
```

“Limpar console” only clears the local table; it never deletes hub logs, and reload/filter brings
the hub history back. “Copiar Logs” uses `navigator.clipboard` on secure contexts and falls back to
the legacy `execCommand('copy')` textarea on HTTP/LAN; when both are blocked it opens an accessible
manual-copy dialog with the exported text selected and a `Fechar` button (Escape also closes it).

When `WEB_DIST` points at a directory that has no build, only the SPA degrades: `/` answers
404 `{"error":"web_build_missing"}` while `/health` keeps answering (200 when `db`/`hub` are ok). The static middle layer is
covered by `apps/api/test/static.spec.ts`; this runbook's stack always has a bundle.

### 3.5 One event in the hub

```bash
sqlite3 -header -column infra/sandbox/data/hub/event-hub.db \
  "select e.id, t.name, e.received_em from events e join topics t on t.id=e.topic_id order by e.id desc limit 5;"
```

After a completed E2E the newest rows include `download.queued`, `download.completed`,
`media.imported`, `airing.scan`, `subtitle.status` (source `anideck`) and the periodic
`download.progress.tick`/`torrent.watchdog.tick` activity events.

### 3.6 The scheduled activities

Nothing on the host schedules anything: the topology declares the activities and the hub fires
them. `airing-scan` asks the api for airing state every 30 min; `download-progress-tick` publishes
a tick on `download.progress.tick` every 3 s, and its `command` (`anime-download-progress`, from
the media-stack executor image) samples the client and republishes a snapshot on
`download.progress` — **only while that topic has a consumer**, so an idle sandbox costs one
disposable container per 3 s and no RPC; `torrent-watchdog-tick` publishes
`torrent.watchdog.tick` every 60 s (§3.7). `sandbox-status.sh` prints all three under
`== hub activities ==`; by hand:

```bash
curl -s http://127.0.0.1:8495/activities | python3 -m json.tool        # the schedule + next slot
curl -s http://127.0.0.1:8495/activities/airing-scan/runs              # the slots it fired
curl -s -o /dev/null -w '%{http_code}\n' \
  -X POST http://127.0.0.1:8495/activities/airing-scan/run             # 202, publishes now
curl -s -X POST http://127.0.0.1:8495/activities/airing-scan/pause     # status: paused
curl -s -X POST http://127.0.0.1:8495/activities/airing-scan/resume    # status: active
curl -s '127.0.0.1:8495/deliveries?topic=airing.scan&limite=20'

# the progress sampler only works when somebody listens: this connection IS the consumer
curl -N 'http://127.0.0.1:8495/stream?topic=download.progress'
```

The list answers `{"activities":[…],"total":3}` and the row that matters is, trimmed to the
stable fields:

```json
{"action":"publish_event","id":1,"name":"Airing scan","next_run_at":"2026-10-31T07:29:53.486886Z",
 "payload":{"reason":"schedule"},"runs_count":0,
 "schedule":{"interval_minutes":30,"kind":"interval"},
 "slug":"airing-scan","status":"active","topic":"airing.scan"}
```

- **Run now** publishes the event immediately and answers `202` with the run — that is what E2E
  step 12 uses instead of waiting for a slot.
- **What a run does:** it refreshes the airing columns and, for every monitored series with
  `auto_download` on, queues the due episodes through the same `GrabService` as the download
  button (at most 5 per run, 6 h of rest after a run that queued nothing).
- **Pause / resume** rewrite the same row: `paused` nulls `next_run_at`, `resume` puts it back.
  The `slug` is the identity the boot reconcile matches, so the activity is never re-created —
  only patched.
- **Where the runs are:** `GET /activities/airing-scan/runs` lists one row per slot (`published`,
  `scheduled_for`, `started_at`, `event_id`); each run's delivery is an ordinary `airing.scan`
  delivery in `/deliveries`, with the same retry and `last_error` columns as any other topic.
- **Why 30 minutes:** the scan asks AniList one question per tracked series that is due, and the
  client caches each answer for 30 minutes — a shorter interval would spend the rate limit on
  cache hits, a longer one lets the next-episode date drift through an airing day. For the same
  reason the subscriber's `timeout_ms` is 120 s (up to 25 series) instead of the hub default.
- **What a failed delivery means:** the next slot fires regardless (`max_attempts: 3`, 5 s
  backoff), so one bad sweep heals itself within the hour. The api answers `200` even when
  individual series fail, so `permanent_failure` is never "a bad series": it is the api being
  down, or `HUB_SUBSCRIBER_SECRET` drifting from the `secret` in `events.json` (a 401). Read the
  row's `last_error`, then `docker logs anideck-sandbox-api`. While the api's `airing.scan` route is
  not in the running image the delivery ends `404` and retries — the topology is right, the
  endpoint is missing.

### 3.7 The torrent watchdog (T28.3)

The hub's `torrent-watchdog-tick` activity (60 s) delivers `torrent.watchdog.tick` to the api, which
checks pack coverage first for every in-flight (`published` or `downloading`) torrent older than
`TORRENT_WATCHDOG_MIN_AGE_SECONDS` (default 60) and then probes health, swapping when the hub's
`torrent-health` keeps answering `no_peers`/`idle`/`missing` for `TORRENT_WATCHDOG_STRIKES` probes
or when a download below 90% makes no progress for `TORRENT_WATCHDOG_STALL_SECONDS` (default 60).
A coverage failure (missing/ambiguous episode) preempts health, removes the torrent entry-only and
falls back to the next ranked candidate, or fails the row with `pack_missing_episode:<n>` /
`pack_ambiguous_episode:<n>`. The api pauses the activity when nothing is in flight, so a paused
activity with an empty queue is the expected state — not a fault; a grab resumes it. Watch the
clock, one chain and the feed:

```bash
curl -s 'http://127.0.0.1:8481/api/v1/queue/swaps?sinceHours=24' | python3 -m json.tool
curl -s 'http://127.0.0.1:8481/api/v1/queue/<download_id>/history' | python3 -m json.tool
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select id, state, strikes, health_verdict, swap_index, last_error from queue_items order by created_at desc limit 10;"
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select download_id, next_download_id, reason, created_at from download_swaps order by created_at desc limit 10;"
docker compose -f infra/sandbox/docker-compose.yml logs --tail 100 api | grep -i watchdog
curl -s 'http://127.0.0.1:8495/activities/torrent-watchdog-tick' | python3 -m json.tool
```

`TORRENT_WATCHDOG=0` disables the loop without a rebuild; the two read endpoints keep answering
the history already stored. A probe that answers nothing (hub down, timeout, bad JSON) only logs a
warning — it never adds a strike and never swaps.


## 4. Probes

### 4.1 Indexers (live network)

```bash
bash scripts/probe-indexers.sh "Yagate Kimi ni Naru"
```

Builds `packages/indexers` and queries both real feeds. Measured on 2026-10-30:

```
nyaa[1_3]: 75 items …
nyaa[1_2]: 75 items …
nyaa (merged 1_3+1_2): 150 items …
tokyotosho: 73 items …
recorded on 2026-10-30 (untruncated feed, fixtures/rss/README.md): nyaa 1_3=75 nyaa 1_2=75 tokyotosho=73
assert: nyaa (merged 1_3+1_2) >= 50 items -> PASS (150)
assert: tokyotosho >= 50 items -> PASS (73)
PROBE: PASS
```

Exit code is 0 only when every indexer answered and met the ≥ 50 item floor. A drift is shown
as a delta against the recorded baseline instead of silently becoming the new truth.

### 4.2 AniList (live network)

The supported probe is the api route, which uses the real client (30 min cache, 700 ms pacing,
rate-limit guard):

```bash
curl -fsS 'http://127.0.0.1:8481/api/v1/metadata/search?q=Yagate%20Kimi%20ni%20Naru' \
  | python3 -m json.tool | head -20
```

Measured: one result, `anilistId: 101573`, `titleRomaji: "Yagate Kimi ni Naru"`,
`episodesTotal: 13`. A second identical call is served from the in-process cache.

`scripts/probe-anilist.sh` builds `apps/api` itself with the same `--rootDir ../..` override the
build target uses and imports the client from `apps/api/dist/apps/api/src/metadata/index.js`, so
it runs against the current code instead of a stale tree. The route below is the equivalent live
check when you do not want a build; `pnpm -s test` and the recorded fixtures cover the client
itself.

### 4.3 Series metadata backfill (banner, genres, studios, score, synopsis)

The airing scan only visits `RELEASING` series, so a finished show keeps whatever it was added with.
These two routes read AniList and fill the gap, additively (an empty answer never clears a stored
value):

```bash
# one series: 200 {series, changed, unchanged} | 404 not_found | 404 anilist_not_found | 503 anilist_unavailable
curl -fsS -X POST 'http://127.0.0.1:8481/api/v1/series/3/refresh' | python3 -m json.tool

# the whole library, 10 at a time, any status; remaining=0 means nothing is left to backfill
curl -fsS -X POST 'http://127.0.0.1:8481/api/v1/series/refresh-metadata?limit=10' | python3 -m json.tool
```

`limit` is the run's AniList request budget too (the client paces at 700 ms and caches each id for
30 min), so a full library is a few calls of ~7 s. The route is idempotent: a second run answers
`updated: 0`. `remaining` stays above zero only for entries AniList genuinely has no banner for —
measured: 9 of 10 sandbox series carry one, `Tokyo Revengers: Santen Sensou-hen` has none upstream,
so that row keeps `bannerImage: null` and the screen keeps its cover fallback.

## 5. The completion loop by hand

Optional, but useful when debugging the producer half. The torrent is built **inside** the
sandbox container from a local file, so no external tracker is involved; adding it with the
data already in place makes Transmission verify it to 100%, which fires the same done hook a
real download would.

```bash
STAMP=$(date +%s)
docker exec -e STAMP="$STAMP" anideck-sandbox-transmission sh -c '
  set -e
  dir="/downloads/anime/fixture-$STAMP"
  torrent="/tmp/fixture-$STAMP.torrent"
  mkdir -p "$dir"
  dd if=/dev/urandom of="$dir/AniDeck Fixture S01E01.bin" bs=1024 count=1024 status=none
  transmission-create -o "$torrent" "$dir"
  transmission-remote 127.0.0.1:9091 -a "$torrent" -w /downloads/anime
'
sleep 5
docker logs anideck-sandbox-transmission 2>&1 | grep 'on-torrent-done: hash=' | tail -1
```

Expected log line:

```
on-torrent-done: hash=<40 hex> name=fixture-<stamp> http=202
```

`http=202` is the hub's accepted status. `http=404` means the topic is missing; `http=000` or
`curl-error` means the hub was unreachable — the hook logs it verbatim and still exits 0. The
hub stores the event as `download.completed`; `download_id` is empty because the hook does not
know the queue uuid, so the api resolves by infohash.

Cleanup (keeps the hub events; drops the torrent and its data). The fixture is created by
`docker exec` as root, so remove it from inside the container rather than as the host user:

```bash
docker exec anideck-sandbox-transmission sh -c 'transmission-remote 127.0.0.1:9091 -t all -r; rm -rf /downloads/anime/fixture-*'
```

## 6. End-to-end proof

`scripts/e2e-sandbox.sh` is the acceptance gate for the whole pipeline. It boots or validates
the stack and walks one deterministic 2 s MKV fixture through every hop, asserting each one:
ports + compose health, hub health/topics, executor image, fixture torrent, series + seeded
release, `POST /api/v1/queue`, the hub `transmission-add` delivery, Transmission, the done
hook, the api importer, the library file, `media.imported`, Jellyfin refresh, the translation
control plane (job enqueued, scheduler `POST /jobs`, embedded PT-BR track, callback `done`,
`queue_item_translations`, `subtitle.status` from AniDeck, next playback `ptbr/embedded`,
live `/cues` through AniDeck), the web bundle, and the `airing-scan` activity run on demand,
whose `airing.scan` delivery has to end `delivered` against the api and whose auto-download
queues and imports episode 2.

```bash
bash scripts/e2e-sandbox.sh          # clean run; removes the fixture, keeps the library
bash scripts/e2e-sandbox.sh          # second run: idempotent, no duplicate import
bash scripts/e2e-sandbox.sh --reset  # wipe the sandbox first, then run
```

Flags: `--keep` leaves the fixture torrent and download file for inspection; `--clean`
(default) removes them and never touches the library; `--reset` wipes `sandbox/data`, the
downloads and the library before booting.

Measured (`--reset` run, 2026-12-25, hub 1.13.1 / player v0.6.20):

```
ok: ports (hub 8495, transmission 8491, api 8481 listening; compose healthy)
ok: hub (/health 200, /topics has download.queued + download.completed)
ok: executor (hub-executor:local + /home/ravi/projects/media-stack/executor/scripts list transmission-add)
ok: fixture (real MKV 9325 bytes: video+audio+eng subtitle, torrent dd6a58745f15da72da27bdad3342f9b77fff621b, tracker http://127.0.0.1:8491/announce)
ok: seed (series 1 "Yagate Kimi ni Naru", release 1 guid e2e:t8.1:fixture)
ok: queue (202 queue item 783d1e7f-87f8-46c5-ac0a-6cbb0f0b7269, transmission-add delivered event 8, torrent dd6a58745f15da72da27bdad3342f9b77fff621b present)
ok: queue stream (200 text/event-stream + x-accel-buffering: no, ready, hub live, publish 202 -> connected client got progress 42.7, late client got snapshot 42.7 before any progress; rows: 2 queue frames, first with 1 rows (== GET /api/v1/queue) carrying download 783d1e7f-87f8-46c5-ac0a-6cbb0f0b7269, a write pushed revision 3)
ok: completion (torrent 100%, done hook stored download.completed event 13)
ok: import (queue 783d1e7f-87f8-46c5-ac0a-6cbb0f0b7269 imported, /mnt/hdd/anime-tracker-sandbox/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv identical video+audio packets (the translator had already added the 3|por|PT-BR track), media.imported event 14 accepted)
ok: queue state (a fresh connect streamed download 783d1e7f-87f8-46c5-ac0a-6cbb0f0b7269 as 'imported' for Yagate Kimi ni Naru, with its library file — no GET /api/v1/queue involved)
ok: refresh (media.imported event 14 -> jellyfin-refresh delivered in 1 attempt(s), command said '2026-12-25 16:35:17 event=Download series=Yagate Kimi ni Naru refresh_http=204'; Jellyfin item e969000e608a93b506239eca75dadfea at /animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv)
ok: translation job (import queued translation_jobs 781fcc8e-8aef-4d31-873d-793ddaa9cbb8, first seen 'running', scheduler dispatched and callback marked it done at 2026-12-25T16:35:19.227Z; attempts 0, defer_count 0, lease released)
ok: translate (... subtitle s:3 language 'por' title 'PT-BR' reads in Portuguese ('Aonde você vai agora?'); executor: ... JOB aceito ... 781fcc8e-... ...; ... CALLBACK ok (HTTP 200) job=781fcc8e-... status=ok)
ok: queue_item_translations (download 783d1e7f-... / /animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv -> ok at 2026-12-25T16:35:19.230Z; queue row translation.status=ok)
ok: subtitle.status (hub stored event 18 from AniDeck source=anideck status=ok for the fixture path)
ok: playback (state=ptbr source=embedded translated=false track=s3/por/PT-BR — embedded PT-BR track served without live translation)
ok: live cues (POST /api/v1/translator/cues 200 via AniDeck -> translator, model argos-en-pt, 2 cues echoed with timing, first: 'Aonde você vai agora?')
ok: web (GET / 200 with the app shell, /library 200, library payload contains "Yagate Kimi ni Naru")
ok: airing (activity airing-scan every 30 min, run event 23 202, delivery 19 anideck-airing delivered in 1 attempt(s), api http 200)
ok: auto-download (activity run event 24 202, queue 581e97cd-ff2d-4468-b292-f3937f1fdc72 from the scan, torrent 921353f9a59826363a86bb3bbe86eccffcecbac5 added, imported /mnt/hdd/anime-tracker-sandbox/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E02 - Episode 2.mkv, second run queued 0)
[e2e] cleaned the fixture torrents and their download files (library kept)
E2E: PASS
```

(The long lines above are abbreviated with `...`; the script prints the full job ids, paths
and executor log lines.)

The second run creates a new queue row (an `imported` row is not "active", so the grab is not
a replay) but reuses the same series, release guid and target file: no duplicate torrent, no
duplicate library file, and the pipeline is green. The translator leaves the embedded PT-BR
track in the library file from the first run, so the import byte comparison falls back to the
video/audio packet hash plus the PT-BR track proof.

Why the completion is real without a peer: the hub's `transmission-add` first adds the magnet
(title = infohash, no metainfo). The script then re-adds the same infohash as a `.torrent`
over the data already in `/downloads/anime`; Transmission verifies it to 100% and fires
`script-torrent-done`, which POSTs to the hub exactly like a network completion would. No
external tracker or peer is involved, and the hook is the same one prod runs.

## 7. Logs and state

Container stdout is the log; there are no host log files.

```bash
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 hub
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 api
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 transmission
docker logs anideck-sandbox-transmission 2>&1 | grep on-torrent-done | tail -5
```

The hub logs deliveries and retries (`delivered (200)`, `delivered (0)` for a command exit 0,
errors with the attempt). The api logs Nest boot, `GrabService` queue ids, importer failures
and `media.imported` publish failures. Transmission logs the hook call and its `http=…` line.

State queries (read-only):

```bash
sqlite3 -header -column infra/sandbox/data/hub/event-hub.db \
  "select e.id, t.name, e.received_em from events e join topics t on t.id=e.topic_id order by e.id desc limit 10;"
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select id, state, attempts, last_error from queue_items order by created_at desc limit 10;"
curl -s 'http://127.0.0.1:8495/deliveries?limite=5' | python3 -m json.tool
docker exec anideck-sandbox-transmission transmission-remote 127.0.0.1:9091 -l
```

`/deliveries` is the best place to see whether `transmission-add` or the api webhook failed:
`status`, `attempts`, `exit_code`, `last_error` and the command `output` are all there.

## 8. Reset

Stop first; state survives `down` because it never passes `-v`.

```bash
bash scripts/sandbox-down.sh
```

Full reset — hub/transmission/api state plus both storage trees:

```bash
rm -rf infra/sandbox/data   # see the root-owned caveat below if this fails
rm -rf /mnt/hdd/anime-tracker-sandbox/downloads /mnt/hdd/anime-tracker-sandbox/animes
bash scripts/sandbox-up.sh
```

The hub writes its DB as root, so `rm -rf infra/sandbox/data` can fail with `Permission
denied` on `data/hub/backups` even though the directory itself belongs to the host user. The
portable form is the same wipe through a throwaway container:

```bash
docker run --rm -v "$PWD/infra/sandbox/data:/d" node:26-slim sh -c 'find /d -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
```

`bash scripts/e2e-sandbox.sh --reset` does the whole sequence (stop, container wipe, storage
wipe, boot) and then runs the E2E, ending in `E2E: PASS`; that is the simplest reproducible
reset.

After any reset, `/topics` must list 15 again. The hub provisions the topology from
`events.json` on boot, so an empty DB is not an empty hub.

## 9. Rebuild images (sandbox dev/test only)

These commands exist for local development and sandbox proof; they are not a deploy path.
Production deploy is the hub pipeline (see §11 and `/home/ravi/AGENTS.md`).

Executor (media-stack checkout):

```bash
bash scripts/sandbox-executor.sh build
bash scripts/sandbox-executor.sh ls
```

`ls` prints the commands the runner dispatches from the mounted directory
(`HUB_SCRIPTS_DIR`, default the media-stack `executor/scripts`); `transmission-add` must be in
the list. The image itself carries **no** command — a new script needs no rebuild at all, and the
hub picks up a rebuilt image on the next delivery without a restart.

Api + web bundle (single ingress, built together):

```bash
docker compose -f infra/sandbox/docker-compose.yml build api
docker compose -f infra/sandbox/docker-compose.yml up -d api
```

The image compiles the three workspace packages first, then the api from the repo root, then
`vite build`, and serves the result at `/web`. That recipe IS `apps/api/Dockerfile`, the same file
`docker build -f apps/api/Dockerfile .` and the media-stack service use, and the api's local
`build` target carries the same `--rootDir ../..` override, so `pnpm -s build` and the image build
agree. Frontend-only iteration uses the Vite dev server instead:
`pnpm -s exec nx run web:dev` on 8480, proxying `/api`, `/health` and `/config` to 8481.

## 10. Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| `hub did not become healthy within 90s` | hub exited at boot, usually an invalid `events.json` | `docker compose -f infra/sandbox/docker-compose.yml --env-file infra/sandbox/.env logs hub` — a route citing a missing topic aborts startup |
| `Bind for 127.0.0.1:8495 failed: port is already allocated` | something else grabbed the port | `ss -ltnp \| grep :8495`; change `HUB_PORT` (or `TRANSMISSION_RPC_PORT`) in `.env` and re-run `sandbox-up.sh` |
| `/topics` fewer than 12 | stale DB or hub started without `--config` | restart (`sandbox-down.sh && sandbox-up.sh`); if it persists, reset `data/hub` |
| `E2E: FAIL airing` | activity missing from the hub, or the api image has no `airing.scan` route | `curl -s 127.0.0.1:8495/activities` and `sandbox-status.sh`; restart the hub after editing `events.json` (topology is read at boot); rebuild the api image and read the delivery's `last_error` in `/deliveries?topic=airing.scan` |
| Transmission marked `unhealthy` | RPC not answering yet (first boot copies defaults) | wait one interval; if it stays red, `docker logs anideck-sandbox-transmission` and check `data/transmission/settings.json` is valid JSON |
| Torrent stuck at 0% with no peers | trackerless local fixture | use §5 (data already on disk → verify to 100%) or add a real tracker |
| `on-torrent-done: … http=404` | hub has no `download.completed` topic | `curl -s http://127.0.0.1:8495/topics`, fix `events.json`, restart |
| `on-torrent-done: … http=curl-error` | hub unreachable from the transmission container | `docker exec anideck-sandbox-transmission curl -sS http://hub:8095/health`; check both are on `anideck-sandbox-net` |
| Downloads fail with `Permission denied` | the downloads tree on `/mnt/hdd` is owned by the host user | keep `PUID=1000`/`PGID=1000` in `.env` |
| `E2E: FAIL ports` / `FAIL hub` | stack not up or a sandbox port moved | `bash scripts/sandbox-up.sh`, then `ss` / `curl /topics` |
| `E2E: FAIL executor` | `hub-executor:local` missing or has no `transmission-add` | `bash scripts/sandbox-executor.sh build`, then `ls` |
| `E2E: FAIL queue` | hub did not deliver `download.queued` with exit 0 | `curl -s 'http://127.0.0.1:8495/deliveries?limite=5'` and `docker logs anideck-sandbox-hub` — a failed attempt carries the command output |
| `E2E: FAIL completion` | torrent did not reach 100% or the hook did not POST | `docker exec anideck-sandbox-transmission transmission-remote 127.0.0.1:9091 -l`, then grep the log |
| `E2E: FAIL import` | the api rejected the completion | `curl -s 'http://127.0.0.1:8481/api/v1/queue?state=failed'`; `lastError` carries the importer code (`target_exists`, `no_video_files`, `download_dir_missing`, …) |
| `deliveries` stuck for `transmission-add` | wrong executor image or network name | rebuild the executor; the network comes from the compose default (`SANDBOX_NETWORK`, `anideck-sandbox-net`) and `sandbox-up.sh` removes any stale `HUB_EXECUTOR_NETWORK` line from `.env` |
| Webhook 401 | `HUB_SUBSCRIBER_SECRET` differs from the `secret` in `events.json` | set both to the same value; the sandbox uses `sandbox-secret` |
| Queue stuck `queued` with `hub_unavailable` | hub was down during grab; the durable `queue_outbox` row is `pending` (or `failed` after `OUTBOX_MAX_ATTEMPTS`) | inspect `sqlite3 infra/sandbox/data/api/anideck.db "select queue_item_id, state, attempts, last_error, next_attempt_at from queue_outbox order by created_at desc limit 5;"`; start the hub — pending rows drain automatically on boot/backoff, or `POST /api/v1/queue/:id/retry` for a `failed` row (same idempotency key). Do not manually delete the outbox; cancel marks it `cancelled` and dismiss cascades it |
| Legacy `queued`/`hub_unavailable` row after upgrade | row predates `queue_outbox` (or a crash left a `queued` row without an active outbox) | boot reconciles any `queued` row without a `pending`/`delivered`/`cancelled` outbox to `pending` (a `failed` outbox is re-armed in place) or `failed` with `hub_unavailable` when unrecoverable; check the API log for `outbox_legacy_rearmed`/`outbox_legacy_unrecoverable` and inspect `queue_outbox` |
| `download_dir_missing` | torrent data not on disk yet | fix the path, then re-send `download.completed` (retry republishes a queued event, not the completion) |
| `release_blocked` on grab | infohash is on the blocklist | inspect the stored reason; delete the `blocklist` row only after fixing the cause |
| Stack pointed at a full library shows no series/episodes | the folder is there, the boot scan did not adopt it | `docker logs anideck-sandbox-api \| grep 'library boot scan'` — the line carries scanned/linked/skipped/ambiguous/adopted; `did not run (library_path_missing)` means the container cannot see `LIBRARY_PATH`; `disabled by LIBRARY_SCAN_ON_BOOT=0` means the knob is off. Run `curl -s -X POST -H 'content-type: application/json' -d '{"adopt":true}' http://127.0.0.1:8481/api/v1/library/scan` to adopt without a restart |
| Series page shows "Não foi possível buscar lançamentos" | `GET /series/:id/releases` is not implemented in v1 | expected; use the api/E2E path, not the series screen, for release work |

## 11. Prod cutover notes (hub pipeline)

Production deploy is performed by the hub pipeline, under the central rule in `/home/ravi/AGENTS.md`;
use the pipeline's deploy/gates against the stack fileset and the image digest/tag, never
`docker compose up`/manual build. The list below is the preflight/verification contract the
pipeline deploy must satisfy — not a manual deploy procedure. Manual intervention is only an
explicit operator-authorized exception and must be recorded. The hub self-deploy path is
`hub-deploy.sh` (gate, snapshot, rollback). The media-stack side is opt-in: `ANIME=1` renders
the anime additions (topics, producer route, done hook, executor env), and `ANIME=0` must render
a byte-identical compose to the pre-anime state; the pipeline gate must verify that diff before
applying anything to prod.

1. **Back up** the prod hub DB, `events.json`, and Transmission settings before the deploy.
   This stack never reads or writes `/opt/stacks/plex`.
2. **Secrets:** set a prod-only `HUB_SUBSCRIBER_SECRET` in the stack `.env` and the same value
   in the prod `events.json`. Never reuse `sandbox-secret`.
3. **Ports:** the api needs a free host port (8481 by default). Keep it on loopback and let
   nginx (32560/32561) proxy if the UI must be reachable. Do not expose the Transmission RPC
   without credentials.
4. **Paths:** point `LIBRARY_PATH` at the prod anime root
   (`/mnt/hdd/animes`, the tree Plex mounts as `/animes`) and `DOWNLOADS_PATH` at the prod
   download root. Do not point them at the sandbox trees; the importer trusts those roots and
   will copy across whatever it finds there.
5. **Executor:** the pipeline builds/deploys the executor image; confirm `transmission-add` is
   listed and the executor network is the real prod network name.
6. **Verify after deploy:** `/health` (`status=ok`, `db=ok`, `hub=ok`, `version` equal to the
   deployed release), `/config`, and a functional route/import; cut over one series first and
   confirm the library path, sha256, `media.imported` delivery and queue row before stopping
   monitoring that series in Sonarr. Sonarr stays for non-anime.
7. **Rollback:** the pipeline rolls back the service to the previous digest/tag and re-checks
   health. If reverting the stack feature is required, set `ANIME=0` through the authorized
   stack pipeline/exception and re-enable the affected Sonarr series; imports are additive and
   library files are not deleted by a rollback.
8. **Never run the sandbox scripts against prod:** they are hard-wired to the
   `anideck-sandbox` project, its ports and its storage paths.

## 12. Reference

| Item | Value |
|---|---|
| compose file | `infra/sandbox/docker-compose.yml` (project `anideck-sandbox`, network `anideck-sandbox-net`) |
| topology | `infra/sandbox/events.json` (15 topics, 2 producers, 9 subscribers, 3 activities) |
| hub image | `ghcr.io/ravileal/event-hub:1.13.1` in `.env` (carries `interval_seconds`: 3 s progress tick, 60 s watchdog) |
| api image | `anideck-api:local` (sandbox dev/test only, `docker compose build api`; prod deploy by hub pipeline) |
| executor image | `hub-executor:local` (`scripts/sandbox-executor.sh build`) |
| hub DB | `infra/sandbox/data/hub/event-hub.db` |
| api DB | `infra/sandbox/data/api/anideck.db` |
| downloads / library | `/mnt/hdd/anime-tracker-sandbox/{downloads,animes}` |
| E2E gate | `scripts/e2e-sandbox.sh` — `E2E: PASS` / `E2E: FAIL <step>` |
| gate | `node scripts/gate.sh` — `GATE: PASS` / `GATE: FAIL <step>` |
| web dev port | 8480 (Vite only; no web service in the stack) |

`shellcheck` is not installed on this box and installing it needs sudo, which this project
does not use. The Transmission hook is validated with `sh -n` (POSIX) and the plain bash
scripts with `bash -n`. The three sh/Node polyglots (`gate.sh`, `probe-indexers.sh`,
`probe-anilist.sh`) intentionally do not pass `bash -n`: their Node comment block is not shell
syntax; they are exercised through their real entry points (`node scripts/gate.sh`,
`bash scripts/probe-indexers.sh`).
