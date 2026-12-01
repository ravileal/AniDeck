import { useCallback } from 'react';
import type { RefObject } from 'react';
import { useArmedDelete } from '../../pages/useArmedDelete';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';

/**
 * The sofa's trash (T64) over the shared armed window.
 *
 * The state machine — one key, one timer, the timeout and the unmount — lives in
 * `useArmedDelete`; what the television adds is its own policy: the first OK enters the row's
 * corner and drops the screen's messages, and a row that is already leaving, has no api row or has
 * no file never arms at all.
 */
export interface RowDeleteArmOptions {
  /** The row whose file is being deleted right now: a second arm must not start over it. */
  removingDelete: string | null;
  /** The corner of the row: the armed button is entered, so the remote is already on the question. */
  subfocusRef: RefObject<RowSubfocus | null>;
  /** Drops the two messages in one commit: the question replaces whatever the screen was saying. */
  clearMessages: () => void;
}

export interface RowDeleteArm {
  /** The row whose trash is armed, or `null` for the plain trash. */
  armedDelete: string | null;
  /** Drops the armed window: the timeout, any other press, and leaving the action. */
  disarmDelete: () => void;
  /** The first OK on a trash: nothing is written, the button itself turns into the question. */
  armDelete: (row: TvEpisodeRow) => void;
}

export function useRowDeleteArm({
  removingDelete,
  subfocusRef,
  clearMessages,
}: RowDeleteArmOptions): RowDeleteArm {
  const { armedKey, arm, disarm } = useArmedDelete<TvEpisodeRow>({
    keyOf: (row: TvEpisodeRow): string => row.key,
    onArm: (key: string): void => {
      subfocusRef.current?.enter(key, 'delete');
      clearMessages();
    },
  });

  const armDelete = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingDelete !== null || row.episodeId === null || !row.hasFile) return;
      arm(row);
    },
    [arm, removingDelete],
  );

  return { armedDelete: armedKey, disarmDelete: disarm, armDelete };
}
