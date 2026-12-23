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

