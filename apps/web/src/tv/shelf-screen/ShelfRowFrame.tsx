import { useRef } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { slideRow } from './slide';

/**
 * One carousel row and its two lateral arrows.
 *
 * The row is what the ring measures (`data-tv-grid`, registered by section id) and what the
 * horizontal pass slides. The arrows are the pointer's verb: a remote walks the row with ←/→ and
 * never focuses them (`tabIndex -1`); a click pages the row by most of its width. Both callers — the
 * poster shelf and the episode shelf — get the same frame, so the 64px margin and the arrow
 * geometry have one owner.
 */
export interface ShelfRowFrameProps {
  /** The row element's extra classes (`tv-home-row`, `tv-episode-row`…); the grid class is fixed. */
  className?: string;
  /** The section's id, which is the key the ring measures this row by. */
  rowId: string;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  /** `false` hides the arrows: a search wall is one answer list, not a browsing carousel. */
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

const reducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function ShelfRowFrame(props: ShelfRowFrameProps): ReactElement {
  const { className = '', rowId, registerGrid, arrows = true, children } = props;
  const rowRef = useRef<HTMLElement | null>(null);

  const step = (direction: -1 | 1): void => {
    const row = rowRef.current;
    if (row === null) return;
    const delta = direction * pageOf(row);
    if (reducedMotion()) row.scrollLeft += delta;
    else slideRow(row, delta);
  };

  return (
    <div className="tv-row-frame">
      <div
        className={`tv-home-grid tv-home-row ${className}`.trim()}
        data-tv-grid
        ref={(element) => {
          rowRef.current = element;
          registerGrid(rowId)(element);
        }}
      >
        {children}
      </div>
      {arrows ? (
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
