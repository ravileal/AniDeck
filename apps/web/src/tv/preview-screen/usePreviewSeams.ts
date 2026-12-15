import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { isInRail, isTypingTarget } from '../focus/dom';
import { useTvStage } from '../tvStage';
import type { TvFocusApi } from '../useTvFocus';

/**
 * S67: the preview ring's seams to the bar and to its own Voltar pill. ← from any action lands
 * on the pill (topmost stop), → from the pill returns to the first action, and ↑ from the pill
 * hands the ring to the bar — claimed in the capture phase like the series screen's
 * (`useSeriesRing`), so the generic vertical walk never reads the press first. A press inside
 * the bar or a search field is theirs, never this screen's.
 *
 * The return seam mirrors it: while the bar owned the ring this screen painted no stop, so
 * the bar's ↓ finds nothing painted to focus — the `gridToken` bump is the cue, and the stop
 * the ring kept (the pill when the viewer climbed from it) takes the browser focus back.
 */
export function usePreviewSeams(
  ring: TvFocusApi,
  stopsLength: number,
  sectionRef: RefObject<HTMLElement | null>,
): void {
  const stage = useTvStage();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isInRail(event.target) || isTypingTarget(event.target)) return;
      const at = ring.focused;
      if (at === null) return;
      if (event.key === 'ArrowLeft' && at.index > 0) {
        event.preventDefault();
        event.stopPropagation();
        ring.focusOn(0, 0);
        return;
      }
      if (event.key === 'ArrowRight' && at.index === 0 && stopsLength > 0) {
        event.preventDefault();
        event.stopPropagation();
        ring.focusOn(0, 1);
        return;
      }
      if (event.key === 'ArrowUp' && at.index === 0) {
        event.preventDefault();
        event.stopPropagation();
        stage.enterRail(0);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [ring.focused, ring.focusOn, stage, stopsLength]);

  const answeredGrid = useRef(0);
  useEffect(() => {
    if (stage.gridToken === answeredGrid.current) return;
    answeredGrid.current = stage.gridToken;
    if (stage.gridToken === 0 || stage.gridIntent !== 'rail') return;
    sectionRef.current
      ?.querySelector<HTMLElement>('[data-focused="true"]')
      ?.focus({ preventScroll: true });
  }, [sectionRef, stage.gridIntent, stage.gridToken]);
}
