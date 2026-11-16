# T38.1 — The TV watch screen waits on the queue stream

Branch: `feat/tv-watch-sse`.

The TV "assistir enquanto baixa" screen asked
`GET /api/v1/series/:id/episodes/:season/:number/download` every 4 s for up to 2 min
(`WATCH_POLL_INTERVAL_MS = 4_000`, `WATCH_POLL_TIMEOUT_MS = 120_000`): one episode watched before its
import landed cost up to ~30 requests, each one a database read the api had already answered on
another channel. T29.1 made `event: queue` on `GET /api/v1/queue/stream` carry every row of the queue
screen, and a queue row already says everything this wait needs to know.

Decision: **the wait is fed by the stream.** `apps/web/src/tv/watchReadiness.ts`
(`downloadSnapshotFromQueue`) translates an `event: queue` frame into the exact snapshot
`watchPollVerdict` already read (`{state, hasFile}`), so the verdict, the 2 min budget and the player
hand-off are unchanged; only the source of the snapshot moved from a timer to a push.

Owner paths:

- `apps/web/src/tv/watchReadiness.ts` (new) and test — queue row → `TvDownloadSnapshot`
- `apps/web/src/tv/seriesNavigation.ts` — `WATCH_FALLBACK_POLL_MS` replaces
  `WATCH_POLL_INTERVAL_MS`; the budget and `watchPollVerdict` keep their meaning
- `apps/web/src/tv/TvSeriesPage.tsx` — `beginWatch` subscribes to `openQueueStream`
- `apps/web/src/tv/TvSeriesPage.test.tsx` — the new cases
- `docs/contracts.md` — the download route read as initial read + fallback
- this file

Nothing else: no api change, no new endpoint, no dependency, no migration.

## The two facts a row already carries

`downloadSnapshotFromQueue` reads only what `QueueItemDTO` has always answered:

- **`state`** — the row's queue state (`queued`, `published`, `importing`, `imported`, `failed`,
  `cancelled`, `swapped`), which is what the verdict maps to `wait` / `ready` / `failed`.
- **`files[]`** — the library files the importer placed, one entry per episode, so `hasFile` is
  whether this episode's file is already there (`files` is `[]` until the import writes it).

A series, season and episode are matched through `series.id`, `season` and `episodes[]`, never
through the row id: a season pack covers many episodes, and more than one row can cover the same
episode (a retry, a swap, a pack next to a single). The answer therefore never depends on the order
of the list — a row that has the file wins, then a row still in flight, and only then a terminal row.
No pushed row for the episode is `null`, which is exactly what the REST 404 `no_download` meant: still
waiting, never a failure.

## What still runs on a timer, and why

- **The 2 min budget** — one `setTimeout` of `WATCH_POLL_TIMEOUT_MS` for the whole wait. It never
  fetches: it only ends a wait the queue stopped talking about, so a stream that goes quiet cannot
  leave the spinner on screen forever.
- **The fallback poll** — `WATCH_FALLBACK_POLL_MS = 15_000`, armed only while the relay reports the
  hub as `down`/`reconnecting` or the `EventSource` is closed, and disarmed by the first `hub: live`.
  It is a safety net for a stream that is not delivering, not a competing source of truth: it feeds
  `fetchDownloadSnapshot` into the same `settle`, so both paths meet at one verdict.

The wait also opens with **one** `GET …/download` before the first frame, because the stream answers a
connect with a `queue` frame but not before the socket is up, and a row that is already terminal must
not spin until then. After that read, the happy path issues no request at all: a pushed `ready`
re-reads only `/playback` and opens the player.

## Tests

- Web suite green on this branch: 31 files, 534 tests (`pnpm -s exec nx test web`, 15 Nov 2026).
- `apps/web/src/tv/watchReadiness.test.ts` (new): season/episode matching inside `episodes[]`,
  another series/season ignored, a `files` entry read as `hasFile`, an imported row with empty
  `files` still answering `ready` through the verdict, no row answering `null` (`wait`, not a
  failure), and the preference order (has-file → in flight → terminal).
- `apps/web/src/tv/TvSeriesPage.test.tsx` (new cases): a pushed snapshot opens the player without a
  second download read; each of `failed`/`cancelled`/`swapped` stops the spinner on a push; the 2 min
  budget ends the wait and issues no request; the fallback polls at 15 s while the hub is down,
  stops on `hub: live`, and rearms on a closed `EventSource`; a frame with no row for the episode
  keeps the spinner and the subscription open.

## Acceptance pending

- Real TV against the sandbox stack: `/tv/series/:id`, OK on an episode whose download is in flight,
  and the player opening from the push without the download route being called again.
- Kill the api relay with a wait open and prove the fallback: the screen keeps answering
  `GET …/download` on the 15 s clock and the wait still ends at 2 min.
- Kill the hub and prove the `hub: down` path: the relay reports it, the fallback arms from that
  frame, and the first `hub: live` after the hub returns disarms it.
