# AGENTS.md — AniDeck

Orientation for agents working on this repository. Run everything from the repository root.
The sandbox stack is isolated (`anideck-sandbox` project, loopback ports 8481/8491/8495); prod
ports and `/opt/stacks/plex` are never touched. Every script is idempotent.

## Deploy boundary

Deploy and publish for this ecosystem go through the hub pipeline; the central rule lives in
`/home/ravi/AGENTS.md` (`## Deploy e publicação (ban global)`). `docker compose up`/manual
`docker build` in this repo are dev/test only, never the deploy path. Exceptions are explicit
operator authorization and the hub self-deploy (`hub-deploy.sh`, with gate, snapshot and
rollback), recorded as such.

## Read in this order before changing anything

1. `README.md` — what the app is, the invariants, the HTTP surface and the event contracts.
2. `docs/architecture.md` — components, the five-step data flow, the queue state machine, failure modes.
3. The contract doc of the area you are about to touch (table below).
4. This file — the commands, and the rules of the road.

## What lives where

| Path | Responsibility | Rules for it |
| --- | --- | --- |
| `apps/api` | NestJS 11: config, SQLite, metadata, queue, importer, hub subscriber, serves the web bundle | `docs/contracts.md`, `docs/contract-drift.md` |
| `apps/api/src/translation` | Translation control plane: `translation_jobs`/`translation_lease` scheduler, executor client, authenticated callback, live `/cues` proxy and `subtitle.status` producer | `docs/contracts.md` |
| `apps/web` | React 18 + Vite: library, series detail, queue, TV shell and its screens | `docs/quality-gates.md` (tokens, 12 px font floor), `spec/83-pull-to-refresh.md` (mobile pull-to-refresh; each screen registers its reload via `useTvRefreshHandler`, never on desktop mouse/keyboard), visual contract below |
| `packages/domain` | Pure entities and the queue state machine, no I/O | `docs/contracts.md` |
| `packages/indexers` | Nyaa/TokyoTosho adapters, title parser, release scorer | `docs/quality-gates.md` (dead-code, duplication) |
| `packages/event-hub` | Thin Nest module over `@ravileal/event-hub`: publish + HMAC subscriber | `docs/contracts.md` (event section) |
| `infra/sandbox` | Compose stack, event topology, Transmission hook, state under `./data` | `docs/runbook.md` |
| `scripts` | Gate steps, sandbox scripts, probes, E2E, coupling/quality/drift checks | this file |
| `tests/visual` | Browser geometry contract: every route × three viewports against a versioned baseline | `docs/quality-gates.md` |
| `fixtures` | Recorded AniList/RSS/importer corpus used by tests | — |

## Two layers of tests, and what each can prove

`vitest` runs in jsdom, which **has no layout engine**: `getComputedStyle` returns only inline
styles, `grid-template-columns` is not resolved and `scrollWidth` is always zero. A green suite of
1,300 component tests therefore proves behaviour, copy and structure — never that the screen still
looks right. Three layout regressions (a grid losing a column, a card changing height, a title block
drifting) passed straight through it.

That is what `tests/visual` exists for: it drives Chromium, stubs the whole API from recorded
fixtures, and compares measured geometry (grid columns and gap, landmark boxes to 1 px, minimum font
size, horizontal overflow, colours outside the palette read from `theme.css`) against
`tests/visual/baseline.json`, keyed `<route>@<viewport>`.

```bash
pnpm visual                          # 13 routes × 1280x800, 1440x900, 1920x1080 (~21 s)
VISUAL_UPDATE=1 pnpm visual          # re-record the baseline — read the printed diff first
VISUAL=1 pnpm run gate               # the 7th gate step, opt-in
```

Rules for it: never widen a tolerance to make a diff pass; when a layout change is intended,
re-record and include the diff in the commit body; `/tv/play` is skipped on purpose (the player's
chrome comes from a live HLS stream in another origin) and must not be reported as covered.

```bash
# --- install + static checks (dev/test only; deploy/publish is the hub pipeline) -----
pnpm install --frozen-lockfile
pnpm -s format:check                 # prettier; markdown is ignored by .prettierignore
node scripts/gate.sh                 # lint + typecheck + test -> GATE: PASS|FAIL <step>
pnpm -s gate                         # same gate
pnpm -s test                         # every project through nx
pnpm -s exec nx test api             # one project (api | web | domain | indexers | event-hub)
pnpm -s exec nx run-many -t build --exclude=api   # libs + web (api builds in the image)
docker compose -f infra/sandbox/docker-compose.yml build api   # dev/test image only
pnpm -s exec nx graph                # project graph

# --- sandbox: boot, verify, stop (dev/test only; never prod deploy) ------------------
bash scripts/sandbox-executor.sh build   # hub-executor:local from ~/projects/media-stack
bash scripts/sandbox-executor.sh ls      # must list transmission-add
bash scripts/sandbox-up.sh               # .env + dirs + compose up + wait for hub
bash scripts/sandbox-status.sh           # services, hub health, topics; exit 1 if hub down
curl -fsS http://127.0.0.1:8495/health
curl -fsS http://127.0.0.1:8481/health
curl -fsS http://127.0.0.1:8481/config
bash scripts/sandbox-down.sh             # state preserved

# --- end-to-end + live probes --------------------------------------------------------
bash scripts/e2e-sandbox.sh              # full pipeline -> E2E: PASS
bash scripts/e2e-sandbox.sh --keep       # leave the fixture for inspection
bash scripts/e2e-sandbox.sh --reset      # wipe data/downloads/library, boot, E2E
bash scripts/probe-indexers.sh "Yagate Kimi ni Naru"   # live Nyaa + TokyoTosho
curl -fsS 'http://127.0.0.1:8481/api/v1/metadata/search?q=Yagate%20Kimi%20ni%20Naru'

# --- observe -------------------------------------------------------------------------
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 hub
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 api
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 transmission
docker logs anideck-sandbox-transmission 2>&1 | grep on-torrent-done | tail -5
curl -s 'http://127.0.0.1:8495/deliveries?limite=5' | python3 -m json.tool
sqlite3 -header -column infra/sandbox/data/hub/event-hub.db \
  "select e.id, t.name, e.received_em from events e join topics t on t.id=e.topic_id order by e.id desc limit 10;"
sqlite3 -header -column infra/sandbox/data/api/anideck.db \
  "select id, state, attempts, last_error from queue_items order by created_at desc limit 10;"
docker exec anideck-sandbox-transmission transmission-remote 127.0.0.1:9091 -l

# --- reset / rebuild (sandbox dev/test only) -----------------------------------------
docker run --rm -v "$PWD/infra/sandbox/data:/d" node:26-slim sh -c 'find /d -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
rm -rf /mnt/hdd/anime-tracker-sandbox/downloads /mnt/hdd/anime-tracker-sandbox/animes
docker compose -f infra/sandbox/docker-compose.yml build api   # dev/test image only
docker compose -f infra/sandbox/docker-compose.yml up -d api   # dev/test stack only
```

Rules of the road:

- One branch per task; never commit to `main` and never edit another worktree.
- `node scripts/gate.sh` must print `GATE: PASS` before a task is considered done.
- Do not add a host service, daemon, cron or sudo step. Runtime/sandbox is compose + scripts; deploy is the hub pipeline.
- Do not point sandbox paths or ports at prod; do not reuse the sandbox secret in prod.
- `download.queued` is durable through `queue_outbox` (spec 59): never publish it outside the outbox path, never mark it `delivered` without a numeric event id, never clear a pending outbox without its queue transaction, and never move a row out of `cancelled` (post-ack audits are conditional on the row still being `published`).
- Translation is a control-plane job, not a hub-event side effect: never publish `media.imported` to request translation; import/playback enqueue in `translation_jobs`, the `translator` lease serializes batch work, the executor reports through `POST /api/v1/events/translation-job` (`X-Translation-Token`, never logged or placed in a URL), and AniDeck is the producer of `subtitle.status` (also recorded locally on callback).
- Live cues go through AniDeck: the player's `TRANSLATOR_URL` points at the AniDeck `/api/v1/translator` prefix (`POST /api/v1/translator/cues`); AniDeck's own `TRANSLATOR_URL` is the translator in the sandbox and the hub ephemeral gate (`http://hub:8091`) in production, with `POST ${HUB_URL}/ephemeral/services/${TRANSLATION_EPHEMERAL_NAME}/wake` and a 404 direct-submit fallback. `TRANSLATION_JOB_TOKEN` stays in env/header only.
- Docs are the contract for operators: if behaviour changes, update `README.md`,
  `docs/architecture.md`, `docs/runbook.md` and this file in the same branch.
