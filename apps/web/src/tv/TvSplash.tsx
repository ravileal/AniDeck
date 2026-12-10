import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

/**
 * The opening frame of `/tv` (T46 §4; rebuilt by S40; choreographed against S41's GIF).
 *
 * `/tv` is the first thing a television shows, so it gets an opening frame of its own: the AniDeck
 * lockup over a dark field, not a spinner for its own sake. Four rules make it behave:
 *
 * - **once per document**, not once per route. `splashShownInDocument` lives for the page load, so
 *   walking `/tv → /tv/series/:id → /tv` does not replay it; a real reload does.
 * - **it leaves when the first listing answers**, but never before `SPLASH_MIN_MS` (a fast LAN would
 *   otherwise show a 40 ms flash) and never after `SPLASH_MAX_MS` (a remote must not be blocked by a
 *   screen that is only decoration). It has no focusable element and `pointer-events: none`, so the
 *   ring underneath keeps working from the first frame.
 * - **the entrance is composited only** (see `tv-splash-*` in `tv.css`): transform and opacity, no
 *   `filter` and no `mask`, because a TV's GPU cannot repaint a full-screen texture at 60 fps.
 * - **the movement is the supplied one** (`design/source/splash.gif`): the camera pushes into the
 *   mark, the two halves of the wordmark slide under it and ghost out, and the three cards of the
 *   deck fan out to the left in the last ~0.8 s. The beats were measured off the GIF, not invented:
 *   the whole lockup is 516 px wide at 0.0 s, 465 at 1.1 s, 394 at 1.5 s, 173 at 2.1 s and 197 at
 *   2.9 s, and the mark itself grows 1 → 1.106 (135.6 → 150 px of a 360 px frame).
 *
 * The lockup is **one asset in three windows** instead of three assets: `splash-lockup.svg` paints
 * the wordmark «Ani», the mark and the wordmark «eck», and each window shows only its slice through
 * `clip-path`. That is what lets the words leave while the mark stays without a second file, an
 * inlined SVG or a `<use>`; the same three windows are what the webOS shell can reuse, because it
 * ships the same asset and cannot inline SVG inside its own document.
 *
 * It is also the **first node** of the shell (T51 §4): whatever status text the screen behind it
 * paints — «Carregando…», an api error — comes after it in document order, which is what the
 * viewer's "the splash appeared after «conectando…»" complaint was about.
 */

/** How long the splash stays at minimum, so a fast api does not make it blink. */
export const SPLASH_MIN_MS = 3_000;

/**
 * The minimum when the webOS shell already played the whole frame (`#splash`).
 *
 * The shell holds the reference's three seconds and hands over on its last frame; the app opens on
 * that same frame, so a second three-second minimum would keep a still image on the screen for
 * another three. It only needs to stay until the shelf answers — the `ready` prop is that floor —
 * and `SPLASH_MAX_MS` still caps it when the api never answers. `SPLASH_LEAVE_MS` is the echo the
 * fade needs, so the frame is on screen just long enough to dissolve out of it.
 */
export const SPLASH_SETTLED_MS = 420;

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
    // Handed over by the shell: the frame is already the last one, so the floor is the shelf's
    // `ready`, not the app's own three seconds.
    const minimum = entry === 'settled' ? SPLASH_SETTLED_MS : SPLASH_MIN_MS;
    const budget = Math.max(0, (ready ? minimum : SPLASH_MAX_MS) - elapsed);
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
  }, [ready, shown, visible, entry]);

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
        The frame is one field and one lockup, like the reference: the GIF has no glow, no grain and
        no sweep, so the splash paints none. Everything that moves is a transform or an opacity.
      */}
      <div className="tv-splash-stage" data-tv-splash-stage>
        <div className="tv-splash-lockup">
          {/* The deck fans out from behind the mark in the last 0.8 s; it paints under everything. */}
          <div className="tv-splash-cards" aria-hidden="true">
            <span className="tv-splash-card" data-card="3" />
            <span className="tv-splash-card" data-card="2" />
            <span className="tv-splash-card" data-card="1" />
          </div>
          {/*
            One asset, three windows. The words are painted first so the mark covers them as they
            slide under it, exactly like the GIF. Each word rides inside a fixed window clipped at
            the mark's own edge (`tv.css`): the image slides, the window does not, so a letter
            vanishes at the D's edge instead of showing through the mark or emerging past it.
          */}
          <div className="tv-splash-window" data-splash-window data-splash-side="ani">
            <img
              className="tv-splash-logo"
              data-splash-layer="words"
              data-splash-side="ani"
              src={TV_SPLASH_ASSET}
              alt=""
              decoding="async"
            />
          </div>
          <div className="tv-splash-window" data-splash-window data-splash-side="eck">
            <img
              className="tv-splash-logo"
              data-splash-layer="words"
              data-splash-side="eck"
              src={TV_SPLASH_ASSET}
              alt=""
              decoding="async"
            />
          </div>
          <img
            className="tv-splash-logo"
            data-splash-layer="mark"
            src={TV_SPLASH_ASSET}
            alt=""
            decoding="async"
          />
        </div>
      </div>
    </div>
  );
}
