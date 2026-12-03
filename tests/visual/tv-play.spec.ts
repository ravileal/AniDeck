import { test } from '@playwright/test';
import { visualContract } from './screen';

/**
 * `/tv/play` — the player route (T38).
 *
 * ## What is measured: the route's own state
 *
 * The player is *mounted from navigation state*: `/tv/play` on its own has no episode to play, and
 * the screen's documented behaviour for exactly that case (a reload, a bookmark, a hand-written
 * URL) is a sentence and a way back. That is a real state of the route, it is deterministic, and
 * it is what this contract pins — the notice and its button, in the full-bleed `[data-tv-play]`
 * shell.
 *
 * ## What is not: the mounted player
 *
 * See the skipped test below: with the player's own UI up, the screen is a `<video>` fed by an HLS
 * stream from the player origin, and this harness aborts every origin but the dev server. The skip
 * is deliberate and stated, not a hole that looks like coverage.
 */
visualContract({
  name: 'tv-play (sem estado de reprodução)',
  route: '/tv/play',
  anchor: '.tv-play-notice-text',
  grid: null,
  boxes: {
    play: '[data-tv-play]',
    host: '[data-tv-play-host]',
    notice: '.tv-play-notice',
    text: '.tv-play-notice-text',
    back: '.tv-play-back',
  },
});

/**
 * The player surface itself — **skipped on purpose**.
 *
 * The route only mounts the player from `location.state` carrying a `/playback` answer whose
 * `playerUrl` is the player's own origin (`192.168.1.12:8498` in the sandbox). The player library
 * then paints its bar, its buffer state and its "próximo episódio" pill from *media events* of a
 * live HLS stream, and this harness aborts every request that is not the dev server — by design,
 * so no poster and no segment can make a measurement depend on the network.
 *
 * There is therefore no deterministic state to record: a fake `<video>` would paint a black shell
 * with no bar, and a recorded black shell would be a baseline that certifies nothing. Covering the
 * player needs a stub HLS server plus a fixture of the player's media timeline — a different
 * harness, not a different selector. Until then this test says so out loud instead of letting the
 * route look covered by the notice above.
 */
test.skip('/tv/play monta o player (precisa de stream HLS determinístico)', async () => {
  // Intentionally empty: the skip is the deliverable (see the comment above).
});
