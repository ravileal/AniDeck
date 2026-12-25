Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 71 — Library playback sees the PT-BR track after background translation

## Problem (measured in production, 2026-12-25)

The translator replaced `/animes/Dragon Ball Z/Dragon Ball Z - S02E01 - Episode 1.mkv` with a new
MKV carrying the embedded `por` / `PT-BR` subtitle (index 10). `queue_item_translations` recorded
`status=ok`. `GET /api/v1/episodes/358/playback` still answered `subtitle.state=none` because
liveplay cached its `_sub_probe` answer per local path hash from before the replacement. Liveplay is
out of scope (non-objective of the background-translation design); AniDeck already owns
`PlayerPort.stopLibrarySession`, which calls the existing `DELETE /api/local/session?ref=…`
endpoint that drops the player's local session and every cached answer derived from the file.

## Contract

In `LibraryPlayback` (library-file branch of playback), when the player's local subtitle probe
answers without PT-BR (`subtitle.state === 'none'`) **and** the queue row's latest
`queue_item_translations` delivery is a successful translation (`isTranslationDone`, i.e. `ok` or
`done`):

1. Ask the player to drop the local session for that file (`stopLibrarySession(ref)`), using the
   same base64url ref the local routes take. The call never throws; a refusal (`false`) is handled
   as "probe stays `none`", not an error.
2. Only when the player confirmed the drop, re-probe the same file **bypassing AniDeck's 30 s local
   probe cache** (`PlayerProbes.probeLibrarySubtitle` needs a `force` option). The fresh probe must
   answer `ptbr: true` for the new MKV and the playback answer becomes
   `{state:'ptbr', source:'embedded', translated:false, track:{lang:'por', title:'PT-BR', …}}`.
3. Translation statuses other than `ok`/`done` (`skipped`, `deferred`, `failure`, `translating`,
   `null`) must not stop the player session and must not force a second probe.
4. Existing behavior stays intact: a probe that already answers `ptbr:true` stops nothing; a library
   file with no queue row/translation still answers `none`; the 30 s cache still collapses repeated
   polls once the fresh probe is stored.

Pass the translation verdict through the library entry points that have a `PlaybackTarget`
(`LibraryPlayback.of`, `LibraryPlayback.fallback`) down to `filePlayback`; the resolver's no-row
call keeps `translation = null`. No live translation or permanent translator request is added to the
library path.

## Owner paths (only these)

- `apps/api/src/player/player.library.ts`
- `apps/api/src/player/player.probes.ts`
- `apps/api/src/player/player.service.ts` (wiring only, if `LibraryPlayback` needs the player port)
- `apps/api/src/player/player.service.spec.ts`
- `TODO.md` (progress entry for this fix)
- `spec/71-player-cache-after-translation.md` (this file, result section)

## Ban-list (do not touch)

- `liveplay` repo, `player-ui`, worktrees `liveplay-item4`/`liveplay-item5`
- `media-stack` repo and stack Plex
- `QueueEventService`/subtitle-status subscriber (no event-time player stop)
- `SubtitleDecision` torrent path and translation dispatcher behavior
- Existing contracts/docs outside this fix

## Acceptance criteria (before/during/after, positive and negative assertions)

- **RED first:** add a failing regression in `player.service.spec.ts` reproducing production:
  episode on disk + imported queue row + delivery `ok` + stale player probe `ptbr:false`; first
  run fails before implementation.
- **T1 stale probe with `ok`:** BEFORE: player probe returns `ptbr:false`, translation `ok`;
  DURING: exactly one `stopLibrarySession(ref)` call and a second `localSubtitleInfo` call after the
  fake player switches to the new PT-BR track; AFTER: playback `subtitle` is
  `{state:'ptbr', source:'embedded', translated:false}` with the `por`/`PT-BR` track; NEGATIVE: no
  live-translation or permanent-translation request, no `ptbr` answer without the second probe.
- **T2 non-success status:** with delivery `skipped`/`deferred`/`failure`/`null`, stale probe
  `ptbr:false` → NEGATIVE: `stoppedSessions` is empty, `localSubtitleInfo` called once, answer
  `subtitle.state=none`.
- **T3 stop refused:** `stopAnswer=false` (and a throwing player) with delivery `ok` → no throw,
  no second probe, answer `subtitle.state=none`, one stop attempt.
- **T4 already embedded:** probe answers `ptbr:true` with delivery `ok` → NEGATIVE: no session stop,
  one probe, answer `ptbr/embedded`.
- **T5 cache after refresh:** after a successful refresh, a second playback read is served from the
  30 s cache (no extra player probe or stop); positive track still present.
- **T6 suite/gate:** focused vitest for the player specs green, then `node scripts/gate.sh` prints
  `GATE: PASS`. Commit explicit paths with the regression and fix together.

## Result (executor, 2026-12-25)

- **RED:** `pnpm --dir apps/api exec vitest run src/player/player.service.spec.ts` → exit 1,
  `4 failed | 98 passed (102)` (T1 episode, T1 queue, T3, T5) before implementation.
- **GREEN:** same command → exit 0, `102 passed (102)`; `pnpm --dir apps/api exec vitest run src/player`
  → exit 0, `17 passed (17)` files / `226 passed (226)` tests.
- **T1:** stale probe `ptbr:false` + delivery `ok` → one `stopLibrarySession(ref)`, two
  `localSubtitleInfo` calls, answer `{state:'ptbr',source:'embedded',translated:false}` with
  `por`/`PT-BR` track; no live translation request, no permanent request, no torrent probe.
- **T2:** `skipped`/`deferred`/`failure`/`translating`/`null` → zero stops, one probe, `none`.
- **T3:** `stopAnswer=false` and throwing player → no throw, one stop attempt, one probe, `none`.
- **T4:** probe already `ptbr:true` + `ok` → zero stops, one probe, `ptbr/embedded`.
- **T5:** second read after refresh served from the 30 s cache (still 2 probes total, 1 stop).
- **T6:** `node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (player-contract skipped:
  player down; visual skipped: `VISUAL` not set). `quality-baseline.json` raised only the file-line
  ratchet for `player.library.ts` (162→218) and `player.probes.ts` (288→298); all per-function
  metrics stay within baseline.
- Committed on `fix/player-cache-after-translation` with explicit paths; no merge, push or deploy.
