# Runbook — anime-tracker sandbox stack

How to boot, verify, reset and troubleshoot the isolated sandbox (`infra/sandbox`,
task T0.2). Everything here is measured output from this box (CachyOS, Docker 29.7.2,
Compose v5.5.0), not illustration.

The stack is three real services — the event hub `ghcr.io/ravileal/event-hub:1.3.1`
(the same release prod runs), `lscr.io/linuxserver/transmission` and the Nest api — on
their own ports, their own network and their own state. There is **no `web` service**:
the api is the single HTTP ingress and serves the built web bundle itself (§2.5).

**Rules this stack respects**

- No host service, no daemon, no package install, no sudo: everything is in compose.
- Prod is never touched: 32560/32561 (nginx), 32400 (plex), 8989 (sonarr),
  9091 (prod transmission), 8095 (prod hub), `/opt/stacks/plex`.
- State lives in `infra/sandbox/data` (hub DB, transmission config) and
  `/mnt/hdd_storage/anime-tracker-sandbox` (downloads, library).
- Every script is idempotent and resolves its own directory, so it runs from any cwd.

---

## 1. Boot

```bash
cd ~/projects/anime-tracker
bash scripts/sandbox-up.sh
```

Expected (first run creates `.env` and seeds the transmission settings):

```
[sandbox-up] created /home/ravi/projects/anime-tracker/infra/sandbox/.env from .env.example
[sandbox-up] seeded data/transmission/settings.json from transmission/settings.template.json
[sandbox-up] docker compose up -d
 Container anime-sandbox-hub Started
 Container anime-sandbox-hub Waiting
 Container anime-sandbox-hub Healthy
 Container anime-sandbox-transmission Started
[sandbox-up] waiting for hub health on http://127.0.0.1:8495/health
[sandbox-up] hub healthy with 10 topics
[sandbox-up] stack is up:
  hub           http://127.0.0.1:8495          (health, /topics, /deliveries)
  transmission  http://127.0.0.1:8491  (RPC, no auth, localhost only)
  api           http://127.0.0.1:8481           (/health, /config, /api/v1/*, and the web bundle at /)
  web           -                                (single ingress: served by the api; 8480 is reserved for Vite dev)
  downloads     /mnt/hdd_storage/anime-tracker-sandbox/downloads
  library       /mnt/hdd_storage/anime-tracker-sandbox/animes
  hub db        /home/ravi/projects/anime-tracker/infra/sandbox/data/hub/event-hub.db
```

Second and later runs print the same block minus the two "created"/"seeded" lines: the
`.env` and the live `settings.json` are kept.

## 2. Verify

### 2.1 The compose file is valid

```bash
docker compose -f infra/sandbox/docker-compose.yml config -q; echo "exit=$?"
# exit=0
```

### 2.2 One-screen status

```bash
bash scripts/sandbox-status.sh
```

Expected:

```
== services ==
NAMES                        STATUS                    PORTS
anime-sandbox-transmission   Up 28 seconds (healthy)   51413/tcp, 51413/udp, 127.0.0.1:8491->9091/tcp
anime-sandbox-hub            Up 33 seconds (healthy)   127.0.0.1:8495->8095/tcp

== hub http://127.0.0.1:8495 ==
health: {"ok":true,"version":"1.3.1"}
topics: 10
  - download.completed: anime-tracker-api (webhook)
  - download.queued: transmission-add (command)
  - episode.grabbed: -
  - file.removed: -
  - file.renamed: -
  - media.added: -
  - media.imported: -
  - series.removed: -
  - subtitle.status: -
  - unclassified: -

== hub db ==
/home/ravi/projects/anime-tracker/infra/sandbox/data/hub/event-hub.db (…)

== listening sandbox ports ==
LISTEN 0      4096       127.0.0.1:8491       0.0.0.0:*
LISTEN 0      4096       127.0.0.1:8495       0.0.0.0:*
```

It exits 1 when the hub does not answer, so it doubles as a gate.

### 2.3 Health and topics by hand

```bash
curl -fsS http://127.0.0.1:8495/health
# {"ok":true,"version":"1.3.1"}

curl -s http://127.0.0.1:8495/topics | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))'
# 10

curl -s http://127.0.0.1:8495/metrics
# {"attempts_total":0,"deliveries":{},"events_total":3,"proxied":{},"proxied_total":0,"subscribers":2,"topics":10}
# (events_total grows with every ingested event; on a fresh DB it is 0)
```

### 2.4 Ports: only the sandbox listens, prod is untouched

```bash
ss -ltnp | grep -E ':(8480|8481|8491|8495)\b'
# LISTEN 0      4096       127.0.0.1:8491       0.0.0.0:*
# LISTEN 0      4096       127.0.0.1:8495       0.0.0.0:*

docker ps --format '{{.Names}}' | grep -E '^(plex|sonarr|transmission|nginx|hub)$'
# hub
# nginx
# plex
# sonarr
# transmission
```

8481 is the api and answers once the `api` service is up; 8480 stays closed on purpose —
it is only the Vite dev port (`pnpm --filter @ravileal/anime-tracker-web dev`), never a
second server in the stack.
`ss -ltnp` shows no process name for the sandbox rows because the sockets are owned by
dockerd's proxy, same as every other published container port on this box.

### 2.5 The api: single ingress, `/health`, `/config`

**Decision (task T1.3): the api serves the web bundle.** One process owns every port the
browser talks to — `/api/v1/*`, `/health`, `/config`, and the SPA at `/` — because a second
server (nginx or another node) would have to duplicate the bundle mount, the fallback rules
and the port. The plan's `web` port 8480 therefore stays *reserved for the Vite dev server*
during frontend work; the sandbox and `docker-compose.yml` run the api only. The image bakes
the Vite output in at `/web` (`WEB_DIST=/web`), and `apps/web/Dockerfile` exists solely to
produce that bundle image on its own.

```bash
# from the repo root — the api is published on 127.0.0.1:8481
docker compose -f infra/sandbox/docker-compose.yml up -d api
curl -fsS http://127.0.0.1:8481/health | python3 -m json.tool
```
```json
{"status": "ok", "db": "ok", "hub": "ok", "version": "0.0.0"}
```

`/health` is always 200: it reports `db` (`select 1`, 1 s budget) and `hub`
(`GET ${HUB_URL}/health`, 1.5 s budget) as `ok`/`down`, probed concurrently, so a hub that
accepts the connection and never replies still answers in under 3 s instead of hanging. The
container healthcheck asks the same route, so a wedged hub does not mark the api unhealthy.

```bash
curl -fsS http://127.0.0.1:8481/config | python3 -m json.tool
```
```json
{
  "libraryPath": "/animes",
  "downloadsPath": "/downloads",
  "hubUrl": "http://hub:8095",
  "importMode": "copy",
  "version": "0.0.0",
  "indexers": ["nyaa", "tokyotosho"]
}
```

That is the whole non-secret subset of `docs/contracts.md`; `HUB_SUBSCRIBER_SECRET` and the
database path are never in it.

```bash
curl -sI http://127.0.0.1:8481/ | head -3      # 200 text/html — the SPA shell
curl -s  http://127.0.0.1:8481/library/42     # 200 text/html — SPA fallback (no dot in the last segment)
curl -s  http://127.0.0.1:8481/assets/nope.js  # 404 — a missing asset keeps its 404
```

With `WEB_DIST` pointing at a directory that has no build (a fresh checkout, or a container
built without the web stage) the api keeps working and only the SPA degrades:

```bash
curl -s http://127.0.0.1:8481/ ; echo
# {"error":"web_build_missing"}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8481/health
# 200
```

The api speaks `/api/v1/*` from phase P2 on; it runs **without** a global prefix because Nest
applies a prefix to middleware paths too and the bundle must live at `/`. Feature controllers
therefore declare their own `api/v1` segment (see `apps/api/src/main.ts`).

## 3. Verify the `download.completed` loop

This is the acceptance path of §5: a finished torrent must reach the hub through the
transmission producer route. The torrent is built **inside** the sandbox container from
a 1 MB local file, so no external network or tracker is involved; adding it with the
data already in place makes Transmission verify it to 100%, and that transition fires
the same `script-torrent-done` hook a real download would.

```bash
cd ~/projects/anime-tracker
STAMP=$(date +%s)
docker exec -e STAMP="$STAMP" anime-sandbox-transmission sh -c '
  set -e
  dir="/downloads/anime/fixture-$STAMP"
  torrent="/tmp/fixture-$STAMP.torrent"
  mkdir -p "$dir"
  dd if=/dev/urandom of="$dir/AnimeTracker Fixture S01E01.bin" bs=1024 count=1024 status=none
  transmission-create -o "$torrent" "$dir"
  transmission-remote 127.0.0.1:9091 -a "$torrent" -w /downloads/anime
'
```

The timestamp keeps every run a fresh torrent — a second add of the same torrent only
prints `duplicate torrent` and fires no new event.

Expected:

```
WARNING: no trackers specified
Creating torrent "/tmp/fixture-1793329881.torrent"
1 file, 1.05 MB
64 pieces, 16 KiB each
 done!
127.0.0.1:9091/transmission/rpc/ returned a successful response
```

Then the hook (one log line per finished torrent, `$STAMP` is whatever your run used):

```bash
sleep 5
docker logs anime-sandbox-transmission 2>&1 | grep on-torrent-done | tail -1
# on-torrent-done: hash=6bfd69fa141f6e80a8647f8f06d5b8620ecef1c7 name=fixture-1793329881 http=202
```

And the event as stored by the hub:

```bash
sqlite3 -line infra/sandbox/data/hub/event-hub.db \
  "select e.id, t.name as topic, e.payload from events e join topics t on t.id=e.topic_id order by e.id desc limit 1;"
```

```
id: 3
topic: download.completed
payload: {"dir":"/downloads/anime","download_id":"","event":"torrent-done",
          "info_hash":"6bfd69fa141f6e80a8647f8f06d5b8620ecef1c7","name":"fixture-1793329881",
          "raw":{"dir":"/downloads/anime","event":"torrent-done","hash":"6bfd69fa…","name":"fixture-1793329881"},
          "source":"transmission"}
```

Read in plain terms: `POST /ingest?origem=transmission` was routed by `/event` =
`torrent-done` to the topic `download.completed`, and the producer field map renamed
`hash → info_hash`, adding `source` and `raw`. `download_id` is empty because the hook
does not know the app's queue id — the importer (P6) matches on `info_hash`; T5.1 can
extend the payload with a `download_id` once the queue knows it.

`http=202` is the hub's accepted status. A `http=404` would mean the topic does not
exist, `http=000`/`curl-error` would mean the hub was unreachable — both are logged
verbatim in the transmission log instead of being swallowed.

Since T6.2 the hub also delivers `download.completed` to the api webhook
(`infra/sandbox/events.json`). The sandbox uses the literal secret `sandbox-secret`
because event-hub 1.3.1 does not interpolate environment variables; `infra/sandbox/.env`
sets the same value. **Prod uses its own secret through `.env`** — never reuse the
sandbox literal there.

Cleanup of the fixtures (only if you do not want to keep them; this keeps the hub
events, it only drops the torrents and their data):

```bash
docker exec anime-sandbox-transmission sh -c 'transmission-remote 127.0.0.1:9091 -t all -r'
rm -rf /mnt/hdd_storage/anime-tracker-sandbox/downloads/anime/fixture*
```

## 4. End-to-end proof (T8.1)

`scripts/e2e-sandbox.sh` is the acceptance gate for the whole pipeline. It boots or validates
the stack and walks one real release through every hop — series + release row, `POST
/api/v1/queue`, the hub, `transmission-add`, Transmission, the torrent-done hook, the api
importer, the library file, `media.imported` and the web bundle — asserting each one. It is
read-mostly: it only touches the sandbox fixture (one torrent, its download file and the
queue rows it creates).

```bash
cd ~/projects/anime-tracker
bash scripts/e2e-sandbox.sh          # first proof; removes the fixture at the end (library kept)
bash scripts/e2e-sandbox.sh          # second run: idempotent, no duplicate torrent or import
bash scripts/e2e-sandbox.sh --reset  # from a wiped sandbox (data, downloads and library)
```

Expected (real output, second run):

```
ok: ports (hub 8495, transmission 8491, api 8481 listening; compose healthy)
ok: hub (/health 200, /topics has download.queued + download.completed)
ok: executor (hub-executor:local lists transmission-add)
ok: fixture (64 KiB torrent 433f420bb21601ae357c3add65d937f8fbdfcac1, tracker http://127.0.0.1:8491/announce)
ok: seed (series 1 "Yagate Kimi ni Naru", release 1 guid e2e:t8.1:fixture)
ok: queue (202 queue item 47a3dce8-26ad-4e03-b7a8-ae3c2646fdf6, transmission-add delivered event 14, torrent 433f420bb21601ae357c3add65d937f8fbdfcac1 present)
ok: completion (torrent 100%, done hook stored download.completed event 16)
ok: import (queue 47a3dce8-26ad-4e03-b7a8-ae3c2646fdf6 imported, /mnt/hdd_storage/anime-tracker-sandbox/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E01 - Episode 1.mkv sha256 de2f256064a0…, media.imported event 17 accepted)
ok: web (GET / 200 with the app shell, /library 200, library payload contains "Yagate Kimi ni Naru")
[e2e] cleaned the fixture torrent and its download file (library kept)
E2E: PASS
```

The steps are the plan's §8 T8.1 list, in order:

1. the three sandbox ports listen and `docker compose ps` reports every service healthy;
2. hub `/health` is 200 and `/topics` carries `download.queued` + `download.completed`;
3. `hub-executor:local` exists and its runner lists `transmission-add`;
4. a deterministic 64 KiB file is turned into a local torrent (`transmission-create`, tracker
   `http://127.0.0.1:8491/announce`) inside `/downloads/anime`;
5. the series is created through `POST /api/v1/series` with a real AniList id (101573,
   *Yagate Kimi ni Naru*; a 409 means it was already tracked) and the release row is seeded
   through the sqlite CLI, keyed by its guid so a second run updates instead of duplicating;
6. `POST /api/v1/queue` answers 202, the hub records the `transmission-add` delivery as
   delivered / exit 0 for that event, and `torrent-get` finds the infohash;
7. the torrent reaches 100% and the hook stores `download.completed` in the hub;
8. the api imports the file at the §7 path, its sha256 matches the source, the queue row is
   `imported`, the api webhook delivery for the completion is 200 and `media.imported` is on
   the hub;
9. `GET /` returns the app shell, `/library` answers the SPA and `/api/v1/series` carries the
   series row.

Why the completion is "real" without a peer: the hub's `transmission-add` first adds the
magnet (title = infohash, no metainfo). The script then re-adds the same infohash as a
`.torrent` over the data already in `/downloads/anime`; Transmission verifies it to 100% and
fires `script-torrent-done`, which POSTs to the hub exactly like a network completion would.
No external tracker or peer is involved, and the hook is the same one prod runs.

Flags and overrides: `--keep` leaves the fixture torrent and download file for inspection,
`--clean` (default) removes them at the end and never touches the library, `--reset` wipes
`sandbox/data`, the downloads and the library before booting. `SANDBOX_DIR` and the
`sandbox/.env` values (`HUB_PORT`, `API_PORT`, `TRANSMISSION_RPC_PORT`, the storage paths,
`HUB_EXECUTOR_IMAGE`) are honoured, so the script also works from a relocated sandbox.

The api image is built by `docker compose build api` (its recipe is inline in the compose file,
see the comment there): the api imports the workspace packages, so the recipe compiles
`packages/{domain,indexers,event-hub}` before the api with the repo root as `rootDir`. Use that
command after changing api code; `docker build -f apps/api/Dockerfile .` still hits the
pre-existing TS6059 rootDir error.

## 5. Stop

```bash
bash scripts/sandbox-down.sh
```

Expected:

```
[sandbox-down] docker compose down (state preserved)
 Container anime-sandbox-hub Stopping
 Container anime-sandbox-hub Stopped
 Container anime-sandbox-hub Removing
 Container anime-sandbox-hub Removed
 Network anime-sandbox-net Removing
 Network anime-sandbox-net Removed
[sandbox-down] containers:
[sandbox-down] kept: /home/ravi/projects/anime-tracker/infra/sandbox/data and /mnt/hdd_storage/anime-tracker-sandbox
```

`down` never passes `-v`: the hub DB, the transmission config (with its torrent state
and resume data) and the downloaded files all survive. `bash scripts/sandbox-up.sh`
afterwards brings the exact same state back — verified twice, both times ending with
`hub healthy with 10 topics`. A torrent that was already complete does **not** fire the
done hook again on reboot (Transmission only fires it on the transition to complete),
so the hub does not accumulate duplicate events.

## 6. Reset

The simplest full reset is the E2E script's own flag — it stops the stack, wipes the state
(including the root-owned hub files, which a plain `rm -rf` cannot remove as this user) and
boots clean:

```bash
bash scripts/e2e-sandbox.sh --reset   # data/, downloads/ and library/ wiped, then E2E: PASS
```

The same reset by hand — hub DB, transmission config **and** downloaded/library files. The
hub writes as root, so the wipe goes through a container; `rm -rf infra/sandbox/data` as the
host user fails with `Permission denied` on `data/hub/backups`:

```bash
bash scripts/sandbox-down.sh
docker run --rm -v "$PWD/infra/sandbox/data:/d" node:26-slim sh -c 'find /d -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
rm -rf /mnt/hdd_storage/anime-tracker-sandbox/downloads /mnt/hdd_storage/anime-tracker-sandbox/animes
bash scripts/sandbox-up.sh   # recreates everything from events.json + settings.template.json
```

Hub DB only (keeps the torrents, so Transmission re-verifies them on boot):

```bash
bash scripts/sandbox-down.sh
docker run --rm -v "$PWD/infra/sandbox/data/hub:/d" node:26-slim sh -c 'find /d -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
bash scripts/sandbox-up.sh
```

Transmission config only (torrents and resume data are lost; files on disk are kept):

```bash
bash scripts/sandbox-down.sh
docker run --rm -v "$PWD/infra/sandbox/data/transmission:/d" node:26-slim sh -c 'find /d -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
bash scripts/sandbox-up.sh
```

After any reset, `/topics` must be back to 10 — the hub provisions the topology from
`events.json` on boot, so an empty DB is not an empty hub.

## 7. Troubleshooting

| Symptom | Cause | What to do |
|---|---|---|
| `hub did not become healthy within 90s` | hub exited at boot, usually an invalid `events.json` | `docker compose -f infra/sandbox/docker-compose.yml --env-file infra/sandbox/.env logs hub` — a topic cited in a route but missing from `topics` aborts startup with `topics citados ... ausentes of secao topics` |
| `Bind for 127.0.0.1:8495 failed: port is already allocated` | something else grabbed the port | `ss -ltnp \| grep :8495`, then change `HUB_PORT` (or `TRANSMISSION_RPC_PORT`) in `infra/sandbox/.env` and re-run `sandbox-up.sh` |
| `/topics` returns fewer than 10 | stale DB from an older `events.json` with the hub started without `--config` | the compose command always passes `--config`, so just restart: `sandbox-down.sh && sandbox-up.sh`; if it persists, reset `data/hub` |
| Transmission marked `unhealthy` | RPC not answering yet (first boot copies defaults and starts the daemon) | wait one interval; if it stays red: `docker logs anime-sandbox-transmission`, then check `data/transmission/settings.json` is valid JSON |
| Torrent stuck at `0%` with no peers | torrent has no tracker and LPD/DHT found nobody (normal for a trackerless local fixture) | use the §3 recipe (data already on disk → verify to 100%), or add a real tracker |
| `on-torrent-done: … http=404` | hub has no `download.completed` topic | `curl -s http://127.0.0.1:8495/topics`, fix `events.json`, restart |
| `on-torrent-done: … http=curl-error` | hub unreachable from the transmission container | `docker exec anime-sandbox-transmission curl -sS http://hub:8095/health` — must return the hub JSON; check both containers are on `anime-sandbox-net` |
| Downloads fail with `Permission denied` | `/mnt/hdd_storage` is NTFS `uid=1000,gid=1000`; the daemon runs as `PUID/PGID` | keep `PUID=1000`/`PGID=1000` in `.env` |
| `E2E: FAIL ports` / `FAIL hub` | the stack is not up or a sandbox port moved | `bash scripts/sandbox-up.sh`, then `ss -ltnp \| grep -E ':(8481\|8491\|8495)'` and `curl -s http://127.0.0.1:8495/topics` |
| `E2E: FAIL executor` | `hub-executor:local` is missing or has no `transmission-add` | `bash scripts/sandbox-executor.sh` (media-stack T5.1 builds and lists it) |
| `E2E: FAIL queue` | the hub did not deliver `download.queued` with exit 0 | `curl -s 'http://127.0.0.1:8495/deliveries?topic=download.queued'` and `docker logs anime-sandbox-hub` — a failed attempt carries the `transmission-add` output |
| `E2E: FAIL completion` | the torrent did not reach 100% or the done hook did not POST | `docker exec anime-sandbox-transmission transmission-remote 127.0.0.1:9091 -l`, then `docker logs anime-sandbox-transmission \| grep on-torrent-done` |
| `E2E: FAIL import` | the api rejected the completion | `curl -s 'http://127.0.0.1:8481/api/v1/queue?state=failed'` — `lastError` carries the importer code (`target_exists`, `no_video_files`, …) |
| `deliveries` stuck for `transmission-add` | the executor image is not the media-stack one, or the sandbox network name changed | rebuild it (`bash scripts/sandbox-executor.sh`) and keep `HUB_EXECUTOR_NETWORK=anime-sandbox-net` in `.env` |

Useful one-liners:

```bash
docker compose -f infra/sandbox/docker-compose.yml ps
docker compose -f infra/sandbox/docker-compose.yml logs -f --tail 50 hub
curl -s 'http://127.0.0.1:8495/deliveries?limite=5' | python3 -m json.tool
sqlite3 -header -column infra/sandbox/data/hub/event-hub.db \
  "select e.id, t.name, e.received_em from events e join topics t on t.id=e.topic_id order by e.id desc limit 10;"
docker exec anime-sandbox-transmission transmission-remote 127.0.0.1:9091 -l
docker exec anime-sandbox-transmission transmission-remote 127.0.0.1:9091 -si
```

## 8. Reference

| Item | Value |
|---|---|
| compose file | `infra/sandbox/docker-compose.yml` (project `anime-sandbox`, network `anime-sandbox-net`) |
| topology | `infra/sandbox/events.json` (10 topics, 2 producers, 2 subscribers) |
| transmission template | `infra/sandbox/transmission/settings.template.json` → `data/transmission/settings.json` |
| done hook | `infra/sandbox/transmission/on-torrent-done.sh` → `/config/on-torrent-done.sh` (`:ro`) |
| hub DB | `infra/sandbox/data/hub/event-hub.db` |
| env overrides | `infra/sandbox/.env` (created from `.env.example`; `.env` and `data/` are git-ignored) |
| downloads / library | `/mnt/hdd_storage/anime-tracker-sandbox/{downloads,animes}` |
| hub image | `ghcr.io/ravileal/event-hub:1.3.1` |
| api image | `anime-tracker-api:local` (`docker compose build api`, inline recipe in the compose file), container `anime-sandbox-api`, state in `infra/sandbox/data/api` |
| E2E gate | `scripts/e2e-sandbox.sh` (§4) — `E2E: PASS` / `E2E: FAIL <step>` |
| web port 8480 | reserved for the Vite dev server; no web service in the stack (single ingress, §2.5) |

The transmission hook is a shell script, not a service: it is run once per finished
torrent by the daemon, logs a single line, and always exits 0.

`shellcheck` is not installed on this box and installing it needs sudo, which this
project does not use; the hook is validated with `sh -n` (POSIX) and the other scripts
with `bash -n`.
