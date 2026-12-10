import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { slideRow } from './slide';

/**
 * One shelf and, for a carousel, its two lateral arrows.
 *
 * Two layouts share the frame because only the paint differs: `row` is the episode carousel (one
 * line that scrolls sideways) and `grid` is the library/search wall (several lines, the page scrolls
 * vertically). Either way the element is what the ring measures (`data-tv-grid`, registered by
 * section id) and what the ring's `↑/↓` walks by lines.
 *
 * **Arrows are earned, not decoration.** A carousel only paints them while its content really
 * overflows its usable width (`scrollWidth > clientWidth`, small sub-pixel tolerance): a row that
 * fits on the screen has nothing to page, and painting a «next» that cannot move would be a promise
 * the screen cannot keep. The same measurement decides the horizontal scroll affordance
 * (`data-tv-row-overflow`). A grid never paints arrows and never scrolls sideways.
 *
 * The arrows are the pointer's verb: a remote walks the row with ←/→ and never focuses them
 * (`tabIndex -1`); a click pages the row by most of its width.
 */
export interface ShelfRowFrameProps {
  /** The row element's extra classes (`tv-episode-row`, `tv-library-grid`…); the grid class is fixed. */
  className?: string;
  /** The section's id, which is the key the ring measures this row by. */
  rowId: string;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  /** `row` scrolls sideways and may earn arrows; `grid` is a vertical wall, never either. */
  layout?: 'row' | 'grid';
  /** `false` hides the arrows outright (a search wall, a library grid). */
  arrows?: boolean;
  children: ReactNode;
}

/** A page of the row: what is left of the width once the safe margin is taken out. */
const pageOf = (row: HTMLElement): number => {
  const style = getComputedStyle(row);
  const margin =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  return Math.max(row.clientWidth - margin, 120);
};

/**
 * A sub-pixel tolerance, not a golden number: browsers report `scrollWidth` rounded and a row that
 * fits exactly can read one pixel wider than its box. Anything above this really is off screen.
 */
const OVERFLOW_TOLERANCE = 2;

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function ShelfRowFrame(props: ShelfRowFrameProps): ReactElement {
  const { className = '', rowId, registerGrid, layout = 'row', arrows = true, children } = props;
  const rowRef = useRef<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState(false);

  const measure = useCallback((): void => {
    const row = rowRef.current;
    if (row === null) {
      setOverflow(false);
      return;
    }
    const over = row.scrollWidth > row.clientWidth + OVERFLOW_TOLERANCE;
    setOverflow((current) => (current === over ? current : over));
  }, []);

  /*
   * Measured after every commit (the cards arrive with the episode reads) and on a resize of the
   * row or the viewport. jsdom reports zero for both widths, so a suite that states no geometry
   * honestly sees «nothing overflows» and paints no arrows.
   */
  useEffect(() => {
    measure();
  });

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const row = rowRef.current;
    if (row === null) return;
    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(row);
    return () => {
      observer.disconnect();
    };
  }, [measure]);

  const step = (direction: -1 | 1): void => {
    const row = rowRef.current;
    if (row === null) return;
    const delta = direction * pageOf(row);
    if (reducedMotion()) row.scrollLeft += delta;
    else slideRow(row, delta);
  };

  const isRow = layout === 'row';
  const showArrows = isRow && arrows && overflow;

  return (
    <div className="tv-row-frame" data-tv-row-overflow={showArrows ? 'true' : 'false'}>
      <div
        className={`tv-home-grid ${isRow ? 'tv-home-row' : 'tv-library-grid'} ${className}`.trim()}
        data-tv-grid
        data-tv-layout={layout}
        ref={(element) => {
          rowRef.current = element;
          registerGrid(rowId)(element);
        }}
      >
        {children}
      </div>
      {showArrows ? (
        <>
          <button
            type="button"
            className="tv-row-arrow tv-row-arrow-prev"
            data-tv-row-step="prev"
            tabIndex={-1}
            aria-label="Ver anteriores"
            onClick={() => {
              step(-1);
            }}
          >
            <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false">
              <path
                d="M15 4 L7 12 L15 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className="tv-row-arrow tv-row-arrow-next"
            data-tv-row-step="next"
            tabIndex={-1}
            aria-label="Ver próximos"
            onClick={() => {
              step(1);
            }}
          >
            <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false">
              <path
                d="M9 4 L17 12 L9 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </>
      ) : null}
    </div>
  );
}
