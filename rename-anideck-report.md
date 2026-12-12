# Rename anime-tracker → AniDeck — phase 1 (inside the repo)

- Branch: `rename/anideck` in worktree `/home/ravi/projects/.worktrees/anideck-rename`, based on `develop` `2f5ff21`.
- Scope: repository only. No push, no merge, no deploy, no touch to `/home/ravi/projects/anime-tracker`, `/opt/stacks` or any running stack.
- Plan tracked in `TODO.md` (`## RN — renomear anime-tracker → AniDeck (fase 1, dentro do repo)`).

## Mapping applied

| Target | From | To |
| --- | --- | --- |
| Workspace packages | `@ravileal/anime-tracker-*` | `@ravileal/anideck-*` |
| Root package | `anime-tracker` | `anideck` |
| PascalCase identifiers | `AnimeTracker` | `AniDeck` |
| DI tokens / env prefixes | `ANIME_TRACKER_` | `ANIDECK_` |
| snake_case | `anime_tracker` | `anideck` |
| Slug in code, config, scripts, paths | `anime-tracker` | `anideck` |
| Sandbox stack | `anime-sandbox` (project, containers, network, volume) | `anideck-sandbox` |
| Images | `anime-tracker-api:local`, `anime-tracker-web:local` | `anideck-api:local`, `anideck-web:local` |
| SQLite file | `anime-tracker.db` | `anideck.db` |
| Dev compose project | `anime-tracker-dev` | `anideck-dev` |
| Display name | `anime-tracker` / `Anime-tracker` / `Anime Tracker` in headings, UI, manifest, UA | `AniDeck` / `anideck/0.1` |

Areas touched:

- `apps/api`, `apps/web`: package names, imports, DI token strings, `DEFAULT_DB_PATH`, UA string, indexer UA, sidebar brand, `<title>`, meta description, manifest, localStorage keys (`anideck:tv-focus:*`, `anideck:tv-subtitle-auto`, `anideck:library-layout`), test fixtures/temp dir names.
- `packages/*`: package names, `ANIDECK_*` tokens, UA constant and its test.
- `scripts/*`: sandbox scripts, E2E, image names, DB path, UA, sandbox project/network filters, gate header.
- `infra/sandbox`: compose project/containers/network/volume, `DB_PATH`, shared volume comment, transmission label default (`anideck`), events.json subscriber names (`anideck-api`, `anideck-watchdog`, `anideck-airing`), `.env.example`, README.
- `tests/visual`, `tests/tv-nav`: localStorage key prefixes and artifact paths.
- `contracts/hub/*`: JSON Schema `$id` placeholder host → `https://anideck.local/...`.
- Root configs: `package.json`, `tsconfig.base.json`, `docker-compose.yml`, `.env.example`, `.dependency-cruiser.cjs`, `.gitleaks.toml`, `.husky/pre-push` (comment only).
- Docs (current contracts): `README.md`, `AGENTS.md`, `DESIGN.md`, `docs/architecture.md`, `docs/contracts.md`, `docs/runbook.md`, `docs/design-system/inventory.md`, `docs/design-system/proposta.md`, `infra/sandbox/README.md`, `vendor/README.md`, `tests/tv-nav/interactions/README.md`.

`pnpm-lock.yaml` regenerated with `pnpm install --no-frozen-lockfile` (no manual edit); only the three renamed workspace importers changed.

## Counts (`anime[-_ ]?tracker|animetracker`, case-insensitive)

Command: `git grep -I -o -i -E 'anime[-_ ]?tracker|animetracker' <ref> -- <area>` (tracked files only).

| Area | Base `2f5ff21` | Review `8feb8f4` |
| --- | --- | --- |
| `apps/` | 403 | 4 |
| `packages/` | 17 | 1 |
| `scripts/` | 43 | 12 |
| `infra/` | 29 | 15 |
| `tests/` | 9 | 0 |
| `docs/` | 232 | 209 |
| Whole tree | 1127 | 627 |

The reviewer measured 596 at `7d37b4d`; the same command here gives 597 at that commit (209 docs against
their 204 — their docs count leaves out five occurrences under `docs/design-system`). The per-area
figures the reviewer quoted for apps/packages/scripts/infra/tests/fixtures/design (4/1/12/15/0/3/1)
match exactly. The first version of this report used `grep -rIo`, which silently skips dotfiles and
untracked new files; those numbers (1086 → 583) were too low and are replaced here.

## Remaining occurrences and justification

Kept on purpose (external identifiers or data locations, renamed in a later phase):

| Where | What | Why |
| --- | --- | --- |
| `infra/sandbox/docker-compose.yml`, `infra/sandbox/.env.example`, `infra/sandbox/README.md`, `scripts/sandbox-up.sh`, `scripts/sandbox-down.sh`, `scripts/e2e-sandbox.sh`, `scripts/e2e-stall-100.sh`, `scripts/smoke-stack.sh`, `README.md`, `AGENTS.md`, `docs/architecture.md`, `docs/runbook.md`, root `.env.example` | `/mnt/hdd/anime-tracker-sandbox/...`, `/mnt/hdd_storage/anime-tracker-sandbox` | Data paths explicitly out of scope (instruction: do not rename `/mnt/hdd` paths). |
| `docs/contracts.md:30`, `docs/runbook.md:642`, `apps/api/test/config/deployment-env.spec.ts:293` | production service `anime-tracker` | media-stack still deploys the service by that name; renaming it here would break the deployment contract and silently drop production coverage from `deployment-env.spec.ts`. |
| `README.md:115`, `.github/workflows/image.yml` | `ghcr.io/ravileal/anime-tracker-api` | GHCR package follows the GitHub repository; it is pulled by the media-stack deploy. |
| `.env.example:27,31`, `.husky/pre-push:8,15` | `EVENT_HUB_SOURCE`, `EVENT_HUB_TRIGGER_PIPELINE`, pre-push default pipeline | Hub-side source/pipeline names registered outside this repository. |
| `.event-hub.json` | namespace `anime-tracker`, topics `anime-tracker.health`, `anime-tracker.sync.requested` | Wire namespace/topic names registered on the hub; renaming breaks routing. |
| `scripts/e2e-episode-download-progress.mjs:26,30,50` | main-checkout path, container `anime2-anime-tracker`, nrv-orch chat channel `anime-tracker` | Path to the existing checkout (directory rename later), deployed container, and a chat channel shared with other agents. |
| `apps/api/src/tvdiag.controller.ts:10` | `docker logs anime2-anime-tracker` | Comment pointing at the deployed container. |
| `apps/api/test/queue/grab/sandbox.spec.ts:26` | `/home/ravi/projects/anime-tracker-wt/...` | Example path inside a historical command comment. |
| `packages/indexers/test/fixtures/pages/README.md`, `fixtures/*/README.md` | recorded `User-Agent: anime-tracker/0.1` | Historical capture notes; new captures use `anideck/0.1`. |
| `CHANGELOG.md`, `TODO.md`, `docs/TODO.md`, `docs/tasks/**`, `docs/plans/**`, `docs/superpowers/**`, `docs/evidence/**`, `spec/**`, `NERVATURE-RENAME.md`, `design/splash/README.md` | all | Historical records intentionally kept; `README.md` still links `docs/plans/2026-10-27-anime-tracker-v1.md` under its old name. |
| `webos/**` | `com.ravileal.animetracker`, `ANIME_TRACKER_SERVER`, `app=animetracker` | webOS package id is an external app identity; the tree is outside this phase's scope. |

## Verification (in the worktree)

```
$ node scripts/gate.sh
gate: 8/10 steps green (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test)
      player-contract skipped (player down); visual skipped (VISUAL is not 1)
GATE: PASS

$ pnpm -s format:check
All matched files use Prettier code style!

$ git diff --check
(no output)
```

- Full web suite re-run without cache: `169 files / 2166 tests` passed.
- Full api suite re-run without cache: passed (including the restored production deployment coverage).
- `bash -n` on every changed shell script (except the `gate.sh` sh/Node polyglot, which is by design not shell-parseable); `node --check` on changed `.mjs` files.
- The opt-in visual/tv-nav/tv-anim browser contracts and the live player contract were not run (they need the stack, and this phase must not touch it).

## Commits

| Commit | Message |
| --- | --- |
| `aca5db9` | `refactor: rename workspace packages and app identifiers to anideck` |
| `69ccf95` | `refactor: rename sandbox stack, scripts and image names to anideck` |
| `7d37b4d` | `docs: rename project references to AniDeck` |
| `6117feb` | `chore: rename root package and update lockfile for anideck` |

## Fix round 1 (review verdict: needs fixes — 2 Important, 6 minors)

### Important 1 — stale sandbox `.env` network

- `scripts/sandbox-env.sh` (new) holds `sandbox_drop_env_key <file> <key>`; `scripts/sandbox-up.sh`
  sources it and, right after the `HUB_EXECUTOR_SCRIPTS` rewrite, drops `HUB_EXECUTOR_NETWORK` from
  an existing `infra/sandbox/.env` so the compose default applies. Every other key/comment is left
  byte-for-byte.
- `infra/sandbox/.env.example` no longer carries `HUB_EXECUTOR_NETWORK`; the comment says the network
  comes from the compose default and that the boot script prunes a stale line.
- `infra/sandbox/docker-compose.yml` internal network key `anime_sandbox` → `anideck_sandbox` (8 refs:
  7 service attachments + the `networks:` key).
- `docs/runbook.md` gained §2.0 "After the rename": `docker compose -p anime-sandbox down`, remove
  and regenerate `.env`, plus the three orphaned states (api DB `anime-tracker.db`, Transmission
  label `anime-tracker`, dev volume `anime-tracker-dev-api-data`). The troubleshooting row no longer
  tells the operator to keep `HUB_EXECUTOR_NETWORK`.
- Proof (TDD): the same test file run against the pre-fix files copied from `HEAD` into
  `/tmp/opencode/red-f1` → `tests 5 / pass 2 / fail 3`; against the worktree → `tests 5 / pass 5 /
  fail 0`. `bash -n scripts/sandbox-env.sh scripts/sandbox-up.sh` clean. Compose still renders:
  `PLAYER_TOKEN=<48 chars> docker compose --env-file infra/sandbox/.env.example -f
  infra/sandbox/docker-compose.yml config -q` → exit 0, network `anideck-sandbox-net`.
- No real stack was started or stopped.

### Important 2 — FigCraft artefacts still showed the old brand

- Full rebuild attempted first: `bash scripts/design-system/build-figcraft.sh` →
  `Error: expected 68 extended tokens, got 72`. This is pre-existing drift, not caused by the rename:
  at `HEAD` the JSON already has 72 extended tokens while the builder pins 68 and the committed
  document lacks the four `--tv-brand-*` entries (verified by reading `HEAD:design-system.figcraft`).
- The brand strings were fixed without touching token content: `document.json` inside the committed
  `.figcraft` had `anime-tracker · Design System` (title) and `anime-tracker Design System` (frame
  name) replaced with `AniDeck`, the archive rebuilt, and the PNG re-rendered with
  `figcraft-cli render … --scale 2` (Flatpak 0.20.0). Output: 3328×3424 px.
- Evidence: `unzip -p docs/design-system/design-system.figcraft document.json | rg -c anime-tracker`
  → 0; the same JSON contains `AniDeck · Design System` and `AniDeck Design System`.
- `node scripts/design-system/check-figcraft.mjs` still fails on the four pre-existing missing tokens
  (`--tv-brand-from`, `--tv-brand-to`, `--tv-brand-cyan`, `--tv-brand-grad`); `check-tokens.mjs`
  fails with `extended token inesperado --tv-brand-blue`. Both failures reproduce on the pre-fix
  artifact. The deferral and exact errors are recorded in `DESIGN.md` ("Limitações e dívidas
  conhecidas") and in `Ctrl-9` of `TODO.md`; the full 78-token rebuild is a controller item.

### Minors

- **3 — e2e channel comment:** restored to ``canal `anime-tracker` `` to match `CHANNEL =
  'anime-tracker'` (the wire name is intentionally kept). `node --check` clean.
- **4 — historical run labels:** 132 occurrences of `anideck-ui-v*` in comments, describe titles and
  evidence paths restored to `anime-tracker-ui-v*`; the only occurrences of `anideck-ui-v` left in
  the tree are zero.
- **5 — follow-ups and absolute paths:** `scripts/e2e-episode-download-progress.mjs` now resolves
  Playwright from the checkout (`process.env.E2E_PLAYWRIGHT_PATH ?? '@playwright/test'`,
  `@playwright/test` re-exports `chromium`), so no `/home/ravi/projects/anime-tracker` path remains;
  `design/splash/README.md` uses `cd "$(git rev-parse --show-toplevel)"`. `TODO.md` has the Phase 2/3
  checklist under `owner=controller` (`Ctrl-1`…`Ctrl-9`), including prod DB/volume/label migration and
  the FigCraft rebuild.
- **6 — compose network key:** covered under Important 1 (`anime_sandbox` → `anideck_sandbox`, 8 refs).
- **7 — recount:** with
  `rg -io --hidden -g '!.git' -g '!node_modules' -g '!dist' -g '!test-results' -g '!rename-anideck-report.md'
  'anime[-_ ]?tracker|animetracker' .` the tree now has **742** occurrences (excluding this report)
  against 594 at `8feb8f4` under the same exclusion. The +148 decomposes as: +127 `apps/` and +5
  `tests/` from the restored historical run labels, +5 `docs/runbook.md` from §2.0, +12 `TODO.md` from
  the Phase 2/3 checklist, −1 `design/` (splash README). Live residue per area: apps 4, packages 1,
  scripts 12, infra 15, tests 0 (all five are run labels), fixtures 3, design 0, docs 214 (history
  plus the runbook note). The justification table above still describes every one of them.
- **8 — visual check:** `pnpm visual` was run twice in the worktree. Run 1: `159 passed, 4 skipped,
  1 failed` (`library-layers.spec.ts` at 1440×900, `below=84` vs `<40`). Run 2: `159 passed, 4
  skipped, 1 failed` (`season-card-text.spec.ts` at 1280×800). Both specs pass in isolation
  (`3 passed` and `4 passed`), and the failing spec differs between the two full runs, so this is a
  parallel-run timing flake in this environment, not a rename regression; the suite is not reported
  as green.

### Gate (after the fixes)

```
$ node scripts/gate.sh
gate: 8/10 steps green (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test)
      player-contract skipped (player down); visual skipped (VISUAL is not 1)
GATE: PASS

$ pnpm -s format:check
All matched files use Prettier code style!

$ git diff --check
(no output)
```

## Concerns / follow-ups

1. A booted sandbox must be recreated because project, network, container and volume names changed; the old project has to be downed from the old label (`docker compose -p anime-sandbox down`) before the new tree can see it — §2.0 of the runbook walks through it. `sandbox-up.sh` now prunes a stale `HUB_EXECUTOR_NETWORK` from an existing `.env`. The running stack was not touched.
2. The sandbox DB filename changed to `anideck.db`; existing `infra/sandbox/data/api/anime-tracker.db` is left in place but will no longer be opened. Sandbox state is disposable, yet a `--reset` or manual move is needed to keep old sandbox data.
3. The transmission download label default changed to `anideck`; torrents added earlier under the old label will not match until re-added (sandbox only).
4. localStorage keys changed (`anideck:*`); existing TV/browser state (focus memory, subtitle preference, library layout) starts fresh.
5. Out of scope by instruction and still old: the GitHub remote and directory name, the GHCR image name, `.github/workflows/image.yml`, `.event-hub.json` namespace/topics, media-stack production service/image, and `webos/` (webOS package id).
6. The committed FigCraft document/PNG now carry the `AniDeck` title (patched `document.json` + re-render), but `build-figcraft.sh` cannot regenerate them yet: the token JSON moved to 72 extended tokens while the builder pins 68, so `check-tokens`/`check-figcraft` stay red for reasons that predate this branch. `DESIGN.md` records the exact errors and `Ctrl-9` owns the consolidation.
7. `contracts/hub/*` `$id` values were changed to `https://anideck.local/...`; they are metadata only and nothing resolves them, but the hub-side copy of the schemas should be revisited when the deploy phase renames the project there.
