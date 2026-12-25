# Sandbox stack (task T0.2)

An isolated, bootable copy of the AniDeck runtime for development and tests: the **real**
event hub (`ghcr.io/ravileal/event-hub:1.13.1`), Transmission, Jellyfin/Plex library consumers,
the liveplay player, the stateless translation executor and the Nest api, on ports and paths
that touch nothing else on this box. There is no separate `web` service: the api serves the
built bundle as the single HTTP ingress.

This sandbox is dev/test only, never the deploy path. Production deploy and publish go
through the hub pipeline; the central rule is in `/home/ravi/AGENTS.md`
(`## Deploy e publicação (ban global)`), with explicit operator authorization and the hub
self-deploy (`hub-deploy.sh`) as the only documented exceptions. Everything below runs inside
compose: no host daemon, package or service is installed, and nothing requires sudo.

Full operational instructions (boot, verify, reset, troubleshooting) live in
[`docs/runbook.md`](../../docs/runbook.md).

## Ports

| Service | Host | Container | Notes |
|---|---|---|---|
| hub | `127.0.0.1:8495` | 8095 | `/health`, `/topics`, `/deliveries`, `/ingest?origem=` |
| transmission | `127.0.0.1:8491` | 9091 | RPC, no credentials → localhost only |
| api | `127.0.0.1:8481` | 8481 | Nest api + single HTTP ingress (`/health`, `/config`, `/api/v1/*`, SPA at `/`) |
| jellyfin | `127.0.0.1:8496` | 8096 | library consumer; `JELLYFIN_PORT`, never 8096 on the host (prod owns it) |
| plex | `0.0.0.0:8497` | 32400 | library consumer; `PLEX_PORT` |
| player | `0.0.0.0:8498` | 8080 | liveplay: plays a torrent while it downloads; token-gated (`X-Player-Token` / `?token=`) |
| translator | not published | 8080 | stateless translation executor (`POST /jobs`, `POST /cues`, `GET /health`); en→pt-BR inside the library file, driven by the AniDeck control plane |
| web | `127.0.0.1:8480` | 8480 | Vite dev only; no web service in the stack |

Prod ports are off limits and never used here: 32560/32561 (nginx), 32400 (plex),
8989 (sonarr), 9091 (prod transmission), 8095 (prod hub).

## Storage

| What | Where |
|---|---|
| hub DB + backups | `infra/sandbox/data/hub/` (git-ignored) |
| transmission config | `infra/sandbox/data/transmission/` (git-ignored) |
| jellyfin config/db | `infra/sandbox/data/jellyfin/` (git-ignored) |
| player HLS scratch | named volume `anideck-sandbox-player-hls` → `/tmp/hls` (disposable: `docker volume rm`) |
| static ffmpeg/ffprobe | named volume `anideck-sandbox-ffmpeg-bin` → `/opt/ffmpeg` (populated by the `ffmpeg-tools` one-shot from the translator image; read-only in the player) |
| downloads | `/mnt/hdd/anime-tracker-sandbox/downloads` → `/downloads` in the container, `download-dir = /downloads/anime` |
| library | `/mnt/hdd/anime-tracker-sandbox/animes` → `/animes` |

`rm -rf infra/sandbox/data` returns the stack to a virgin state (the mounted
download/library trees are removed separately — see the runbook).

### In-place downloads (`ANIME_INPLACE`, default `1`)

Torrents are written straight into the series folder (`/animes/<Series>/`) and the import only
records the file where it already is — no copy, no rename, no `Season 01` folder. The destination
travels as the optional `dir` of `download.queued`. `ANIME_INPLACE=0` restores the old flow
(download under `/downloads/anime`, then copy/hardlink into `/animes`); Jellyfin and Plex still
rescan on `media.imported` either way.

## Player (liveplay)

`player` is the sandbox copy of prod's liveplay: it reads the **same** Transmission over the
sandbox network, remuxes the *partial* file into fMP4/HLS and serves the segments, so an episode
plays while it is still downloading. Two consequences, both handled by `scripts/sandbox-up.sh`:
Transmission runs with `incomplete-dir-enabled=false` (the in-flight bytes stay in the torrent's
own `download-dir`, not in a `/downloads/incomplete` the player does not mount) and
`rename-partial-files=false` (the partial keeps the final name instead of `<name>.part`) — the same
pair the media-stack `setup.sh` applies when `PLAYER=1`.

The image is a **published release**, not a build of the checkout: the service resolves as
`${PLAYER_IMAGE:-ghcr.io/ravileal/liveplay}:${PLAYER_VERSION:-v0.6.20}` and the same tag is handed
to the container as `PLAYER_VERSION`, so `GET /api/health` names the release that is running
(`{"ok":true,"version":"v0.6.20","contract":1}`). The published image carries no ffmpeg; the
`ffmpeg-tools` one-shot copies the translator image's static `ffmpeg`/`ffprobe` into the shared
`ffmpeg-bin` volume, and the player mounts it read-only at `/opt/ffmpeg` (`FFMPEG_BIN`,
`FFPROBE_BIN`). Upgrading, pinning and checking:

```bash
PLAYER_VERSION=v0.6.20 docker compose --env-file .env up -d player   # sandbox dev/test only; sobe a versão X.Y.Z
bash scripts/check-player-contract.sh                                # player contract ok: v0.6.20 (contract 1)
```

Those two commands are sandbox dev/test only; production player upgrades deploy through
the hub pipeline.

`scripts/check-player-contract.sh` fails when the answer is older than `PLAYER_CONTRACT_MIN`
(default `1`, the contract revision this repo drives) or carries no `version`; when nothing answers
at `PLAYER_URL` it exits 2, which `scripts/gate.sh` treats as a warning (`PLAYER_CONTRACT_STRICT=1`
enforces it). Compiling from the checkout is still possible and is opt-in:
`PLAYER_FROM_SOURCE=1 bash scripts/sandbox-up.sh` adds `docker-compose.player.source.yml`, which
builds `PLAYER_BUILD_CONTEXT` and tags the result `liveplay:source` — a local build never shadows a
published tag, and `docker-compose.yml` alone never looks at the source tree.

The player is token-gated: `scripts/sandbox-up.sh` generates `PLAYER_TOKEN` (48 hex chars) into
`.env` on the first run and never prints it; compose hands the same value to the api, which sends
it as `X-Player-Token` and appends it as `?token=` in the URL the web receives — so the browser
never holds the secret. Live subtitle translation is `TRANSLATOR_MODE=http`: the player posts the
cues to AniDeck (`POST /api/v1/translator/cues`, `PLAYER_TRANSLATOR_URL`), which forwards them to
the `translator` executor with priority over batch work; the player does not load the Argos model
itself. The api answers `503 player_disabled` only when `PLAYER_ENABLED=0`; with the player enabled
but not yet up the playback route answers `502`, never a boot-blocking `depends_on`.

## Event topology (`events.json`)

Fifteen topics, reconciled into the hub DB on every boot (`--config-prune`, so a subscriber
removed from the file is retired instead of retried forever):

`episode.grabbed`, `file.removed`, `file.renamed`, `media.added`, `media.imported`,
`series.removed`, `subtitle.status`, `unclassified` (the prod set) plus
**`download.queued`**, **`download.completed`**, **`download.progress`**,
**`download.progress.tick`**, **`torrent.watchdog.tick`** and **`airing.scan`**.

Producers:

- `sonarr` — copied verbatim from prod (`/eventType` selector, the six routes and the
  field map), so the Sonarr-shaped payloads the app will publish keep their meaning.
- `transmission` — plan §5 verbatim: selector `/event`, route `torrent-done →
  download.completed`, fields `event`, `info_hash`, `name`, `dir`, `download_id`.

Subscribers: nine. `transmission-add` on `download.queued` — `kind: command`,
`command: /scripts/transmission-add.sh`, `timeout_ms: 120000`. It is delivered by the
hub's disposable executor container, exactly like prod's `prioritize-episodes`; the
script itself is built by media-stack T5.1, not here. `transmission-remove` on
`file.removed` — `kind: command`, the media-stack command that reacts to a deleted episode
file by `torrent_action`: `keep` deselects just that file and leaves the pack running,
`remove` drops the torrent (`delete-local-data: false`, so the library copy is never
touched); a payload without `info_hash`, like Sonarr's `EpisodeFileDelete`, is a no-op and
exits 0.
`anideck-api` on
`download.completed` — `kind: webhook` to
`http://api:8481/api/v1/events/download.completed`, with the sandbox-only secret
`sandbox-secret` (the hub does not interpolate env; prod uses its own secret via `.env`).
`jellyfin-refresh` and `plex-refresh` on `media.imported` — `kind: command`, the same commands prod
runs, which call the media servers' library refresh; `jellyfin-refresh` needs `JELLYFIN_URL` and
`JELLYFIN_API_KEY` both in the hub and in the `--executor-env` list, which is exactly how the
compose passes them. Translation is **not** a subscriber here: the api importer enqueues a
`translation_jobs` row and the translation control plane drives the stateless `translator`
executor (`POST /jobs`), which reports back to the api callback; AniDeck publishes
`subtitle.status` (`source:"anideck"`), so that topic has no hub subscriber.
`anideck-watchdog` on `torrent.watchdog.tick` — `kind: webhook` to the api.
`anideck-airing` on `airing.scan` — `kind: webhook` to the api.
`anime-download-progress` on `download.progress.tick` — `kind: command`,
the media-stack sampler: the activity `download-progress-tick` publishes the tick every 3 s and
the command reads the client and republishes a snapshot on `download.progress`, but **only while
that topic has a consumer** (a declared subscriber there or a live SSE connection), so an idle
sandbox pays one container per 3 s and nothing else.

`interval_seconds` (the 3 s tick and the 60 s watchdog) ships in the released
`ghcr.io/ravileal/event-hub:1.13.1` that `.env.example` pins; older tags such as `1.4.0` reject
`interval_seconds` at boot.

Deliberate difference from prod: prod's Sonarr-coupled command subscribers
(`prioritize-episodes`, `progressive-import`, `license-br`) are **not** copied into the
sandbox. They call Sonarr's API, which this project replaces; in the sandbox they would
only produce failing deliveries against nothing. Topic names, descriptions and the
producer/field shape are the part that must match prod.

## Feedback loop

```
api publishes download.queued ──▶ hub ──▶ transmission-add (executor container) ──▶ Transmission RPC
                                                                                       │
                            hub ◀── POST /ingest?origem=transmission ◀── script-torrent-done
                             │            {event: torrent-done, hash, name, dir}
                             ▼
                     download.completed  ──▶ api webhook (HMAC, phase P4/P6)
```

`transmission/on-torrent-done.sh` is the producer half: POSIX sh, mounted read-only at
`/config/on-torrent-done.sh`, one curl (`--max-time 10`), one log line, always exit 0.

## Notes on the image contract

- the released event-hub parses **CLI flags only** — it does not read `EVENTS_FILE`/`DATA_DIR`
  from the environment. The compose service therefore sets those environment variables
  (the documented contract, visible in `docker inspect`) *and* passes the same values as
  `--config` / `--db` / `--executor-image`. Both sides interpolate the same compose
  variables, so they cannot drift.
- Transmission runs as `PUID/PGID=1000` to match the host user that owns the downloads tree
  on `/mnt/hdd` (ext4); any other uid cannot write it, and downloads + library on the same
  filesystem also allow a `hardlink` import.
- `settings.template.json` is seeded to `data/transmission/settings.json` by
  `scripts/sandbox-up.sh` on the first boot only (the linuxserver image copies its own
  defaults when the file is absent). Ratio/idle-seeding limits are intentionally left at
  Transmission's defaults.

## Scripts

| Script | Does |
|---|---|
| `scripts/sandbox-up.sh` | create `.env` from `.env.example`, generate `PLAYER_TOKEN`, create host dirs, seed transmission settings, disable incomplete-dir/rename-partial for the player, build the translator image when missing, `compose up -d`, wait for `/health`, provision Jellyfin, wait for the library consumers and the player, print ports |
| `scripts/sandbox-jellyfin.sh` | provision the sandbox Jellyfin by API: admin (from `.env`), library `Animes` → `/animes`, API key → `JELLYFIN_API_KEY` in `.env`; `--status` is read-only |
| `scripts/sandbox-translator.sh` | build the translator image from the media-stack checkout (`auto` skips when the tag exists) |
| `scripts/sandbox-down.sh` | `compose down`, state preserved (no `-v`) |
| `scripts/sandbox-status.sh` | per-service state + `/health` + topic list + DB file + listening ports; exits 1 when the hub is down |

All three are `set -euo pipefail`, resolve their own directory through `BASH_SOURCE`,
and are safe to run repeatedly.
