import { useCallback, useEffect, useRef, useState } from 'react';
import { DELETE_ARM_MS } from '../components/undo';

/**
 * The armed trash (T64), once for both screens.
 *
 * The rule is one armed control at a time: the first press writes nothing and turns the control
 * into the question for {@link DELETE_ARM_MS}; a second arm replaces the first instead of stacking
 * windows, and every way of losing the question goes through `disarm`. The state is one key and
 * one timer — the screens differ only in how a row becomes that key and in what they do around the
 * press, so they differ here only in the options below.
 */
export interface ArmedDeleteOptions<T> {
  /** The control's identity in the screen: the desk's `season:number`, the sofa's card key. */
  keyOf: (row: T) => string;
  /**
   * The screen's own effect of arming, run in the same press: the sofa enters the row's corner and
   * drops whatever the screen was saying, the desk does nothing.
   */
  onArm?: (key: string) => void;
  /**
   * The desk's grammar: a pointerdown anywhere outside the armed control is the answer "not this
   * one". The remote never needs it — an OK elsewhere moves the ring, and the ring disarms.
   */
  disarmOnOutsidePress?: boolean;
}

export interface ArmedDelete<T> {
  /** The row whose trash is armed, or `null` for the plain trash. */
  armedKey: string | null;
  /** The first press on a trash: nothing is written, the control turns into the question. */
  arm: (row: T) => void;
  /** Drops the window now: the timeout, the second press, any other press, the unmount. */
  disarm: () => void;
}

export function useArmedDelete<T>({
  keyOf,
  onArm,
  disarmOnOutsidePress = false,
}: ArmedDeleteOptions<T>): ArmedDelete<T> {
  const [armedKey, setArmedKey] = useState<string | null>(null);
  /** The armed window's one timer; a second arm replaces it instead of stacking. */
  const armTimer = useRef<number | null>(null);
  /** The latest screen-provided functions: the timer and the callbacks outlive the render. */
  const keyOfRef = useRef(keyOf);
  keyOfRef.current = keyOf;
  const onArmRef = useRef(onArm);
  onArmRef.current = onArm;

  const disarm = useCallback((): void => {
    if (armTimer.current !== null) {
      window.clearTimeout(armTimer.current);
      armTimer.current = null;
    }
    setArmedKey(null);
  }, []);

  const arm = useCallback(
    (row: T): void => {
      const key = keyOfRef.current(row);
      disarm();
      setArmedKey(key);
      onArmRef.current?.(key);
      armTimer.current = window.setTimeout(() => {
        armTimer.current = null;
        setArmedKey((current) => (current === key ? null : current));
      }, DELETE_ARM_MS);
    },
    [disarm],
  );

  // The window never outlives the screen: no timer fires against state that is gone.
  useEffect(() => () => disarm(), [disarm]);

  useEffect(() => {
    if (!disarmOnOutsidePress || armedKey === null) return;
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
  }, [armedKey, disarm, disarmOnOutsidePress]);

  return { armedKey, arm, disarm };
}
