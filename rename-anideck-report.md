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

## Counts (`anime[-_ ]?tracker`, case-insensitive, tracked files)

| Area | Before | After | Remaining reason |
| --- | --- | --- | --- |
| `apps/` | 379 | 2 | deployed container log hint + historical worktree path in a comment |
| `packages/` | 13 | 1 | historical UA note in recorded fixture README |
| `scripts/` | 43 | 12 | `/mnt/hdd` data paths, anime2 container, nrv-orch channel, main-checkout path |
| `infra/` | 29 | 15 | `/mnt/hdd` data paths |
| `tests/` | 9 | 0 | — |
| `docs/` | 230 | 208 | historical task/plan/spec/evidence records kept as history |
| Whole tree | 1086 | 583 | 499 are history (`CHANGELOG.md` 245, `docs/tasks` 153, `spec` 34, `TODO.md` 29, `docs/plans` 16, `docs/superpowers` 16, `docs/evidence` 6, `docs/TODO.md` 4, plus webos/fixtures) |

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

## Concerns / follow-ups

1. A booted sandbox must be recreated (`sandbox-down` then `sandbox-up`) because project, network, container and volume names changed. The running stack was not touched.
2. The sandbox DB filename changed to `anideck.db`; existing `infra/sandbox/data/api/anime-tracker.db` is left in place but will no longer be opened. Sandbox state is disposable, yet a `--reset` or manual move is needed to keep old sandbox data.
3. The transmission download label default changed to `anideck`; torrents added earlier under the old label will not match until re-added (sandbox only).
4. localStorage keys changed (`anideck:*`); existing TV/browser state (focus memory, subtitle preference, library layout) starts fresh.
5. Out of scope by instruction and still old: the GitHub remote and directory name, the GHCR image name, `.github/workflows/image.yml`, `.event-hub.json` namespace/topics, media-stack production service/image, and `webos/` (webOS package id).
6. The committed `docs/design-system/design-system.figcraft` and `.png` still carry the old document name inside the binary; rebuilding them requires the FigCraft CLI and was not part of this phase. The builder script now emits `AniDeck` names.
7. `contracts/hub/*` `$id` values were changed to `https://anideck.local/...`; they are metadata only and nothing resolves them, but the hub-side copy of the schemas should be revisited when the deploy phase renames the project there.
