import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { DELETE_ARM_MS } from '../../components/undo';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';

/**
 * The armed trash (T64): the first OK asks on the button, the second inside {@link DELETE_ARM_MS}
 * deletes, and anything else puts the plain trash back.
 *
 * The arming lives in the screen and not in the row, because the rule is "one armed control at a
 * time": a second OK anywhere else (or the same OK 3 s later) must disarm the first. One timer, one
 * key, and every clearing path through `disarmDelete`.
 */
export interface DeleteArmOptions {
  /** The row whose file is being deleted right now: a second arm must not start over it. */
  removingDelete: string | null;
  /** The corner of the row: the armed button is entered, so the remote is already on the question. */
  subfocusRef: RefObject<RowSubfocus | null>;
  /** Drops the two messages in one commit: the question replaces whatever the screen was saying. */
  clearMessages: () => void;
}

export interface DeleteArm {
  /** The row whose trash is armed, or `null` for the plain trash. */
  armedDelete: string | null;
  /** Drops the armed window: the timeout, any other press, and leaving the action. */
  disarmDelete: () => void;
  /** The first OK on a trash: nothing is written, the button itself turns into the question. */
  armDelete: (row: TvEpisodeRow) => void;
}

export function useDeleteArm(options: DeleteArmOptions): DeleteArm {
  const { removingDelete, subfocusRef, clearMessages } = options;

  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  /** The armed window's one timer; a second arm replaces it instead of stacking. */
  const armTimer = useRef<number | null>(null);

  const disarmDelete = useCallback((): void => {
    if (armTimer.current !== null) {
      window.clearTimeout(armTimer.current);
      armTimer.current = null;
    }
    setArmedDelete(null);
  }, []);

  const armDelete = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingDelete !== null || row.episodeId === null || !row.hasFile) return;
      disarmDelete();
      subfocusRef.current?.enter(row.key, 'delete');
      setArmedDelete(row.key);
      clearMessages();
      armTimer.current = window.setTimeout(() => {
        armTimer.current = null;
        setArmedDelete((current) => (current === row.key ? null : current));
      }, DELETE_ARM_MS);
    },
    [clearMessages, disarmDelete, removingDelete, subfocusRef],
  );

  useEffect(() => () => disarmDelete(), [disarmDelete]);

  return { armedDelete, disarmDelete, armDelete };
}
