import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

/**
 * The opening frame of `/tv` (T46 §4; rebuilt by S40).
 *
 * `/tv` is the first thing a television shows, so it gets an opening frame of its own: the AniDeck
 * lockup over a dark field, not a spinner for its own sake. Three rules make it behave:
 *
 * - **once per document**, not once per route. `splashShownInDocument` lives for the page load, so
 *   walking `/tv → /tv/series/:id → /tv` does not replay it; a real reload does.
 * - **it leaves when the first listing answers**, but never before `SPLASH_MIN_MS` (a fast LAN would
 *   otherwise show a 40 ms flash) and never after `SPLASH_MAX_MS` (a remote must not be blocked by a
 *   screen that is only decoration). It has no focusable element and `pointer-events: none`, so the
 *   ring underneath keeps working from the first frame.
 * - **the entrance is composited only** (see `tv-splash-*` in `tv.css`): transform and opacity, no
 *   `filter` and no `mask`, because a TV's GPU cannot repaint a full-screen texture at 60 fps.
 *
 * It is also the **first node** of the shell (T51 §4): whatever status text the screen behind it
 * paints — «Carregando…», an api error — comes after it in document order, which is what the
 * viewer's "the splash appeared after «conectando…»" complaint was about.
 */

/** How long the splash stays at minimum, so a fast api does not make it blink. */
export const SPLASH_MIN_MS = 3_000;

/** The hard ceiling: the splash never owns the screen for longer than this. */
export const SPLASH_MAX_MS = 5_000;

/**
 * How long the frame takes to become transparent before it unmounts.
 *
 * The fade lives **inside** the window above, so a fast listing still unmounts the splash at
 * `SPLASH_MIN_MS` — it just starts dissolving `SPLASH_LEAVE_MS` earlier instead of snapping. The
 * number is mirrored by the `.tv-splash` transition in `tv.css`; the test pins the two together.
 */
export const SPLASH_LEAVE_MS = 420;

/**
 * The opening frame's one asset: the AniDeck lockup as vector, exported at 16:9.
 *
 * It is an SVG on purpose. The 640×360 GIF from `design/source` was upscaled to 1080p and read
 * soft; a vector lockup is drawn at the panel's resolution, so the wordmark's edge is as sharp at
 * 1920 as at 4K and no `deviceScaleFactor` can make it worse.
 */
export const TV_SPLASH_ASSET = '/brand/splash-lockup.svg';

/**
 * The mark the webOS shell leaves in the address when it hands the browser over to this app.
 *
 * The shell holds the very same frame for three seconds; without this, the app would replay the
 * entrance and the wordmark would pop back to `opacity: 0` for a fifth of a second — the flash the
 * shared dark field exists to remove. A hash (not a query parameter) so the app's routes never see
 * it.
 */
export const SPLASH_CONTINUED_HASH = '#splash';

/** `true` when this document was opened by the webOS shell, still holding the opening frame. */
function splashContinuesFromShell(): boolean {
  return window.location.hash === SPLASH_CONTINUED_HASH;
}

/**
 * `true` once this document has already opened with the splash. A module-level value (not storage)
 * on purpose: the splash belongs to a page load, and sessionStorage would swallow it on a reload.
 *
 * Read and written by two different functions because React may call a `useState` initialiser twice
 * (StrictMode, and every concurrent render in practice). An initialiser that both reads **and**
 * writes the flag answers `true` on the first call and `false` on the second — the state React keeps
 * is the second one, so the splash was silently swallowed before the first paint. `tvSplashPending`
 * is therefore a pure read; only `markTvSplashShown`, called from an effect, flips it.
 */
let splashShownInDocument = false;

/** Test hook: a suite needs to put the document back to "not opened yet". */
export function resetTvSplashForTests(): void {
  splashShownInDocument = false;
}

/** Pure read: `true` while this document has not opened with the splash yet. */
export function tvSplashPending(): boolean {
  return !splashShownInDocument;
}

/** One-way write, called from an effect — never from render. */
export function markTvSplashShown(): void {
  splashShownInDocument = true;
}

export interface TvSplashProps {
  /** The first listing has answered: the splash may leave (after the minimum display). */
  ready: boolean;
}

/** The opening frame. Mounted by `TvShellPage`; exported so its one-shot behaviour is tested alone. */
export function TvSplash({ ready }: TvSplashProps): ReactElement | null {
  // Pure read of the one-shot flag: no write during render, so a double-invoked initialiser answers
  // the same thing twice and the splash survives StrictMode.
  const [shown] = useState<boolean>(tvSplashPending);
  const [visible, setVisible] = useState(shown);
  // The last `SPLASH_LEAVE_MS` of the frame: still mounted, already transparent.
  const [leaving, setLeaving] = useState(false);
  // `settled` skips the entrance when the webOS shell handed over mid-frame; the argument is a
  // pure read of the address, so StrictMode's double render answers the same twice.
  const [entry] = useState<'play' | 'settled'>(() =>
    splashContinuesFromShell() ? 'settled' : 'play',
  );
  const mountedAt = useRef<number>(0);

  useLayoutEffect(() => {
    mountedAt.current = Date.now();
    // The claim happens after the frame is committed, which is the earliest moment the splash is
    // really on screen. A remount later in the same document reads the flag back as `true` and
    // paints nothing.
    markTvSplashShown();
  }, []);

  useEffect(() => {
    if (!shown || !visible) return undefined;
    const elapsed = Math.max(0, Date.now() - mountedAt.current);
    const budget = Math.max(0, (ready ? SPLASH_MIN_MS : SPLASH_MAX_MS) - elapsed);
    // Two timers, one window: the fade starts `fade` before the budget ends and the unmount keeps
    // its original instant. A ceiling shorter than the fade cannot exist in practice (5 000 ms),
    // but `Math.min` makes the arithmetic total anyway.
    const fade = Math.min(SPLASH_LEAVE_MS, budget);
    const fadeTimer = window.setTimeout(() => setLeaving(true), budget - fade);
    const exitTimer = window.setTimeout(() => setVisible(false), budget);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(exitTimer);
    };
  }, [ready, shown, visible]);

  if (!shown || !visible) return null;

  return (
    <div
      className="tv-splash"
      data-tv-splash
      data-state={leaving ? 'out' : 'in'}
      data-entry={entry}
      aria-hidden="true"
    >
      {/*
        Three layers, each on the compositor: the ambient brand glow, the lockup itself, and the
        diagonal light sweep. Nothing here animates `filter`, `mask` or a layout property — those
        repaint a full-screen texture every frame, which is exactly what a TV cannot do at 60 fps.
      */}
      <div className="tv-splash-glow" />
      <div className="tv-splash-stage" data-tv-splash-stage>
        <div className="tv-splash-lockup">
          <img className="tv-splash-logo" src={TV_SPLASH_ASSET} alt="" decoding="async" />
        </div>
      </div>
      <div className="tv-splash-sweep" />
    </div>
  );
}
