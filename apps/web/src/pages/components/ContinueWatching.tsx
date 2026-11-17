import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { ProgressBar } from '@ravileal/ui';
import { episodeLabel, fetchSeriesDetail, titleInitials } from '../../api/series';
import type { EpisodeDTO, EpisodeProgressDTO, SeriesDTO, SeriesDetailDTO } from '../../api/types';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';

/**
 * "Continuar assistindo" on the desktop library (T49).
 *
 * The section answers one question — *where was I?* — and it answers it from the server's own
 * persisted progress (`EpisodeDTO.progress`, written by the player through
 * `POST /api/v1/episodes/:id/progress`). `localStorage` is deliberately not a source: no other
 * screen writes it, so a list built from it would disagree with the TV, with a second browser and
 * with the player itself.
 *
 * One entry per series, never one per episode: the last episode (highest `number` in the series'
 * season) whose progress is not `watched` and whose file is still in the library. An episode whose
 * file no longer exists (`hasFile:false`) is left out — offering a resume of a deleted file is the
 * one thing this section must not do. The click opens the **player of that episode**
 * (`GET /api/v1/episodes/:id/playback`), never the series page and never the first episode.
 *
 * The episode reads are per series because the contract has no aggregate route, and they are
 * independent: one series whose read fails simply does not appear, while the rest of the section
 * still paints. The section paints nothing at all while it has no entry — an empty shelf is not a
 * state worth a heading.
 */

/** One resumable series: the series row, the episode to resume and its server-side progress. */
export interface ContinueWatchingEntry {
  series: SeriesDTO;
  episode: EpisodeDTO;
  progress: EpisodeProgressDTO;
}

/**
 * The episode this series resumes: the last one with progress that is not watched and whose file
 * is still there. `null` when the series has nothing to resume.
 */
export const continueEntryFor = (
  series: SeriesDTO,
  detail: SeriesDetailDTO,
): ContinueWatchingEntry | null => {
  let best: EpisodeDTO | null = null;
  for (const episode of detail.episodes) {
    if (episode.season !== series.season) continue;
    if (episode.id === null || episode.hasFile !== true) continue;
    const progress = episode.progress ?? null;
    if (progress === null || progress.watched) continue;
    if (best === null || episode.number > best.number) best = episode;
  }

  if (best === null) return null;
  const progress = best.progress ?? null;
  if (progress === null) return null;
  return { series, episode: best, progress };
};

/**
 * Share of the episode already played, 0–100, rounded. A duration the player never reported (zero,
 * negative, non-finite) reads as `0`, not as `NaN%`: the bar is decoration over a fact the api
 * already judged (`watched`), never a second verdict.
 */
export const playedPercent = (progress: {
  positionSeconds: number;
  durationSeconds: number;
}): number => {
  if (!Number.isFinite(progress.positionSeconds) || !Number.isFinite(progress.durationSeconds)) {
    return 0;
  }
  if (progress.durationSeconds <= 0) return 0;
  const percent = (progress.positionSeconds / progress.durationSeconds) * 100;
  return Math.max(0, Math.min(100, Math.round(percent)));
};

const cardStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  width: 260,
  padding: 10,
  background: 'var(--ui-surface)',
  border: '1px solid var(--ui-border)',
  borderRadius: 10,
} as const;

const triggerStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
} as const;

const coverStyle = {
  width: 44,
  height: 62,
  borderRadius: 6,
  objectFit: 'cover',
  flexShrink: 0,
  background: 'var(--ui-surface-2)',
} as const;

const coverFallbackStyle = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--ui-text-3)',
  fontSize: 14,
  fontWeight: 700,
} as const;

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
          gap: 12,
        }}
      >
        {entries.map(({ series: item, episode, progress }) => {
          const label = episodeLabel(episode);
          const percent = playedPercent(progress);
          const episodeId = episode.id;
          if (episodeId === null) return null;

          return (
            <li key={item.id}>
              <article aria-label={`${item.titleRomaji} ${label}`} style={cardStyle}>
                <button
                  type="button"
                  style={triggerStyle}
                  aria-label={`Continuar assistindo ${item.titleRomaji} ${label}`}
                  onClick={() =>
                    setTarget({
                      kind: 'episode',
                      id: episodeId,
                      title: `${item.titleRomaji} · ${label}`,
                    })
                  }
                >
                  {item.coverImage === null ? (
                    <span aria-hidden="true" style={coverFallbackStyle}>
                      {titleInitials(item.titleRomaji)}
                    </span>
                  ) : (
                    <img src={item.coverImage} alt="" style={coverStyle} />
                  )}
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                    <span style={{ fontWeight: 600 }}>{item.titleRomaji}</span>
                    <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>{label}</span>
                    <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>
                      {`${percent}% assistido`}
                    </span>
                  </span>
                </button>

                <ProgressBar
                  value={percent}
                  max={100}
                  size="sm"
                  label={`Progresso de ${item.titleRomaji} ${label}`}
                  valueText={`${percent}%`}
                />
              </article>
            </li>
          );
        })}
      </ul>

      <PlayerModal target={target} onClose={() => setTarget(null)} />
    </section>
  );
}
