import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { TvStage } from '../tvStage';
import type { FlatStop } from './stops';
import type { TvHomeSection } from './types';

/**
 * The way back from the top bar: `↓` on the bar lands on the card the page handed over.
 *
 * The hand-over is a **counter**, not a callback: the bar never holds a reference to this
 * component. `gridToken` says a hand-over happened, `handedOver` says which card it was about, and
 * `answeredToken` is the last one this page already answered — without it, a data change would
 * re-run the landing and yank the ring without a press.
 *
 * The element is focused directly as well: when the landing stop is the one the ring was already on,
 * a state update is a no-op and the browser's focus would stay in the bar, which is exactly the
 * "focus is somewhere I cannot see" the viewer reported.
 */
export interface RailReturnOptions {
  stage: TvStage;
  view: readonly TvHomeSection[];
  flat: readonly FlatStop[];
  focusCard: (id: string) => void;
  cardElements: MutableRefObject<Map<string, HTMLElement>>;
}

export interface RailReturn {
  /** The grid is at its top edge: remember the card and ask the bar for the ring. */
  handOver: (section: number, index: number) => void;
}

export function useRailReturn(options: RailReturnOptions): RailReturn {
  const { stage, view, flat, focusCard, cardElements } = options;
  const handedOver = useRef<{ section: number; index: number } | null>(null);
  const answeredToken = useRef(0);

  const handOver = useCallback(
    (section: number, index: number): void => {
      handedOver.current = { section, index };
      stage.enterRail(index);
    },
    [stage],
  );

  useEffect(() => {
    if (stage.gridToken === answeredToken.current) return;
    answeredToken.current = stage.gridToken;
    if (stage.gridToken === 0) return;

    const handed = handedOver.current;
    handedOver.current = null;
    const section = handed === null ? undefined : view[handed.section];
    if (handed === null || section === undefined || section.cards.length === 0) {
      const first = flat[0];
      if (first === undefined) return;
      focusCard(first.id);
      cardElements.current.get(first.id)?.focus({ preventScroll: true });
      return;
    }

    // Since the carousel a section is one line, so the remembered position *is* the card index.
    const card = section.cards[Math.min(handed.index, section.cards.length - 1)];
    if (card === undefined) return;
    focusCard(card.id);
    cardElements.current.get(card.id)?.focus({ preventScroll: true });
    // The hand-over is the counter: re-running on a data change would yank the ring without a press.
  }, [stage.gridIntent, stage.gridToken]);

  return { handOver };
}
