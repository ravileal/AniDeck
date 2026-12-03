import { useCallback } from 'react';
import type { TvFocusApi, UseTvFocusOptions } from './types';
import { useCardRegistry } from './useCardRegistry';
import { useFocusPaint } from './useFocusPaint';
import { useRingKeys } from './useRingKeys';
import { useRingState } from './useRingState';

/**
 * React shell around the ring. One instance per screen: the focus is a screen-level fact, not a
 * per-card one, which is why the cards only receive a ref and a boolean.
 *
 * The four hooks below are the four jobs the shell had inline, in the order the effects have to run:
 * the card registry (which elements exist), the ring's state (which stop is focused and what a press
 * does), the keys (what the remote pressed, buffered while there is no stop yet) and the paint
 * (the DOM focus and the scroll that follow the stop). Reading them in this order is reading the
 * engine: nothing here decides anything, it only wires the decisions together.
 */
export function useTvFocus({
  rows,
  columns,
  layout = 'shelf',
  axes,
  map,
  enabled = true,
  initial = null,
  onActivate,
  onBack,
}: UseTvFocusOptions): TvFocusApi {
  const { registerCard, columnsFor, cardAt, boxAt } = useCardRegistry(rows, columns);
  const ring = useRingState({ rows, columnsFor, layout, axes, map, enabled, initial, boxAt });

  /** Shape of the shelves, as a value the focus effect can depend on (a new array is not one). */
  const rowsKey = rows.join(',');

  useRingKeys({
    enabled,
    rows,
    rowsKey,
    focused: ring.focused,
    focusedRef: ring.focusedRef,
    steered: ring.steered,
    pending: ring.pending,
    lastIndex: ring.lastIndex,
    walk: ring.walk,
    moveTo: ring.moveTo,
    onActivate,
    onBack,
  });

  useFocusPaint({ enabled, focused: ring.focused, rowsKey, layout, axes, cardAt });

  const isFocused = useCallback(
    (row: number, index: number): boolean =>
      ring.focused !== null && ring.focused.row === row && ring.focused.index === index,
    [ring.focused],
  );

  return {
    focused: ring.focused,
    isFocused,
    registerCard,
    focusOn: ring.focusOn,
    claim: ring.claim,
  };
}
