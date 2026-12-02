import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { fetchSeriesDetail } from '../../api/series';
import type { SeriesDTO, SeriesDetailDTO } from '../../api/types';
import { ContinueWatchingCard } from './continue-watching/ContinueWatchingCard';
import { continueEntryFor } from './continue-watching/progress';
import type { ContinueWatchingEntry } from './continue-watching/progress';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';

/**
 * "Continuar assistindo" on the desktop library (T49, redesigned in H3).
 *
 * The section is the shelf's answer to *where was I?*: one card per series with something to
 * resume, read from the server's persisted progress. `continue-watching/progress.ts` holds the
 * rules (what counts as resumable, the clock, the minutes left) and `ContinueWatchingCard` holds
 * the poster; this file only reads the episodes and paints the strip.
 *
 * The episode reads are per series because the contract has no aggregate route, and they are
 * independent: one series whose read fails simply does not appear, while the rest of the section
 * still paints. The section paints nothing at all while it has no entry — an empty shelf is not a
 * state worth a heading.
 */

export interface ContinueWatchingProps {
  /** The page's library list; the section reads each series' episodes from it. */
  series: readonly SeriesDTO[];
}

export function ContinueWatching({ series }: ContinueWatchingProps): ReactElement | null {
  const [details, setDetails] = useState<Record<number, SeriesDetailDTO>>({});
  const [target, setTarget] = useState<PlaybackTarget | null>(null);

  useEffect(() => {
    if (series.length === 0) {
      setDetails({});
      return;
    }

    let active = true;
    const controller = new AbortController();

    void Promise.all(
      series.map((item) =>
        fetchSeriesDetail(item.id, { signal: controller.signal }).then(
          (detail) => [item.id, detail] as const,
          // One unreadable series is not the section's verdict: it simply has no entry.
          () => null,
        ),
      ),
    ).then((pairs) => {
      if (!active) return;
      const next: Record<number, SeriesDetailDTO> = {};
      for (const pair of pairs) {
        if (pair === null) continue;
        next[pair[0]] = pair[1];
      }
      setDetails(next);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [series]);

  const entries = useMemo<ContinueWatchingEntry[]>(
    () =>
      series.flatMap((item) => {
        const detail = details[item.id];
        if (detail === undefined) return [];
        const entry = continueEntryFor(item, detail);
        return entry === null ? [] : [entry];
      }),
    [details, series],
  );

  if (entries.length === 0) return null;

  return (
    <section
      aria-label="Continuar assistindo"
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <h2 style={{ margin: 0, fontSize: 16 }}>Continuar assistindo</h2>

      <ul
        style={{
          listStyle: 'none',
          margin: 0,
          padding: 0,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        {entries.map((entry) => (
          <ContinueWatchingCard key={entry.series.id} entry={entry} onPlay={setTarget} />
        ))}
      </ul>

      <PlayerModal target={target} onClose={() => setTarget(null)} />
    </section>
  );
}
