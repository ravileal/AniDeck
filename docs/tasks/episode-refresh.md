# Episode refresh — parallel lanes

Base branch: `feat/episode-refresh` (worktree `~/projects/.worktrees/anime-tracker-episode-refresh`).
Lanes branch from it and merge back in the order below. The manager resolves the conflicts in the
integration worktree; no lane may merge or push.

## Defaults taken from the owner's request

- UI scope: TV card; shared backend changes apply everywhere. Desktop only where the same data is
  reused.
- Failed EP: exactly two controls — the big circle is **retry**, the single small corner is **info**.
  Other states keep the verbs they already paint.
- Status tags: one visible badge per TV card; the rest of the card stays caption-free (T87). Priority
  when more than one applies: `removendo` > `cancelando` > `falhou` > `baixando`/`processando` >
  `aguardando lançamento`/`pronto para agendar` > `baixado` > `pronto para baixar`.
- Delete: clears file, watch progress, playback verdict, queue/torrent history and blocklist for the
  EP; the episode row stays (`has_file=0`) so the scan/redownload starts clean.
- Watched: only after 10 s of playback position; a seek past 10 s counts.
- Cancel: loading on the corner until the cancel signal lands.
- Monitoring: future EP gets add/remove monitoring icons, using the existing
  `PATCH /api/v1/series/:id/episodes/:season/:number`.
- Watch wait: 2 minutes **without progress** (not a 2-minute total). Progress is a moving transfer
  sample or a phase advance; each one resets the clock.

## Lanes and merge order

1. `lane/api-episode-lifecycle` — `docs/tasks/lane-api-episode-lifecycle.md`
2. `lane/player-progress` — `docs/tasks/lane-player-progress.md`
3. `lane/watch-progress-budget` — `docs/tasks/lane-watch-progress-budget.md`
4. `lane/tv-status-tags` — `docs/tasks/lane-tv-status-tags.md`
5. `lane/tv-card-actions` — `docs/tasks/lane-tv-card-actions.md`

Merge in that order. The conflicts expected are in `StillCard.tsx`, `tvSeries.css`,
`TvSeriesPage.test.tsx` and `TODO.md`; the integration worktree owns the resolution.

## Rules for every lane

- Read `~/AGENTS-DEVELOPMENT.md` in full; TDD with red-before evidence; transitions measured
  before/during/after with positive and negative assertions.
- One writer per worktree; commit on the lane branch only; never push, merge or touch `/opt/stacks`.
- The base main has a known CI flake in `TvSeriesPage.test.tsx` (cancel in flight). The card lane
  fixes it; other lanes run targeted tests and report it instead of masking it.
- Update the lane spec's Resultado and the matching row in `TODO.md`; leave other lanes' rows alone.
- Gate: `node scripts/gate.sh` → `GATE: PASS` before the lane is done. Do not re-record visual or
  tv-nav baselines unless the lane's spec says so.

## Integration

`feat/episode-refresh` receives the five lanes in order; conflicts are resolved by the manager.
After the merge: full suite, `pnpm visual`, `pnpm tv-anim`, `pnpm tv-nav --grep tv-series`, gate, and
a final reviewer per criterion. The result stays on the branch; push/deploy only when the event-hub
session is done.
