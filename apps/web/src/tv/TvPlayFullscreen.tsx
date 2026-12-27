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

export interface PlayerFullscreen {
  isFullscreen: boolean;
  toggle: () => void;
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

  const toggle = useCallback((): void => {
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

    const action = fullscreenElementOf(document) === null ? request : exit;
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
  }, [containerRef]);

  return { isFullscreen, toggle };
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

export function TvPlayFullscreenButton({
  isFullscreen,
  onToggle,
}: {
  isFullscreen: boolean;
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
      onClick={onToggle}
    >
      {isFullscreen ? <ExitFullscreenIcon /> : <EnterFullscreenIcon />}
    </button>
  );
}
