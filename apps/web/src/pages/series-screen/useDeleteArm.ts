import { useCallback, useEffect, useRef, useState } from 'react';
import type { EpisodeDTO } from '../../api/types';
import { DELETE_ARM_MS } from '../../components/undo';
import { rowKey } from './rows';

/**
 * The armed window of a row's trash (T64).
 *
 * The first click asks nothing and writes nothing: it turns the control itself into the question,
 * for {@link DELETE_ARM_MS}. One timer owns the window — a second arm replaces it instead of
 * stacking — and a click anywhere else is the answer "not this one".
 */
export interface DeleteArm {
  /** `season:number` of the row whose trash is armed, or `null`. */
  armedKey: string | null;
  /** Drops the window now (a click elsewhere, an unmount, a removal that started). */
  disarm: () => void;
  /** The first click on a trash: arms that row for `DELETE_ARM_MS`. */
  arm: (row: EpisodeDTO) => void;
}

export function useDeleteArm(): DeleteArm {
  const [armedKey, setArmedKey] = useState<string | null>(null);
  /** The armed window's one timer; a second arm replaces it instead of stacking. */
  const armTimer = useRef<number | null>(null);

  const disarm = useCallback((): void => {
    if (armTimer.current !== null) {
      window.clearTimeout(armTimer.current);
      armTimer.current = null;
    }
    setArmedKey(null);
  }, []);

  useEffect(() => () => disarm(), [disarm]);

  /*
   * A click anywhere else is the answer "not this one" — the armed trash goes back to plain on the
   * first press outside it. Capture phase, so it runs before the click that would arm another row;
   * a press *on* the armed control is the exception (that one is the decision).
   */
  useEffect(() => {
    if (armedKey === null) return;
    const onPointerDown = (event: Event): void => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('.episode-verb[data-armed="true"]') !== null
      ) {
        return;
      }
      disarm();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [armedKey, disarm]);

  /*
   * A click on another row's trash re-arms there, which is the desktop's version of "an OK
   * somewhere else disarms". Nothing else needs to know which row is armed — the cell draws it from
   * `armedKey` — and one timer puts the plain trash back.
   */
  const arm = useCallback(
    (row: EpisodeDTO): void => {
      disarm();
      const key = rowKey(row);
      setArmedKey(key);
      armTimer.current = window.setTimeout(() => {
        armTimer.current = null;
        setArmedKey((current) => (current === key ? null : current));
      }, DELETE_ARM_MS);
    },
    [disarm],
  );

  return { armedKey, disarm, arm };
}
