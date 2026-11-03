# anime-tracker — v1 Implementation Plan

> Status: **v1 complete (P0–P8 landed, docs final)**. Task specs in `docs/tasks/`, contracts in
> `docs/contracts.md`, operator docs in `README.md`, `docs/architecture.md` and `docs/runbook.md`.
> Orchestrator: Hermes (planner, gates, merges). Executors: isolated agents on git worktrees,
> one branch per task.

**Goal:** build a self-hosted replacement for Sonarr's anime flow — AniList metadata search → release
search over indexer RSS feeds → download queue published to the event-hub → Transmission consumes it via
the existing `command` subscriber mechanism → finished download comes back through the hub → app imports
into the library with the same naming Sonarr produces today.

**Non-goals for v1:** replacing Sonarr for non-anime; multi-user/auth; quality upgrades/renaming passes;
subtitle translation (the `subtitle.status` topic already exists, wiring it is a later phase); qBittorrent
or other clients; Prowlarr integration.

---

## What landed

v1 is merged on `main` as the P0–P8 task branches; T8.2 is the documentation pass on
`docs/v1`. The pipeline was proven on the sandbox stack, not inferred from tests alone.

| Phase | Landed |
|---|---|
| P0 | pnpm + Nx 22 workspace, eslint/prettier, husky, semantic-release, CI; isolated compose stack (hub 1.3.1 + Transmission + api) with a 10-topic topology, executor wiring and the first runbook. |
| P1 | SQLite schema and repositories (series, episodes, files, releases, queue rows, transition audit, blocklist); pure queue state machine; api skeleton with typed config, `/health`, `/config` and the single-ingress static bundle. |
| P2 | AniList client (30 min cache, 700 ms pacing, rate-limit guard, typed errors) and the tracking endpoints (`GET/POST /series`, detail, PATCH, DELETE, episodes) with episode materialisation and `media.added`/`series.removed`/`file.removed`. |
| P3 | Indexer port + Nyaa/TokyoTosho adapters, RSS reader, release parser, scorer and per-series profile; real-feed probes and a fixture corpus. |
| P4 | `@ravileal/event-hub` Nest module (publisher, HMAC raw-body verifier, subscriber base), the grab endpoint (202/200, idempotent per active release, `download.queued` + `episode.grabbed`), queue list/detail/retry/cancel and the `download.completed` subscriber. |
| P5 | media-stack `transmission-add` command in the disposable executor; Transmission done hook and producer route; sandbox topology wires `download.queued` → command and `download.completed` → api webhook. |
| P6 | Importer core (filename→episode map, flat naming, atomic copy/hardlink, size+sha256 verification) and the real `download.completed` import path with `media.imported` and the infohash blocklist. |
| P7 | React shell + typed client, AniList add dialog and library grid, series detail with release table, live queue page (3 s polling) and browser evidence under `docs/evidence/`. |
| P8 | `scripts/e2e-sandbox.sh` (ports, hub, executor, torrent, queue, import, web) and this documentation pass: architecture, runbook, AGENTS commands, README. |

**Measured at T8.2:** `pnpm -s format:check` clean; `node scripts/gate.sh` → `GATE: PASS`;
`bash scripts/e2e-sandbox.sh` → `E2E: PASS` on a clean and on a warm stack; indexer probe
`PROBE: PASS` (Nyaa 150 merged, TokyoTosho 73); live AniList search returned id 101573 with 13
episodes. The sandbox library ended with the expected
`Yagate Kimi ni Naru - S01E01 - Episode 1.mkv` and the hub with `media.added`,
`download.queued`, `episode.grabbed`, `download.completed` and `media.imported`.

**Known divergences from the plan/contracts (code wins; documented in README §Divergences):**

- `GET /api/v1/series/:id/releases` is not mounted. The adapters/scorer exist and are tested,
  but no search/persist route landed, so the web series screen shows its error state and the
  E2E seeds a release row directly.
- The `downloading` queue state is defined and accepted by the completion subscriber, but no
  producer writes it in v1; the exercised edge is `published → importing`.
- List endpoints have `X-Total-Count` but no `?limit`/`?offset` paging.
- `ReleaseRepository.deleteExpired()` exists; no scheduled TTL sweep calls it.
- `scripts/probe-anilist.sh` predates the api's workspace imports and fails at
  `tsc -p apps/api/tsconfig.json` with TS6059; the api metadata route is the working live probe
  (runbook §4.2).

---

## 1. Measured facts this plan is built on

Everything below was observed on this box today (27–29/10/2026), not assumed.

| # | Fact | Evidence |
|---|------|----------|
| F1 | Nyaa RSS works, returns **75 items/feed** with `nyaa:infoHash`, `nyaa:seeders`, `nyaa:size`, `nyaa:categoryId`, `nyaa:trusted`, `nyaa:remake` | `curl https://nyaa.si/?page=rss&c=1_2&f=0&term=<title>` |
| F2 | Nyaa category `1_2` = English-translated, `1_3` = Non-English-translated. Prod Sonarr's Nyaa indexer has **no explicit categories** (`categories: None` in `sonarr.db`) and the search request it actually issues was measured as `c=1_2&f=0&term=…` | indexer settings in `sonarr.db` + `Req:` line of the Sonarr trace; matches the earlier finding that S01E01/E02 of the tracked series had no PT-BR track |
| F3 | TokyoTosho RSS works, **73 items/feed**, HTML titles only (no infohash in the feed) | `curl https://www.tokyotosho.info/rss.php?filter=1&terms=<title>` |
| F4 | AniDex is behind **DDoS-Guard** (JS challenge, 902-byte page, 0 items) — not usable server-side | `curl https://anidex.info/rss/?q=...` |
| F5 | AnimeTosho feed URL returned an error page (0 items) with the plain UA | `curl https://animetosho.org/feed/?q=...` |
| F6 | SubsPlease API returned `[]` for a known title and its RSS returned **1 item** — endpoint needs research before use | `curl https://subsplease.org/api/?f=search&...` |
| F7 | AniList GraphQL works with no key: `id`, `idMal`, `title.romaji/english/native`, `synonyms`, `format`, `seasonYear`, `episodes` | `POST https://graphql.anilist.co` |
| F8 | event-hub client `@ravileal/event-hub@1.3.1` is published on npm; API = `publishEvent`, `ingest`, `listTopics`, `createSubscriber`, `verifyDeliverySignature` | `npm view @ravileal/event-hub version` |
| F9 | `@ravileal/ui` is on npm at **0.1.0**, local repo is **0.1.1** (unpublished) | `npm view @ravileal/ui version` |
| F10 | Hub topics today: `episode.grabbed`, `file.removed`, `file.renamed`, `media.added`, `media.imported`, `series.removed`, `subtitle.status`, `unclassified`; subscribers are all `kind: command` (`prioritize-episodes`, `progressive-import`, `license-br`) | `/opt/stacks/plex/hub-data/event-hub.db` |
| F11 | `command` subscribers receive the event as **`EVENT_HUB_EVENT` (JSON env)** and run inside a disposable `hub-executor` container that already receives `TRANSMISSION_URL`, `TRANSMISSION_USER`, `TRANSMISSION_PASS` | `executor/runner.py` + `docker-compose.hub.yml` |
| F12 | The Transmission container has **`/usr/bin/curl`**, and already runs a torrent-done style hook (`script-torrent-done-seeding-filename: /config/on-seed-done.sh`) | `docker exec transmission ...` + `transmission/settings.template.json` |
| F13 | Prod anime library layout is **flat per series, no `Season 01` folder**: `<Root>/<Romaji>/<Romaji> - S01E03 - <Episode Title>.mkv` | `/mnt/hdd_storage/Video/Plex/Anime/Yagate Kimi ni Naru/…` |
| F14 | Two `opencode run --standalone` in parallel against the shared `XDG_DATA_HOME` both exited 0 (`OK1`, `OK2`) on **v2.1.4** — the old "database is locked" failure came from the shared background server, not the DB | parallel probe script, 27/10 |
| F15 | Free ports for the sandbox: 8480, 8481, 8490, 8491, 8495, 48932. `/mnt/hdd_storage` has 227 GB free | `ss -ltnp`, `df -h` |
| F16 | couple-finance template: pnpm workspaces + Nx 22, `targetDefaults` for build/test/typecheck/lint with cache, husky + lint-staged, semantic-release, `.github/workflows/{ci,release}.yml` | `~/Documents/projects/couple-finance/{package.json,nx.json}` |

## 2. Architecture

```
                 ┌──────────────┐        AniList GraphQL (F7)
                 │  web (React) │──┐
                 └──────────────┘  │   ┌───────────────────────────┐
                                   ├──▶│ api (NestJS)              │
                 ┌──────────────┐  │   │  - metadata  (AniList)    │
                 │  Plex/Jellyfin│◀─┘   │  - indexers  (RSS)        │──RSS──▶ nyaa / tokyotosho
                 └──────────────┘      │  - queue     (state machine)│
                        ▲              │  - importer  (file layout) │
                        │              └──────┬───────────────▲────┘
                  library (bind mount)        │ publish       │ webhook (HMAC)
                                              ▼               │
                                       ┌──────────────┐       │
                                       │  event-hub   │───────┘
                                       └──┬────────┬──┘
                        download.queued   │        │  download.completed (POST /ingest?origem=transmission)
                                          ▼        │
                              hub-executor (disposable)
                              command: `transmission-add` ──RPC──▶ Transmission
                                                                       │ script-torrent-done
                                                                       └──▶ hub
```

Key decoupling rules (also the repo's invariants):

1. **No direct app ↔ Transmission link.** The app only knows topic names. The bridge is a `command`
   subscriber (`transmission-add`) — the mechanism that already exists for `prioritize-episodes`
   (F10/F11). No new resident service.
2. **The app is the producer for the Sonarr-shaped topics** (`media.added`, `episode.grabbed`,
   `media.imported`, `file.removed`, `series.removed`) so downstream subscribers keep working unchanged.
3. Everything is `docker-compose`, opt-in, idempotent, wired through `setup.sh`; nothing added to the host.

## 3. Repo layout (Nx + pnpm, template from couple-finance)

```
~/projects/anime-tracker/
  nx.json  pnpm-workspace.yaml  package.json  tsconfig.base.json
  eslint.config.js  .prettierrc  .husky/  .github/workflows/{ci,release}.yml
  apps/
    api/            @ravileal/anime-tracker-api   NestJS 11, knex + better-sqlite3, vitest, supertest
    web/            @ravileal/anime-tracker-web   React 18 + Vite + @ravileal/ui, vitest + RTL
  packages/
    domain/         entities, value objects, state machine (pure, no IO)
    indexers/       adapter port + nyaa.ts / tokyotosho.ts + release parser + scorer
    event-hub/      thin Nest module over @ravileal/event-hub (publish + subscriber controller)
  infra/
    sandbox/docker-compose.yml   hub + transmission + api + web (isolated ports/paths)
    sandbox/events.json          sandbox topology (copy of prod shape + new topics)
  scripts/
    gate.sh         lint + typecheck + test + nx affected, prints GATE: PASS|FAIL
    e2e-sandbox.sh  end-to-end on the running sandbox stack
  docs/
    plans/          this file
    tasks/          one spec per agent task (see §9)
    runbook.md      how to boot/verify/troubleshoot the sandbox
```

Env/ports for the sandbox (F15), all overridable in `infra/sandbox/.env`:

| Service | Host port | Notes |
|---|---|---|
| web | 8480 | Vite build served by nginx or the api's static handler |
| api | 8481 | Nest, `/health` for the gate |
| hub | 8495 | image `ghcr.io/ravileal/event-hub:1.3.1`, own DB under `infra/sandbox/data/hub` |
| transmission | 8491 | own config under `infra/sandbox/data/transmission` |
| library | – | `/mnt/hdd_storage/anime-tracker-sandbox/animes` |
| downloads | – | `/mnt/hdd_storage/anime-tracker-sandbox/downloads` |

## 4. Data model (SQLite via knex, migrations in `apps/api/src/db/migrations`)

- `series`: `id`, `anilist_id` (unique), `mal_id`, `title_romaji`, `title_english`, `title_native`,
  `synonyms` (json), `format`, `year`, `episodes_total`, `root_folder`, `monitored`, `created_at`.
- `episodes`: `id`, `series_id`, `season`, `number`, `title`, `air_date`, `monitored`, `has_file`.
- `episode_files`: `id`, `episode_id`, `path`, `size`, `quality`, `release_group`, `imported_at`.
- `releases` (ephemeral, TTL 7d): `id`, `series_id`, `indexer`, `title`, `guid`, `info_hash`, `size`,
  `seeders`, `category`, `parsed` (json), `score`, `rejected_reason`, `fetched_at`.
- `queue_items`: `id` (uuid, also the `download_id`), `series_id`, `release_id`, `season`,
  `episodes` (json), `magnet`/`torrent_url`, `info_hash`, `state`, `attempts`, `last_error`,
  `created_at`, `updated_at`.
- `queue_items.state`: `queued → published → downloading → importing → imported`, plus the
  terminal escapes `failed` (retryable) and `cancelled` (not retryable); each transition is
  written with the hub event id that caused it.

## 5. Event contracts

Published by the app (`publishEvent`):

| Topic | When | Payload (snake_case, mirrors today's Sonarr-derived fields) |
|---|---|---|
| `download.queued` | user grabs a release | `download_id`, `title`, `magnet`, `torrent_url`, `info_hash`, `series_id`, `series_title`, `season`, `episodes[]`, `indexer`, `size`, `quality` |
| `episode.grabbed` | right after `download.queued` is accepted | same shape as today: `event`, `title`, `series_id`, `season`, `episodes`, `download_id`, `path=null` |
| `media.added` | series added | `event`, `title`, `series_id`, `anilist_id`, `path` |
| `media.imported` | import finished | `event`, `title`, `series_id`, `season`, `episodes`, `path`, `download_id` |
| `series.removed` / `file.removed` | delete actions | existing shapes |

Consumed by the app (webhook subscriber, `X-Event-Hub-Signature` verified with `verifyDeliverySignature`):

| Topic | Action |
|---|---|
| `download.completed` | run the importer, then publish `media.imported` |

New producer route in `infra/sandbox/events.json` (and later in prod's `events.json`):

```json
"transmission": {
  "selector": "/event",
  "routes": { "torrent-done": ["download.completed"] },
  "fields": { "event": "/event", "info_hash": "/hash", "name": "/name",
              "dir": "/dir", "download_id": "/download_id" }
}
```

Transmission side: enable `script-torrent-done` with `/config/on-torrent-done.sh` (the container already
has `curl`, F12) which POSTs `{"event":"torrent-done","hash":$TR_TORRENT_HASH,"name":…,"dir":…}` to
`http://hub:8095/ingest?origem=transmission`. Reuses the same hook slot as `on-seed-done.sh`.

## 6. Scan/search design

- **Add/search titles:** AniList GraphQL only in v1 (F7). Query = romaji + synonyms; the UI lets the user
  pick which title variants are used to build indexer queries (default: romaji + english + synonyms).
- **Release search:** `IndexerAdapter` port with `search(query: TitleQuery): Promise<RawRelease[]>`.
  - `nyaa.ts` — builds `?page=rss&c=<cats>&f=0&term=<query>`; category set `1_2` (eng), `1_3` (non-eng),
    `1_4` (raw) driven by a per-series preference (default: `1_3` + `1_2`, since PT-BR releases land in
    `1_3`, F2). Parses `nyaa:*` into `info_hash`, `seeders`, `size`, `category`, `trusted`.
  - `tokyotosho.ts` — RSS, no infohash: `info_hash = null`, `guid` used for dedupe; the torrent URL is
    resolved lazily only on grab (keeps search cheap).
  - Adapters are registered in `packages/indexers/src/registry.ts`; `anidex` and `animetosho` are listed
    as `research` entries with the measured blockers (F4/F5) so nobody re-litigates them blindly.
- **Release parsing** (`packages/indexers/src/parse.ts`): resolution, source (BD/WEB/TV), codec, audio,
  group, episode range, season pack flag, and a `subs` verdict from title tokens
  (`PT-BR`, `Portuguese`, `Multi-Subs`, `[Erai-raws]`, `[ToonsHub]`, `[DSNP]`, `[CR]`→rejected per user rule).
- **Scoring** (`score.ts`): required / preferred / rejected term lists per series (a DataTable-editable
  profile, `@ravileal/ui`), mirrors Sonarr's Custom Formats but as plain arrays — no Sonarr schema.
  Rejected beats score; a release with no PT-BR signal scores below any that has one, and is flagged in
  the UI rather than hidden (the user wants to see *why*).

## 7. Import & naming (must match prod, F13)

Target: `<root>/<title_romaji>/<title_romaji> - S{ss}E{ee} - <Episode Title>.mkv` — flat, no `Season 01`
folder. Steps: map torrent files → episodes by parsed filename; copy (or hardlink when source and target
share a filesystem — `/animes` is NTFS without hardlinks, so copy is the default); set
`episodes.has_file`; write `episode_files`; publish `media.imported`. Failures → `queue_items.failed` +
blocklist entry so the same infohash is not re-grabbed.

## 8. Phases and tasks

Each task = one branch = one agent run (30–90 min) = one review + merge. `Gate: scripts/gate.sh` must print
`GATE: PASS` before merge; every task lists its own acceptance evidence.

### Phase P0 — Bootstrap (2 tasks, sequential)

**T0.1 Repo skeleton** — branch `chore/bootstrap`
- `git init`, pnpm workspace, Nx 22 config copied from couple-finance (F16), eslint/prettier, husky +
  lint-staged, semantic-release config, `.github/workflows/{ci,release}.yml`, `AGENTS.md`, `README.md`,
  `docker-compose.yml` stub, `.env.example`, `scripts/gate.sh`.
- Acceptance: `pnpm install && pnpm nx graph` OK; `scripts/gate.sh` prints `GATE: PASS` on an empty suite;
  CI workflow file parses (`yq`); first commit on `main`.

**T0.2 Sandbox stack skeleton** — branch `chore/sandbox-stack`
- `infra/sandbox/docker-compose.yml` (hub 1.3.1 + transmission + api + web placeholders, ports F15,
  paths under `/mnt/hdd_storage/anime-tracker-sandbox`), `infra/sandbox/events.json` (prod topology copy +
  `download.queued` / `download.completed`), `docs/runbook.md`.
- Acceptance: `docker compose up -d hub` → `curl -fsS http://127.0.0.1:8495/health` returns ok;
  `curl http://127.0.0.1:8495/topics` lists 10 topics; no port collision with prod (F15 re-checked).

### Phase P1 — Domain + DB (3 tasks, sequential; the only phase that owns the schema)

**T1.1 Migrations + repositories** — `feat/db-schema` — tables in §4, knex migrations, seed script.
**T1.2 Domain state machine** — `feat/queue-state-machine` — pure transitions + guarded events, 100% branch
coverage on `packages/domain`.
**T1.3 API skeleton** — `feat/api-skeleton` — Nest modules, `/health`, `/config`, DTO validation, static
serving of the web build (single ingress, no second nginx — same rule as couple-finance).
- Accepted: `pnpm test` green; `curl :8481/health`; DB file created at the configured path.

### Phase P2 — Metadata (2 tasks)

**T2.1 AniList client** — `feat/anilist-client` — search + get-by-id, 30 min in-memory cache, rate-limit
guard, tests with recorded fixtures (no live calls in CI).
**T2.2 Tracking list endpoints** — `feat/series-endpoints` — `GET/POST /api/v1/series`, `PATCH` monitor,
`DELETE` (publishes `series.removed`), `GET /api/v1/series/:id/episodes`.
- Accepted: add `Yagate Kimi ni Naru` by AniList id; GET returns romaji + 13 episodes (real call, recorded
  once as the evidence).

### Phase P3 — Indexers (3 tasks)

**T3.1 Adapter port + registry** — `feat/indexer-port`
**T3.2 Nyaa + TokyoTosho adapters** — `feat/indexers-rss` — parse to `RawRelease`, size/seeders/infohash.
- Accepted: `pnpm nx test indexers` with fixtures; a live smoke script (`scripts/probe-indexers.sh`) prints
  item counts for both — must show ≥50 items each for a popular title (F1/F3 as the baseline).
**T3.3 Parser + scorer** — `feat/release-scoring` — parse + score + reject reasons, PT-BR weighting.
- Accepted: fixture corpus (≥20 real titles captured from F1/F3 output) with expected verdicts in
  `fixtures/expected.json`; `pnpm nx test indexers --coverage` ≥90% on `parse.ts`/`score.ts`.
- `GET /api/v1/series/:id/releases?season=1&episode=3` returns scored results, sorted, with `rejected_reason`.

### Phase P4 — Queue + hub (3 tasks)

**T4.1 event-hub Nest module** — `feat/event-hub-module` — wraps `@ravileal/event-hub@1.3.1`, publish with
idempotency key = `download_id`, subscriber controller with HMAC verification, retry-safe (hub retries
on non-2xx, so the import must be idempotent).
**T4.2 Grab endpoint** — `feat/grab-endpoint` — `POST /api/v1/queue` (release_id) → row `queued` →
`publishEvent('download.queued')` → row `published` + `publishEvent('episode.grabbed')`.
- Accepted (real, sandbox hub): publish returns 202, `deliveries` created for `transmission-add`,
  `POST` twice with the same `download_id` returns 200 (idempotent, no duplicate delivery).
**T4.3 Queue read APIs** — `feat/queue-endpoints` — list/detail/retry/cancel + `download.completed` handler
calling the importer stub.
- Accepted: state transitions visible after real events; hub `attempts` table shows the delivery result.

### Phase P5 — media-stack side (2 tasks, separate repo, opt-in + idempotent)

**T5.1 `transmission-add` command** — branch `feat/anime-download-queue` in `~/projects/media-stack`
- `executor/scripts/transmission-add.sh`: reads `EVENT_HUB_EVENT` (F11), RPC `torrent-add` with
  `download-dir=/downloads/anime`, `paused=false`; if the infohash already exists → exit 0 (idempotent);
  missing magnet/url → exit 2 with a log line; timeout budget < subscriber `timeout_ms`.
- `executor/Dockerfile` unchanged (bash/curl/jq already present).
- Acceptance: `docker run --rm -e EVENT_HUB_EVENT=… hub-executor:local transmission-add` against the sandbox
  Transmission → torrent appears (`torrent-get` by hash), second run is a no-op.

**T5.2 `download.completed` producer + prod topology** — same branch
- `transmission/on-torrent-done.sh` (curl → hub `/ingest?origem=transmission`), `settings.template.json`
  gains `script-torrent-done-enabled`/`-filename` via the existing renderer, `events.json` gains the
  producer route + the two topics, `setup.sh` gains `ANIME=1` (opt-in, exported, preserved from `.env`,
  same pattern as `HUB`/`SABLIER`), `docker-compose.hub.yml` passes nothing new beyond the existing env.
- Acceptance: in the sandbox, a finished torrent produces a `download.completed` event (`/events` shows it,
  delivery 200 to the api); `ANIME=0` renders a byte-identical compose to today (`diff`).

### Phase P6 — Importer (2 tasks)

**T6.1 File mapping + copy** — `feat/importer-core` — torrent dir → episode list, naming per §7, copy with
size verification, refuses to overwrite an existing file unless identical.
**T6.2 Import from `download.completed`** — `feat/importer-events` — resolve `download_id` → queue row →
import → `media.imported`; idempotent (hub retries), failures → blocklist.
- Accepted: sandbox E2E: local fixture torrent (created with `transmission-create` on a tiny file, no
  external network) → `download.queued` → torrent added → done hook → import lands at
  `/mnt/hdd_storage/anime-tracker-sandbox/animes/<Romaji>/<Romaji> - S01E01 - <Title>.mkv` with matching
  sha256, and `media.imported` delivered.

### Phase P7 — Web (3 tasks, parallel-friendly with P3/P4 after T2.2)

**T7.1 Shell + API client** — `feat/web-shell` — Vite + React 18 + `@ravileal/ui@0.1.0` (F9; publish 0.1.1
first if the newer components are needed), routing, theme variables, empty/error states.
**T7.2 Add + library** — `feat/web-library` — AniList search dialog, add-to-library, library grid/list with
monitor toggle.
**T7.3 Series detail + queue** — `feat/web-queue` — episode list, release table (score, seeders, PT-BR flag,
reject reason), grab action, live queue states (polling 3 s, no extra deps).
- Accepted: `pnpm nx build web`; browser-validated against the sandbox (`frontend-browser-validation` skill),
  screenshots kept in `docs/evidence/`.

### Phase P8 — E2E + docs (2 tasks)

**T8.1 `scripts/e2e-sandbox.sh`** — boots/validates the stack, asserts: ports listen, hub routes to the
right topics, `download.queued` consumed by `transmission-add`, import file exists with sha256, `media.imported`
delivered, web serves 200 with a rendered release row. Ends with `E2E: PASS|FAIL` and exits accordingly.
**T8.2 Docs** — `docs/runbook.md`, `docs/architecture.md`, `AGENTS.md` command list, README with the
event contracts of §5.

**Definition of done for v1** (all measured, not inferred):
1. Add a series from AniList search in the UI (romaji stored).
2. Release search for S01E01 returns ≥1 non-rejected PT-BR candidate for a real title.
3. Grab publishes `download.queued`; `transmission-add` adds the torrent; hub `deliveries` shows 200.
4. Completion imports into the sandbox library with the prod naming and publishes `media.imported`.
5. `scripts/gate.sh` → `GATE: PASS`; `scripts/e2e-sandbox.sh` → `E2E: PASS`.
6. Prod untouched: `ANIME` flag off by default; prod compose renders identical (`diff`).

## 9. Agent orchestration

**Roles.** Hermes is the orchestrator: writes/owns the task specs in `docs/tasks/`, runs the gates, reviews
diffs, merges. OpenCode runs are the executors. The `.hermes/plans`-style "Max effort" lead is a *review*
role, not a spawning role (subagents cannot spawn subagents): a `#max` run inspects approved work and the
risky designs (parser heuristics, importer edge cases, state machine).

**Worktrees.** One per task:
```bash
git worktree add ~/projects/anime-tracker-wt/<slug> -b <type>/<slug> main
```
Prompt from the spec file, run from the scope root (`~`) with absolute paths (avoids the
`external_directory` auto-reject documented in the `external-coding-agents` skill):

```bash
opencode run --standalone --auto -m opencode-go/deepseek-v4.1-flash \
  "Read ~/projects/anime-tracker/docs/tasks/<slug>.md and implement it. Commit per milestone."
```

**Concurrency.** Up to 3 agents at once, `--standalone` per run (F14 proves parallel runs are safe on
v2.1.4). File-ownership lock table prevents collisions:

| Owner area | Paths | Parallel? |
|---|---|---|
| db-schema | `apps/api/src/db/**` | **serialized** (one agent at a time) |
| indexers | `packages/indexers/**` | parallel-safe |
| api-domain | `apps/api/src/{metadata,queue,series}/**` | parallel-safe |
| web | `apps/web/**`, `packages/ui-ext/**` | parallel-safe |
| infra | `infra/**`, `scripts/**` | parallel-safe |

**Review + merge.** After each run Hermes: `git -C <wt> diff main...HEAD`, runs `scripts/gate.sh`, then a
reviewer run (`#max`) against the spec; fix-ups go back to the same worktree. Merge = `git rebase main` +
`git checkout main && git merge --squash <branch>` + gate re-run on `main`. Remove the worktree after merge.
No task merges with a red gate; no task edits another area's paths.

**Prompt rules for every task** (encoded in the spec template): no new dependency without justification;
English identifiers; PT only in user-facing strings; never touch `main` directly; commit per milestone;
end the turn with `STATUS: DONE|CONTINUE|BLOCKED <reason>`; never claim success without running the command.

## 10. Risks and open questions

**Risks**
- **Indexer fragility**: HTML/RSS drift breaks adapters. Mitigation: fixtures + `scripts/probe-indexers.sh`
  run weekly by cron; a failed probe raises a card in the app, not a silent empty search.
- **No PT-BR signal in many releases** (F2): the scorer can only rank what titles declare. If PT-BR is
  missing, the honest fallback is grab + subtitle translation (later phase, `subtitle.status` topic exists).
- **Import correctness** is the highest-risk area (file mapping, multi-episode packs, NTFS copy). Mitigation:
  importer is pure+tested, and the E2E uses a real torrent with a real directory.
- **Hub retries** can duplicate imports: the importer must be idempotent (hash check) from day one.
- **Sandbox disk**: 227 GB free; downloads stay under `/mnt/hdd_storage/anime-tracker-sandbox`.

**Open questions (need a decision, defaults proposed)**
1. Repo/app name — default `anime-tracker` (`@ravileal/anime-tracker-*`).
2. Import mode default — copy (NTFS target); hardlink only when same fs.
3. Do we publish `@ravileal/ui` 0.1.1 before starting the web phase? (default: yes, patch + semantic-release)
4. After v1, does the prod cutover happen as a media-stack `ANIME=1` block replacing Sonarr's anime series,
   with Sonarr kept for non-anime? (default: yes, Sonarr stays for the rest)
5. Sandbox stack lives in this repo (`infra/sandbox`) — accepted, or should it live in media-stack next to
   the E2E one?

## 11. Post-v1 fixes (phase 9) — delivered

Twenty tasks, one branch each, merged on `main` with a cache-less gate and a live sandbox check.

| Task | Branch | What it fixed | Evidence |
|---|---|---|---|
| T9.1 | `feat/releases-endpoint` | `GET /api/v1/series/:id/releases` did not exist (screen answered `Cannot GET …`): search → parse → score → persist → list, 502 when every indexer is down | live: 166 rows in 1.9 s for series 3 |
| T9.2 | `feat/title-matching` | releases were never compared to the series titles: `normalizeTitle`, `compileTitlePattern` (literal / glob / `/regex/`), `titleMatchScore`, `filterTitleAliases`, tracker signals (seeders, trusted, category) | indexers suite 296 tests |
| T9.3 | `feat/anilist-relations` | detail screen dumped 12 foreign-language synonyms and had no sequel/prequel: relations from AniList + alias-only synonyms in the DTO | live: `SnK · AoT`; `Sequência: … Season 2` |
| T9.4 | `feat/web-ux-fixes` | cover not clickable, modal input 21 px outside the modal padding, library cards 26 px taller than their grid cell, no score column | measured at 390 px and 1280 px |
| T9.5 | `fix/box-sizing` (`@ravileal/ui`) | every boxed primitive now declares `box-sizing: border-box`, so a consumer without a reset cannot get overflowing inputs or overlapping cards | `dist/styles.css` carries 11 declarations; 286 package tests |
| T9.6 | `feat/episode-scoring` | the scorer ignored the requested season/episode, so movies and complete packs outranked the episode | `episode:match` +8, `episode:pack` −6, `season_mismatch` −10 |
| T9.7 | `feat/release-upsert` | refreshing inserted a second row per feed item (565 rows for 233 distinct guids): upsert on `(series_id, guid)` | two refreshes leave 233 rows, no duplicate guid |
| T9.8 | `fix/episode-verdicts` | with a season and episode on screen, the scorer still accepted a full pack and stayed silent on an unnumbered release: `episode_pack` now rejects and `episode_missing` answers unsure, only when `context.episode` is defined; the web label renders the new reason in PT-BR | indexers 302 tests, web 43; live verdicts `Em dúvida` on the unnumbered rows |
| T9.9 | `feat/episode-coverage` | the episode list showed only `Arquivo`, so a season's gaps were invisible: `GET /api/v1/series/:id/releases/coverage?season=` (database only, no indexer call) joins `releaseCount`, `acceptedCount`, `bestScore` and `hasFile` per episode | live series 3: E01 `12 sem aprovado`, E02 `1 aprovado · 21` |
| T9.10 | `feat/episode-list` | the episode screen only listed rows that `materialiseEpisodes` had created (season 1 only, empty when AniList reports no count), so an episode with releases could be invisible: the list is derived from the releases present as well as the metadata count | live series 1 answers 13 episodes; suite on `main` 326 tests over 40 files |
| T9.11 | `feat/scoring-rules-ui` | every weight was hardcoded, so a per-series taste could not be expressed: the profile (weights + terms + aliases) is per-series data in `series.score_profile`, edited through `GET/PATCH /series/:id/scoring` and dry-run with `POST …/scoring/preview` | live series 1 preview with `subsPtbr=40`: 67 releases re-scored, 53 scores and 34 verdicts change; suite on `main` 342 tests |
| T9.12 | `feat/queue-row-context` | a queue row showed neither which anime it was nor where the release came from: every queue payload now carries `series`, the `source` provenance (indexer, title, page, infohash, size, category) and the `timeline` of transitions, in two queries per list | live `GET /api/v1/queue` returns all three blocks; suite on `main` 353 tests, the bundle carries the new `Linha do tempo` block; E2E: PASS |
| T9.13 | `feat/scoring-setup-layout` | the scoring rules were one endless form of raw inputs: `PageHeader` with save/restore/discard, four numbered tabs (Atributos, Títulos, Tamanho e idioma, Prévia), one `Section` per group and kit controls instead of `<input>`/`<textarea>`/`<select>` | web suite 40 tests in the worktree, api 315; gate cache-less on `main` 353 api / 84 web; 0 raw primitives on the page; E2E: PASS |
| T9.14 | `feat/series-monitored-switch` | the "Monitorado" switch floated 690 px away from its own label, because the kit's settings-row shape stretched across the 798 px title column: the switch moved into a right-aligned actions block next to `Excluir série`, layout keys only | web 84 tests on `main` after the merge; gate cache-less + `E2E: PASS` on the rebuilt image at 01:41 (the first chain attempt died on `ENOSPC` mid-build, so the image and E2E were redone from `main`) |
| T9.15 | `feat/season-identity` | one tracked item is one season: `series.season_index` resolved from AniList's prequel chain, the episode list bounded by the entry (a season-less release no longer extends it), and a movie scored as a movie | worktree gate api 378 passed \| 1 skipped (46 files), web 85 (12); on `main` after the merge the same 378/85; live: `GET /series/5/episodes` answers 25 rows, all `season: 1` (the same entry answered 1325 before the fix); `E2E: PASS` at 02:32 |
| T9.16 | `feat/relation-preview` | an untracked prequel or sequel sent the user out of the tracker to `anilist.co`, where the only possible action was browsing: `GET /api/v1/metadata/anilist/:id` resolves the entry through the cached AniList client and reports `trackedSeriesId`, the new `/anilist/:anilistId` screen shows cover, titles, synonyms and internally linked relations with `Adicionar à biblioteca` (which lands on the created series) or `Abrir na biblioteca`, and the detail screen's relation links stopped building an external URL | worktree gate api 430 passed \| 1 skipped, web 116 (14 files); `grep -rn anilist.co apps/web/src` → 0 hits and 0 raw primitives in `AnimePreviewPage.tsx`; live: `/metadata/anilist/2002` → `Heroic Age` with `trackedSeriesId: null`, `/series/5` untracked prequel → `/anilist/20811` → add → `/series/8`, which then shows `Abrir na biblioteca`; `999999999` → 502 `anilist_unavailable` |
| T9.17 | `feat/episode-status` | the episode's fourth column counted search results (`1 aprovado · 21`) and said nothing about the episode itself: the indexer's release date is now persisted in `releases.published_at`, `EpisodeDto` gains `airDate` (persisted row, then AniList's airing schedule, then the covering release) and a server-computed `status`, `GET /api/v1/series/:id/episodes/:season/:number/download` returns the queue row with its torrent and transitions, and the table became five columns (`Episódio`, `Título`, `Lançado em`, `Status`, `Ação`) with an `EpisodeDownloadModal` that also shows the imported file | `SeriesPage.tsx` and `EpisodeDownloadModal.tsx` carry 0 raw primitives, `apps/web/src` has 0 `coverage` hits, and the pack label is covered by a unit test (`2 de 3`); live on the sandbox: `/series/1/episodes` E01 → `{"airDate":"2018-10-05T12:30:00.000Z","status":"imported"}`, `/episodes/1/1/download` → `pack:false`, `state:imported`, indexer `nyaa`, `/episodes/1/9/download` → 404; a refresh of series 1 answered 67 rows and filled `publishedAt` (e.g. `2022-09-21T02:41:07.000Z`) |
| T9.18 | `feat/series-auto-download` | there was no way to say "download this series": `series.auto_download` (default true) + `autoDownload` in every series DTO, one `selectBestReleaseForEpisode` helper (approved, score → seeders → fetchedAt → id; a pack only when it names the episode), `POST /api/v1/series/:id/download-all` reusing `GrabService`, a `Baixar automaticamente` switch in the add dialog (on by default) and `Baixar todos os episódios` on the series screen | worktree gate api 406 passed \| 1 skipped (48 files), web 94 (13); on `main` api 406/1 + web 94; live: `POST /series/5/download-all` → `{queued:1,episodes:[2]}` in 1.9 s with 24 honest `no_release`, `GET /queue` 12 → 13; add with `autoDownload:false` created the series and left the queue at 13 after 20 s; bundle carries `Baixar automaticamente` and `Baixar todos os episódios`; `E2E: PASS` |
| T9.19 | `feat/release-download-buttons` | grabbing a release for an episode that already has a file replaced it silently: the `Baixar` button now opens a `Substituir arquivo` confirmation in that case, and a `Baixar melhor lançamento` button takes the first accepted row (the api's own accepted → score → seeders order, never re-sorted) through the same grab path | worktree gate api 378/1 (the branch predates T9.18), web 91 (12); on `main` api 406/1 + web 100 (13); served bundle `index-BrXjyC_g.js` carries `Baixar melhor lançamento` and `Substituir arquivo`; `E2E: PASS` at 02:40 |
| T9.20 | `feat/pack-file-selection` (+ `feat/pack-file-selection` in media-stack) | the pack behind a queue row was a black box: `GET/POST /api/v1/queue/:id/files` read the torrent's files from Transmission and publish `download.files-selected`, the new `transmission-select-files` executor command applies the selection with `files-wanted`/`files-unwanted`/`priority-normal` (same 409 handshake and 60 s cap as `transmission-add`), and the queue row gained an `Arquivos` modal with one switch per file | worktree gate api 402/1 (47 files), web 94; on `main` the merge gate went red on `typecheck` because T9.18's `AppConfig` fixture predated `transmissionUrl` — fixed in `78db2e4`, then api 430 passed \| 1 skipped (50 files) + web 109 (13); live: 3-file pack `GET …/files` → 3 rows, `POST {wanted:[0]}` → 202, hub delivery 35 `exit_code:0` `selected: 1 of 3 files`, `torrent-get fileStats` shows ep1 `wanted:true`, ep2/ep3 `wanted:false`; `hub-executor:local` lists `transmission-select-files`; bundle carries `Aplicar seleção`; `E2E: PASS` |

### Open item closed: the kit is published and adopted

The binding that blocked the phase-9 tail is gone: `@ravileal/ui` 1.0.2 is on npm (it is `latest`
in the registry and carries the tags `release-1.0.0`, `release-1.0.1` and `release-1.0.2`), and the
web app pins it instead of 0.5.0.

Adopting it cost less than the release itself. 1.0.0 was breaking — `MediaCard` and its types stopped
being exported, so a card is `Item` with `mediaPosition="top"`, the cover in `media`, the controls in
`footer` and `renderLink` for the anchor. `SeriesCard` now paints that shape: the cover and the romaji
title share one anchor, the meta line sits under them inside the same link, and the monitored switch
lives in the footer as a sibling of the anchor, so a click on the switch never navigates. The two
fixes the same pin brings are the ones the library was missing: a cover above the text takes the
poster scale for its initials, and the footer sticks to the bottom edge of a card stretched by its
grid cell.

Evidence, measured on `main`: gate `PASS` — 1047 tests passed and 1 skipped across the five projects
(api 495/496 over 54 files, web 111 over 15, and 86, 40, 315 elsewhere). The row in
`docs/evidence/kit-item-row.png` is the layout claim itself: five cards, one of them wrapping its
title to three lines, and all five `Monitorado` footers on the same bottom line.

One test budget moved with the adoption. The stepper clamp test walks the pt-BR weight from 30 to
-100 and back to 100 through the buttons — 340 clicks, one full re-render each. Alone that takes
3.5 s of vitest's 5 s default; inside the gate, with five test projects competing for a host that was
also transcoding a Plex stream, it took 9.9 s and timed out three runs in a row while every assertion
was sound. It now carries an explicit 30 s budget, so the gate answers for the code and not for the
host's load.
