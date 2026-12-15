import { useEffect, useState } from 'react';

/**
 * The shelf clock: read at mount, re-read when the series set changes, and re-read again
 * when the local calendar day rolls over (checked on a slow tick). No reshuffle while the
 * viewer walks the wall within one day, and a TV left on across midnight still labels its
 * badges by the day it actually is.
 */
export function useShelfClock(seriesKey: string): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
  }, [seriesKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = Date.now();
      setNow((current) =>
        new Date(current).toDateString() === new Date(next).toDateString() ? current : next,
      );
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return now;
}
