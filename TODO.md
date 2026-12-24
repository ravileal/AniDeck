# Task 4: Fallback to the next ranked candidate (and the `already_active` fix)

## Plan
- [x] Step 1: Write failing tests in `coverage.fallback.spec.ts`
- [x] Step 2: Run tests to verify FAIL
- [x] Step 3: Implement `excludeDownloadId` in `GrabService` and `GrabChainOptions`
- [x] Step 4: Implement coverage-aware `swap` in `TorrentSwapService` with `failOnNoCandidate`
- [x] Step 5: Update `QueueCoverageService.checkRow` to delegate to swap on coverage failure
- [x] Step 6: Track `removedForCoverage` hashes in `QueueCoverageService` for sibling rows
- [x] Step 7: Run tests to verify PASS
- [x] Step 8: Run full gate
- [x] Step 9: Commit changes

## Test Cases (from brief)
1. **DBZ row with healthier candidate** — `checkRow` → old row `swapped`, new row `published`, `download.queued` for candidate, old hash NOT in blocklist, different series untouched
2. **No candidate** — old row `failed` with `lastError = pack_missing_episode:8`, no new row, blocklist empty
3. **`already_active` regression** — without `excludeDownloadId` grab would be refused; assert replacement row exists
4. **Sibling row (shared hash, different season)** — after coverage removal, sibling's next `checkRow` returns cached coverage reason (not `torrent_missing`)

# Follow-up: coverage for `downloading` rows ("reanimação")

## Plan
- [x] Step 1: Remove debug logging from watchdog/coverage and fix broken `judge()` edit
- [x] Step 2: Confirm coverage runs before health for `.published` and `downloading` rows
- [x] Step 3: Coverage swap removes old torrent entry-only (`deleteLocalData:false`)
- [x] Step 4: Add tests for downloading rows (missing episode → fallback/fail, complete pack untouched)
- [x] Step 5: Add DBZ season 2 alias to franchise search terms
- [x] Step 6: Update docs (README, architecture, contracts, runbook)
- [x] Step 7: Run full gate (`GATE: PASS`) and commit


# Task 5: Approach 2 — unlabeled whole-series batch coverage (DBZ season-label fix)

## Goal
Coverage/selection comes from the torrent's real file list. An explicitly unlabeled whole-series
batch (release `parsed.season === null`, pack/batch, multiple parsed episodes) with a file list
that carries at most one distinct `Sxx` label is not foreign-season evidence, so season-2 rows
match S01 whole-series files. Explicitly labeled foreign-season releases and multi-season packs
stay strict. Removed-torrent coverage reasons are recomputed per row from the removed snapshot
(no stale per-hash single reason).

## Proof requirements
- Failing regression first: production DBZ shape (season 2 row, release parsed season null,
  291 S01 files, E08 absent, E18 duplicated as S01E018/S01E18) covers requested 1/2/7/9, marks 8
  missing, marks 18 ambiguous; explicitly labeled foreign-season release still fails; multi-season
  file list stays strict; removed hash recomputes per-row reason (present sibling episode not failed
  with another row's missing episode).
- Executor alignment: optional additive `season_agnostic` field on `download.queued.v1` and
  `download.files-selected.v1` (episodes shape), measured payload from API; `episode_file_indices`
  honours it only when the real file list has <=1 distinct `Sxx` label; all 20 pinned shell cases
  still pass plus single-label positive and multi-label negative cases.
- Focused API + shell tests green; full `node scripts/gate.sh` prints `GATE: PASS`.

## Plan
- [x] Step 1: Add RED regression tests in `pack-coverage.spec.ts` and `coverage.fallback.spec.ts`
- [x] Step 2: Implement pure unlabeled-batch rule + single-label guard in `releases.parsed.ts`, shared matcher, `pack-coverage.ts`, `transmission.wanted.ts`
- [x] Step 3: Wire release context in `QueueCoverageService` (inject `RELEASE_REPOSITORY`), replace stale per-hash reason cache with removed file-list snapshot per-row recomputation
- [x] Step 4: Wire release context in `QueueLifecycleService` reselect, preview files, grab/retry payloads, extend/recompute `download.files-selected` payloads; add `season_agnostic` DTO + contract schemas/docs
- [x] Step 5: Align `media-stack` executor `episode_file_indices` + callers + tests; preserve all pinned season tests
- [x] Step 6: Update docs/spec 62 scope note, focused tests, full gate (`GATE: PASS`), commit explicit paths, clean up worktree
- [x] Step 7: Deploy `latest` + fix through approved hub pipeline and verify production
