import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement, RefObject } from 'react';

/**
 * Host fullscreen control for `/play` (spec 84).
 *
 * The library's TV mode deliberately paints no fullscreen button (`tv: true`, T40 §2), and the
 * desktop library's own button is not present in the TV mount. The route owns this control for
 * every layout instead: it asks the browser to fullscreen the `.tv-play` container itself, so the
 * player, the notice and this button share the same fullscreen box, and it mirrors the state from
 * the document's `fullscreenchange` events (including an Esc/F11 exit the button never saw).
 */

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

const fullscreenElementOf = (doc: Document): Element | null => {
  const full = doc as FullscreenDocument;
  return doc.fullscreenElement ?? full.webkitFullscreenElement ?? null;
};

const asThenable = (result: Promise<void> | void): Promise<void> | null =>
  result !== undefined && typeof (result as Promise<void>).then === 'function'
    ? (result as Promise<void>)
    : null;

/**
 * Tracks the player's own idle state (spec 85).
 *
 * The library hides its OSD after 5 s of playback without activity by toggling `is-idle` on the
 * `.pl-stage` element it paints inside the host. The host's button is a sibling of the player, so
 * it reads that class instead of owning a second timer: it hides and returns with the OSD, on the
 * same activity signal (`pointermove` on the stage, a consumed key, focus inside the host).
 */
export function usePlayerIdle(hostRef: RefObject<HTMLElement | null>, active: boolean): boolean {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    if (!active) {
      setIdle(false);
      return;
    }
    const host = hostRef.current;
    if (host === null) return;

    const read = (): boolean =>
      host.querySelector('.pl-stage')?.classList.contains('is-idle') ?? false;
    const sync = (): void => setIdle(read());
    sync();

    const observer = new MutationObserver(sync);
    observer.observe(host, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, [active, hostRef]);

  return idle;
}

export interface PlayerFullscreen {
  isFullscreen: boolean;
  toggle: () => void;
  request: () => void;
}

export function usePlayerFullscreen(containerRef: RefObject<HTMLElement | null>): PlayerFullscreen {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    const sync = (): void => {
      setIsFullscreen(fullscreenElementOf(document) === containerRef.current);
    };
    sync();
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, [containerRef]);

  const runAction = useCallback(
    (kind: 'toggle' | 'request'): void => {
      const container = containerRef.current;
      if (container === null || busyRef.current) return;

      const doc = document as FullscreenDocument;
      const fullContainer = container as FullscreenElement;
      const exit =
        typeof doc.exitFullscreen === 'function'
          ? (): Promise<void> | void => doc.exitFullscreen()
          : typeof doc.webkitExitFullscreen === 'function'
            ? (): Promise<void> | void => doc.webkitExitFullscreen?.()
            : null;
      const request =
        typeof fullContainer.requestFullscreen === 'function'
          ? (): Promise<void> | void => fullContainer.requestFullscreen()
          : typeof fullContainer.webkitRequestFullscreen === 'function'
            ? (): Promise<void> | void => fullContainer.webkitRequestFullscreen?.()
            : null;

      const action =
        kind === 'request' ? request : fullscreenElementOf(document) === null ? request : exit;
      if (action === null) return;

      busyRef.current = true;
      const settle = (): void => {
        busyRef.current = false;
        setIsFullscreen(fullscreenElementOf(document) === containerRef.current);
      };
      try {
        const pending = asThenable(action());
        if (pending === null) settle();
        else void pending.then(settle, settle);
      } catch {
        settle();
      }
    },
    [containerRef],
  );

  const toggle = useCallback((): void => runAction('toggle'), [runAction]);
  const request = useCallback((): void => runAction('request'), [runAction]);

  return { isFullscreen, toggle, request };
}

const GLYPH = {
  width: 22,
  height: 22,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const;

/** Expand: four corners pointing outwards. */
function EnterFullscreenIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </svg>
  );
}

/** Compress: four corners pointing inwards. */
function ExitFullscreenIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    </svg>
  );
}

function BackIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

/** App-only back control near the title (replaces fullscreen button in app runtime). */
export function TvPlayBackButton({
  idle,
  onBack,
  integrated = false,
}: {
  idle: boolean;
  onBack: () => void;
  /** When rendered inside the player's top bar, use inline layout instead of overlay. */
  integrated?: boolean;
}): ReactElement {
  return (
    <button
      type="button"
      className={`tv-play-back-btn${integrated ? ' is-integrated' : ''}`}
      aria-label="Voltar"
      title="Voltar"
      data-idle={idle ? 'true' : 'false'}
      aria-hidden={idle ? 'true' : undefined}
      tabIndex={idle ? -1 : 0}
      onClick={onBack}
    >
      <BackIcon />
    </button>
  );
}

export function TvPlayFullscreenButton({
  isFullscreen,
  idle,
  onToggle,
}: {
  isFullscreen: boolean;
  /** Mirrors the player's OSD (`is-idle` on `.pl-stage`); the CSS hides the button in that state. */
  idle: boolean;
  onToggle: () => void;
}): ReactElement {
  const label = isFullscreen ? 'Sair da tela cheia' : 'Tela cheia';
  return (
    <button
      type="button"
      className="tv-play-fullscreen"
      aria-label={label}
      title={label}
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      data-idle={idle ? 'true' : 'false'}
      aria-hidden={idle ? 'true' : undefined}
      tabIndex={idle ? -1 : 0}
      onClick={onToggle}
    >
      {isFullscreen ? <ExitFullscreenIcon /> : <EnterFullscreenIcon />}
    </button>
  );
}
