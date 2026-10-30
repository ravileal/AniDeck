# anime-tracker

Self-hosted anime library manager — the anime-only successor to the Sonarr flow: AniList
metadata → indexer RSS search (Nyaa / TokyoTosho) → download queue published to the
existing event-hub → Transmission adds the torrent → completion returns through the hub →
the app imports into the library with the same naming Sonarr produces today.

Full plan: `docs/plans/2026-10-27-anime-tracker-v1.md`. Per-task specs: `docs/tasks/`.

**Status: T0.1 skeleton only.** No business logic yet: the five workspace projects are
typed, buildable, tested stubs, and the sandbox stack lives in `infra/sandbox` (T0.2).

## Requirements

- Node ≥ 22 (developed on 26), pnpm ≥ 10, git.
- Docker only for the sandbox stack (`infra/sandbox`), never for the gate.

## Commands

```bash
pnpm install              # install workspace dependencies (creates pnpm-lock.yaml)
pnpm -s gate              # lint + typecheck + test, prints GATE: PASS|FAIL <step>
node scripts/gate.sh      # same gate (also `bash scripts/gate.sh`, `./scripts/gate.sh`)
pnpm nx graph             # project graph (5 projects)
pnpm -s build             # build every project
pnpm -s format:check      # prettier check (pre-commit formats staged files only)
```

`pnpm -s lint`, `pnpm -s typecheck` and `pnpm -s test` fan out through `nx run-many`;
each project declares its targets in its own `project.json`.

## Layout

```
apps/api          @ravileal/anime-tracker-api    NestJS 11, GET /health -> {"status":"ok"}
apps/web          @ravileal/anime-tracker-web    React 18 + Vite + TypeScript
packages/domain   @ravileal/anime-tracker-domain pure entities + queue state machine
packages/indexers @ravileal/anime-tracker-indexers adapter port + Nyaa/TokyoTosho
packages/event-hub @ravileal/anime-tracker-event-hub thin Nest module over @ravileal/event-hub
infra/sandbox     docker-compose stack (owned by T0.2)
scripts           gate.sh, probe-indexers.sh
```

## Decisions taken in T0.1

- **Root package is CommonJS, workspace projects are ESM.** `scripts/gate.sh` has to be
  executable both as a shell script and by `node` (the documented acceptance command).
  Node refuses an unknown extension such as `.sh` inside a `type: module` package, so the
  root `package.json` has no `"type"` field and the gate is a sh/Node polyglot; every
  project under `apps/` and `packages/` sets `"type": "module"` itself.
- **Nx 22 without the Nx daemon or Nx cloud.** `NX_DAEMON=false`/`NX_NO_CLOUD=true` are
  exported by the gate so a run never leaves a resident process behind on the host.
- **No cross-project imports yet.** `tsconfig.base.json` already maps
  `@ravileal/anime-tracker-{domain,indexers,event-hub}` to each package's `src/index.ts`,
  but nothing imports them until P1, when the build/packaging story for the libs is set.
- **`@ravileal/ui@0.1.0`** is declared as a dependency of `apps/web` and installs from the
  public registry (version 0.1.0, the published one; the local repo is 0.1.1, unpublished
  — see plan fact F9). The web app does not use it yet.
- **`docker-compose.yml` at the root is a comment-only stub.** The runnable stack is
  `infra/sandbox/docker-compose.yml` (T0.2); nothing here starts a service.

## Known gaps

- `scripts/probe-indexers.sh` prints `not implemented` and exits 0 — the live probe for
  Nyaa/TokyoTosho arrives with the adapters in T3.2.
- The api and the three packages have no `build` output checked in and no
  publish/packaging configuration; both are decided in P1.
- No auth, no database, no hub wiring: `/health` is the only route.
- CI runs the full matrix (`lint`, `typecheck`, `test`, `format:check`, `build`) on the
  whole workspace; `nx affected` comes with the first feature task.
