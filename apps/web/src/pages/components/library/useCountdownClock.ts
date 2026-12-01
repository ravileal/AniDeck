import { useEffect, useState } from 'react';

/** The countdown's resolution: a minute is all the label shows, so it is all it needs to tick at. */
const COUNTDOWN_TICK_MS = 60_000;

/**
 * The library's single clock (T26.4, T48).
 *
 * One interval for the whole page, so a library of 40 airing shows still costs one timer and one
 * re-render per minute. It only runs while something is actually counting down (`ticking`), and it
 * re-reads the clock the moment there is something to count down to — a freshly loaded library must
 * not show a stale minute until the first tick.
 */
export function useCountdownClock(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);

  return now;
}
