# Pack Coverage & Fallback (DBZ) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a selected release's REAL file list cannot serve the episodes a queue row asked for (episode missing, or duplicated/ambiguous), stop the row from sticking in `published`: remove only the paused torrent, fall back to the next ranked candidate, and otherwise end the row in `failed` with a legible reason — without touching any other torrent, episode, season or series.

**Architecture:** API-only. The executor already narrows files against the real list and leaves the torrent PAUSED when an episode has no file (`transmission-add.sh` → `narrow-failed: no-file`, exit 3), but it never tells the api, so the row stays `published` forever. This plan adds a coverage pass to the api: read the torrent's real file list (`TransmissionClient.listFiles`), classify it against the row's requested episodes with the shared matcher, and on a coverage failure remove the paused torrent, exclude that hash for those episodes only (row-local, never a global blocklist), grab the next ranked candidate, or end the row `failed`. Two latent bugs the matrix exposed are fixed because the fallback depends on them: the swap/fallback grab is refused by `rejectEpisodeAlreadyActive` (the row being replaced is itself still active), and `recomputeWantedAfterTerminal` removes a shared torrent season-scoped while cancel is hash-wide.

**Tech Stack:** TypeScript/NestJS (api), `packages/domain` (queue state machine), existing `TransmissionClient`/`selectedFileIndices`/`fileNamesEpisode`/`selectBestReleaseForEpisode`, Vitest + the fake Transmission harness (`tests/fake-transmission/`, `apps/api/test/queue/fake-transmission*.spec.ts`).

**Spec:** this plan is its own spec (no separate design doc). It argues from the measured production case (release `1147`, `[King Cold] Dragon Ball Z 1-291`, 291 files / 290 unique episodes / E08 missing / E18 duplicated, torrent paused at 0%, row stuck `published`, hub delivery `permanent_failure`) and from the approved design decisions recorded in `docs/superpowers/plans/2026-12-22-fake-transmission-server.md` §"Próximo plano".

**Dependency:** branches from `feat/fake-transmission` (the harness this plan's tests run on). Implement after that branch is reviewed/merged, or in a worktree based on it.

## Global Constraints

- Deploy/publish is the hub pipeline only; no `docker build/compose up`, no live compose/.env edits, no GitHub Actions deploy. This plan changes api source + tests + docs only.
- `download.queued` stays durable through `queue_outbox` (spec 59): never publish outside the outbox, never mark `delivered` without a numeric event id, never clear a pending outbox outside its transaction, never move a row out of `cancelled`.
- Never add a global/series-wide blocklist row for a transient coverage failure; exclusion is row-local (this row's fallback only).
- Preserve the current ranking/score exactly (verdict rank, `HEALTH_ORDER_BONUS=32` for seeders ≥ 10, seeders, fetchedAt, id; `seeders === 0` is dead). Do not penalize packs; do not change the PT-BR preference.
- Isolation is a hard invariant, proven by the harness: acting on one torrent/row/episode/season/series never changes another torrent's state, files, wanted flags or labels, nor another row.
- Names/flags/routes/events/logs in English; conversation in Portuguese. Bug fixes ship with a test that fails before and passes after.
- `node scripts/gate.sh` must print `GATE: PASS` before done.

## Review Focus (failure modes the spec implies; each gets a test in the owning task)

1. **Torrent not added yet / metadata not ready** — `listFiles` returns `[]`; the row must NOT be failed for coverage (the executor is still working). Test: row stays `published`, no transition, no removal.
2. **Episode present** — a pack that really serves every requested episode is untouched (no false positive). Test: complete season pack stays `published`, zero torrent ops.
3. **Duplicate that a version rule resolves** — `S01E01.mkv` + `S01E01v2.mkv` is NOT ambiguous (highest version wins); a genuine two-distinct-file duplicate IS ambiguous. Test: both cases.
4. **Shared torrent across episodes/seasons** — a coverage failure on one row must not remove a torrent another active row still needs. Test: sibling row + torrent survive.
5. **Fallback finds nothing** — the row ends `failed` with a legible reason, never stays `published`, never writes a global blocklist. Test: `failed` + reason + empty blocklist.
6. **The replaced row's own episode** — the fallback grab must not be refused by `already_active` against the row being replaced. Test: fallback creates the replacement row.
7. **Another series/episode grabbing during a coverage failure** — its `download.queued` still publishes. Test: (already pinned by the harness safety matrix; extend if the coverage path changes it).

---

## Architecture decision (flag for review)

**Chosen: API-only coverage validation.** The api reads the real file list and classifies it. Rationale: (a) the approved design's actions are all api-side (remove the paused torrent, exclude the hash per-episode, mark the row `failed`, fall back); (b) the harness already drives the real `TransmissionClient`/watchdog/swap over HTTP, so every branch is testable without a real client; (c) no cross-repo change to `media-stack` and no new event-hub topic/route, so it ships through the api pipeline.

**Rejected alternative (executor-reported coverage):** have `transmission-add.sh` publish a structured `download.coverage-failed` event on `narrow-failed`. Earlier detection and one source of truth, but it needs a `media-stack` change + a new `AppTopic` + hub routing + an api subscriber, and the harness would not cover the reporting leg. Kept as a future optimization, not this plan.

**Open sub-decisions made here (review can override):**
- **Trigger:** the watchdog pass (the existing periodic in-flight actor). Coverage is checked for rows whose torrent is present with a non-empty file list; a coverage failure is a definitive verdict that preempts the health/strike path for that row.
- **Ambiguity version rule:** two files for one episode are ambiguous UNLESS their basenames are identical except for a trailing `vN` version marker, in which case the highest `vN` (or the un-suffixed original when all are `vN`) is the single cover and the rest are ignored. Any other multi-file episode is ambiguous → coverage failure.
- **Outcome on coverage failure:** candidate found → the row is `swapped` and the candidate grabbed through the existing chain (reuse `TorrentSwapService`); no candidate → the row is `failed` with `lastError = pack_missing_episode:<n>` (or `pack_ambiguous_episode:<n>`).
- **Season×hash removal:** align `recomputeWantedAfterTerminal` to cancel — the REMOVE decision is hash-wide (a sibling season still active keeps the torrent), while the republished wanted union stays season-scoped.

## File Structure

| Path | Responsibility | Change |
| --- | --- | --- |
| `apps/api/src/queue/pack-coverage.ts` | Pure `classifyCoverage(files, targets)` → `{ covered, missing, ambiguous }` using the shared matcher + the version rule | Create |
| `apps/api/src/queue/coverage.service.ts` | `QueueCoverageService.checkRow(row)`: read files, classify, on failure remove the paused torrent + fail or delegate to swap | Create |
| `apps/api/src/queue/torrent-watchdog.service.ts` | Call the coverage check for due in-flight rows; a coverage verdict preempts health for that row | Modify |
| `apps/api/src/queue/torrent-swap.service.ts` | Accept a coverage reason + pass `excludeDownloadId` so the replacement grab is not refused by `already_active`; legible `failed` reason when no candidate | Modify |
| `apps/api/src/queue/grab.service.ts` | `rejectEpisodeAlreadyActive` honours an optional `excludeDownloadId` (the row being replaced) | Modify |
| `apps/api/src/queue/active-episodes.ts` | `recomputeWantedAfterTerminal` removal decision becomes hash-wide | Modify |
| `apps/api/test/queue/pack-coverage.spec.ts` | Unit tests for `classifyCoverage` | Create |
| `apps/api/test/queue/coverage.fallback.spec.ts` | End-to-end coverage→fallback→failed over the fake harness | Create |
| `apps/api/src/queue/wanted-recompute.spec.ts` | Extend with the season×hash removal cases | Modify |
| `TODO.md`, `README.md`/`docs/architecture.md` (queue section), `spec/<n>-*.md` | Tracking + docs + spec | Modify/Create |

---

### Task 1: Worktree, spec and TODO

**Files:**
- Create: `spec/<next>-pack-coverage-fallback.md`
- Modify: `TODO.md`
- Create (copy): this plan into the worktree

**Interfaces:** none (setup).

- [ ] **Step 1: Create the worktree from `feat/fake-transmission`**

```bash
git -C /home/ravi/projects/AniDeck worktree add -b feat/pack-coverage-fallback \
  /home/ravi/projects/.worktrees/AniDeck-coverage feat/fake-transmission
```
Expected: worktree on `feat/pack-coverage-fallback` containing the harness.

- [ ] **Step 2: Write the spec + append a `## Pack Coverage & Fallback` section to `TODO.md`** with items `PC-1`..`PC-8` (one per task below), all `status: pending`. The spec opens with the line `Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de começar.` and records the goal, the owner paths, the ban-list (no global blocklist, no production event-contract change, no deploy) and the acceptance criteria.

- [ ] **Step 3: Commit (docs only)**

```bash
git add TODO.md spec/<next>-pack-coverage-fallback.md docs/superpowers/plans/2026-12-22-pack-coverage-fallback.md
git commit -m "docs: plan pack coverage and fallback"
```

---

### Task 2: `classifyCoverage` (pure)

**Files:**
- Create: `apps/api/src/queue/pack-coverage.ts`
- Test: `apps/api/test/queue/pack-coverage.spec.ts`

**Interfaces:**
- Consumes: `TorrentFile` (`{index,name,size,bytesCompleted,wanted}`) from `transmission.port.ts`; `fileNamesEpisode` from `scoring.preview.pack.ts`; `EpisodeFileTarget` (`{season, episodes}`) from `transmission.wanted.ts`.
- Produces:
  - `interface CoverageVerdict { covered: number[]; missing: number[]; ambiguous: Array<{ season: number; episode: number; indices: number[]; chosen: number | null }> }`
  - `classifyCoverage(files: readonly TorrentFile[], targets: readonly EpisodeFileTarget[]): CoverageVerdict`
  - `coverageReason(v: CoverageVerdict): string | null` → `pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>` / `null` when clean.

Rules (match the approved design):
- For each target `(season, episode)`, collect the indices whose basename `fileNamesEpisode(name, episode, season)`.
- 0 files → `missing`.
- 1 file → `covered`.
- ≥2 files → apply the version rule: if every candidate basename equals one basename except for a trailing `vN` (or none), the highest `vN` (un-suffixed counts as `v1`) is `chosen` and the episode is `covered` by that single index; otherwise the episode is `ambiguous` with `chosen: null`.
- `covered`/`missing`/`ambiguous` are disjoint; a duplicate file never counts as coverage for a DIFFERENT missing episode.

- [ ] **Step 1: Write the failing tests** — `pack-coverage.spec.ts` with `node`-style Vitest cases: single covered; missing E08; E18 `v2` duplicate resolved to the highest version; two-distinct-file duplicate → ambiguous; a duplicate does not cover another episode; the DBZ shape (291 files → E08 missing, E18 ambiguous-or-resolved per the rule) using a fixture file list; `coverageReason` strings.

- [ ] **Step 2: Run to verify it fails** — `pnpm -s exec nx test api -- --run test/queue/pack-coverage.spec.ts` → FAIL (module missing).

- [ ] **Step 3: Implement `pack-coverage.ts`** per the rules above (pure, no I/O).

- [ ] **Step 4: Run to verify it passes** → PASS.

- [ ] **Step 5: Commit** — `git add apps/api/src/queue/pack-coverage.ts apps/api/test/queue/pack-coverage.spec.ts && git commit -m "feat(api): classify torrent file-list coverage"`.

---

### Task 3: Coverage failure ends the row legibly (no global blocklist)

**Files:**
- Create: `apps/api/src/queue/coverage.service.ts`
- Test: `apps/api/test/queue/coverage.fallback.spec.ts`

**Interfaces:**
- Consumes: `classifyCoverage`/`coverageReason` (Task 2); `TransmissionPort.listFiles`/`removeTorrent`; `QueueRepository.transition`/`findById`; `activeEpisodesForHash` (the row's requested set for a shared hash); `EpisodeFileTarget`.
- Produces: `QueueCoverageService` with `checkRow(item: QueueItem): Promise<CoverageOutcome>` where `CoverageOutcome = { status: 'ok' | 'not_ready' | 'failed' | 'ambiguous'; reason?: string }`. `not_ready` when `listFiles` is `[]` (torrent/metadata absent) — never a failure.

Behaviour for one row:
1. `files = await transmission.listFiles(hash)`; if `files.length === 0` → `not_ready` (no transition, no removal).
2. `targets = [{ season: item.season, episodes: item.episodes }]` (the hash-wide union when siblings share the hash — use `activeEpisodesForHash` for the season so a shared pack is judged on what is still asked of it).
3. `v = classifyCoverage(files, targets)`.
4. `v.missing` or un-resolved `v.ambiguous` non-empty → `reason = coverageReason(v)`; remove ONLY this torrent with `transmission.removeTorrent(hash, false)` (paused, 0% — entry-only, payload kept as cache); the row is then failed/swapped by Task 4. Otherwise `ok`.

- [ ] **Step 1: Write the failing tests** — over the fake harness (`startFakeTransmissionServer` + `createQueueTestApp({env:{TRANSMISSION_URL}})`): DBZ preset row → `checkRow` returns `failed` with `pack_missing_episode:8`, the paused torrent is removed (`deleteLocalData:false`), `blocklist` table stays empty, a neighbour torrent/row in the same fake is byte-identical (snapshot before/after). Plus: metadata-delayed/`present:false` → `not_ready`, no transition; complete pack → `ok`, zero torrent ops.

- [ ] **Step 2: Run to verify it fails** → FAIL.

- [ ] **Step 3: Implement `coverage.service.ts`** (inject `TRANSMISSION_PORT`, `QUEUE_REPOSITORY`; register in `queue.providers.ts`/`app.module.ts`).

- [ ] **Step 4: Run to verify it passes** → PASS.

- [ ] **Step 5: Commit** — `git add apps/api/src/queue/coverage.service.ts apps/api/test/queue/coverage.fallback.spec.ts apps/api/src/queue/queue.providers.ts apps/api/src/app.module.ts && git commit -m "feat(api): fail rows whose torrent cannot serve the episodes"`.

---

### Task 4: Fallback to the next ranked candidate (and the `already_active` fix)

**Files:**
- Modify: `apps/api/src/queue/grab.service.ts` (`rejectEpisodeAlreadyActive` + chain options)
- Modify: `apps/api/src/queue/torrent-swap.service.ts` (coverage reason + `excludeDownloadId` + legible `failed`)
- Modify: `apps/api/src/queue/coverage.service.ts` (delegate to swap on coverage failure)
- Test: `apps/api/test/queue/coverage.fallback.spec.ts` (extend)

**Interfaces:**
- `GrabChainOptions` gains `excludeDownloadId?: string`. `grab()` passes it to `rejectEpisodeAlreadyActive(seriesId, season, requested, excludeDownloadId)`, which skips the row with that id when checking `findActiveByEpisode`.
- `TorrentSwapService.swap(item, health, opts?: { reason?: BadTorrentHealthVerdict | 'coverage'; excludeDownloadId?: string })`; on no candidate it transitions the row `failed` with `lastError = opts.coverageReason ?? NO_HEALTHY_PEERS` instead of keeping it, when `opts.failOnNoCandidate` is true.
- `QueueCoverageService` on a coverage failure calls the swap service with `excludeDownloadId = item.id` and the coverage reason.

- [ ] **Step 1: Write the failing tests** — DBZ row with a stored healthier candidate covering E08 (title names the series, `verdict accepted`, `parsed.episodes` includes 8, seeders ≥ 10): `checkRow` → the old row ends `swapped`, a new row for the candidate is `published`, `download.queued` published for the candidate hash, the old hash is NOT in `blocklist`, and a different series' torrent/row in the same fake is untouched. Second case: no candidate → old row `failed` with `lastError = pack_missing_episode:8`, no new row, blocklist empty. Third: the `already_active` regression — without `excludeDownloadId` the grab would be refused, so assert the replacement row exists.

- [ ] **Step 2: Run to verify it fails** → FAIL.

- [ ] **Step 3: Implement** the `excludeDownloadId` thread-through + the swap coverage branch. Keep the keep-instead-of-fail contract for the HEALTH path unchanged; only the coverage path fails on no candidate.

- [ ] **Step 4: Run to verify it passes** → PASS. Also re-run the harness safety matrix (`fake-transmission.safety.spec.ts`) — its swap characterization test must be updated to the new coverage-aware behaviour (it currently pins "keeps the torrent"); update it with a comment explaining the coverage path now fails/swaps instead.

- [ ] **Step 5: Commit** — explicit paths.

---

### Task 5: Wire the coverage check into the watchdog

**Files:**
- Modify: `apps/api/src/queue/torrent-watchdog.service.ts`
- Test: `apps/api/test/queue/coverage.fallback.spec.ts` (extend) + `apps/api/src/queue/torrent-watchdog.service.spec.ts`

**Interfaces:**
- `TorrentWatchdogService` injects `QueueCoverageService`; in `judge` (or a pre-step in `runOnce`), for each due in-flight row whose `listFiles` is non-empty, run `checkRow`; a `failed`/`ambiguous` outcome short-circuits the health judgement for that row (the coverage verdict is definitive).

- [ ] **Step 1: Write the failing tests** — a `published` row on the DBZ preset, watchdog enabled (`TORRENT_WATCHDOG=1`, strikes/min-age 0), health probe answering `healthy` (the swarm IS healthy) → the coverage path still fails the row (proving coverage preempts health). And a `not_ready` row (metadata delayed) is left untouched by a pass.

- [ ] **Step 2: Run to verify it fails** → FAIL.

- [ ] **Step 3: Implement** the watchdog integration (coverage check before/alongside the health probe; coverage verdict wins).

- [ ] **Step 4: Run to verify it passes** → PASS.

- [ ] **Step 5: Commit** — explicit paths.

---

### Task 6: Season×hash removal alignment

**Files:**
- Modify: `apps/api/src/queue/active-episodes.ts` (`recomputeWantedAfterTerminal`)
- Test: `apps/api/src/queue/wanted-recompute.spec.ts` (extend)

**Interfaces:**
- The REMOVE branch fires only when NO active row shares the hash in ANY season (hash-wide), matching cancel's `activeRowsForHash(queue, hash)`; the republish branch keeps the season-scoped union (`activeEpisodesForHash(queue, hash, season)`).

- [ ] **Step 1: Write the failing tests** — shared-hash-two-seasons: row S01 terminal while S02 active → the torrent is NOT removed (sibling season keeps it) and nothing is republished for the dead season; both seasons terminal → removed once with `deleteLocalData:false`. Port the harness safety spec's characterization case to the corrected behaviour.

- [ ] **Step 2: Run to verify it fails** → FAIL.

- [ ] **Step 3: Implement** the hash-wide removal guard.

- [ ] **Step 4: Run to verify it passes** → PASS.

- [ ] **Step 5: Commit** — explicit paths.

---

### Task 7: Docs

**Files:**
- Modify: `README.md` / `docs/architecture.md` (queue + watchdog sections), `docs/contracts.md` (if the `failed` reasons are enumerated), `TODO.md`
- Create: nothing new beyond the spec

- [ ] **Step 1: Document** the coverage pass, the new `failed` reasons (`pack_missing_episode`, `pack_ambiguous_episode`), the version rule, the per-episode (row-local) exclusion, and the season×hash removal alignment. Note the executor's `narrow-failed` remains the wire-level safety net (torrent left paused) and the api coverage pass is the source of truth for the row.

- [ ] **Step 2: Commit** — explicit paths.

---

### Task 8: Verify, gate and final commit

- [ ] **Step 1: Focused suites** — `pnpm -s exec nx test api -- --run test/queue/pack-coverage.spec.ts test/queue/coverage.fallback.spec.ts` and the harness specs; record real numbers in `TODO.md`.

- [ ] **Step 2: Full gate** — `node scripts/gate.sh` → `GATE: PASS`; `git diff --check` clean.

- [ ] **Step 3: Update `TODO.md`** (PC-1..PC-8 → done, measured numbers) and commit with explicit paths. No push/merge/deploy.

---

## Acceptance criteria

- [ ] `classifyCoverage` is pure, unit-tested, and resolves version duplicates while flagging genuine ambiguity; a duplicate never covers a different episode.
- [ ] A row whose torrent is missing a requested episode no longer stays `published`: it ends `failed` with `pack_missing_episode:<n>` (or `swapped` to a real candidate), the paused torrent is removed entry-only, and NO global/series blocklist row is written.
- [ ] `not_ready` (torrent/metadata absent) never fails a row; a complete pack is never touched.
- [ ] The fallback grab is not refused by `already_active` against the row being replaced (regression-tested).
- [ ] The watchdog coverage verdict preempts a healthy-swarm health verdict for the same row.
- [ ] `recomputeWantedAfterTerminal` no longer removes a shared torrent while another season is active; cancel and recompute agree (hash-wide removal).
- [ ] Every isolation invariant from the harness safety matrix still holds (operating on one torrent/row/episode/season/series leaves the others byte-identical); the matrix's swap characterization is updated to the new coverage-aware behaviour with a comment.
- [ ] Ranking/score unchanged; `download.queued` still durable via `queue_outbox`; `node scripts/gate.sh` → `GATE: PASS`; no production event-contract, compose or deploy change; no push/merge/deploy.
