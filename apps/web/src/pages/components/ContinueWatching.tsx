import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { Button, ProgressBar } from '@ravileal/ui';
import { episodeLabel, fetchSeriesDetail, titleInitials } from '../../api/series';
import type { EpisodeDTO, EpisodeProgressDTO, SeriesDTO, SeriesDetailDTO } from '../../api/types';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';

/**
 * "Continuar assistindo" on the desktop library (T49, redesigned in H3).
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
 * H3 gives the card the weight of the shelf's first row: a poster big enough to recognise the show,
 * the episode as the app already names it (`T1 · EP03`), the clock the player itself would print
 * (`12:52 de 24:29`) and the minutes left. The action follows the progress instead of being one
 * generic button: `Retomar` filled on an episode the viewer already started, `Começar` as the
 * outline (secondary) action on one parked at zero. Both open the same target the card always
 * opened — no new route.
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

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** `m:ss`, or `h:mm:ss` once the episode passes the hour. `null` for a number that is no clock. */
export const clockText = (seconds: number): string | null => {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(rest)}` : `${minutes}:${pad2(rest)}`;
};

/** The card's one timing line: `12:52 de 24:29`, with the minutes still missing beside it. */
export interface EpisodeTimes {
  /** Position the player reported, as a clock (`12:52`). */
  elapsed: string;
  /** Episode duration as a clock (`24:29`). */
  total: string;
  /** Whole minutes left, rounded up — the same rule the episode rows use. */
  remaining: string;
}

/**
 * The card's timings, derived only from `EpisodeProgressDTO` and never from the episode's nominal
 * length: an episode is as long as the file the player opened, not as long as its number suggests.
 *
 * `null` when the player never reported a duration (zero, negative, non-finite): there is no clock
 * to print, and a made-up `0:00 de 0:00` would be a claim the api did not make. The position is
 * clamped into the episode, so a row stored past its own end prints `24:29 de 24:29` instead of a
 * negative countdown.
 */
export const episodeTimes = (progress: {
  positionSeconds: number;
  durationSeconds: number;
}): EpisodeTimes | null => {
  const { positionSeconds, durationSeconds } = progress;
  if (!Number.isFinite(positionSeconds) || !Number.isFinite(durationSeconds)) return null;
  if (durationSeconds <= 0) return null;

  const position = Math.max(0, Math.min(positionSeconds, durationSeconds));
  const elapsed = clockText(position);
  const total = clockText(durationSeconds);
  if (elapsed === null || total === null) return null;

  const remainingSeconds = durationSeconds - position;
  let remaining: string;
  if (remainingSeconds <= 0) {
    remaining = 'no fim do episódio';
  } else if (remainingSeconds < 60) {
    remaining = 'menos de 1 min restante';
  } else {
    const minutes = Math.ceil(remainingSeconds / 60);
    remaining = minutes === 1 ? '1 min restante' : `${minutes} min restantes`;
  }

  return { elapsed, total, remaining };
};

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  flex: '1 1 340px',
  minWidth: 300,
  maxWidth: 520,
  padding: 14,
  background: 'var(--surface)',
  border: '1px solid var(--ui-border)',
  borderRadius: 12,
};

/** Poster + words: the whole left half stays the plain "open the player" target it always was. */
const triggerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 14,
  width: '100%',
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
};

const coverStyle: CSSProperties = {
  width: 88,
  height: 132,
  borderRadius: 8,
  objectFit: 'cover',
  flexShrink: 0,
  background: 'var(--ui-surface-2)',
};

const coverFallbackStyle: CSSProperties = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 22,
  fontWeight: 700,
};

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
};

const titleStyle: CSSProperties = {
  display: '-webkit-box',
  overflow: 'hidden',
  color: 'var(--text)',
  fontSize: 16,
  fontWeight: 600,
  lineHeight: 1.25,
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
};

const episodeStyle: CSSProperties = {
  color: 'var(--muted)',
  fontSize: 12,
};

const footStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  justifyContent: 'space-between',
  gap: 14,
  minWidth: 0,
};

const progressStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  flex: 1,
  minWidth: 0,
};

const timesStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 10,
  color: 'var(--muted)',
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
};

const remainingStyle: CSSProperties = {
  color: 'var(--text)',
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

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
        {entries.map(({ series: item, episode, progress }) => {
          const label = episodeLabel(episode);
          const percent = playedPercent(progress);
          const times = episodeTimes(progress);
          const episodeId = episode.id;
          if (episodeId === null) return null;

          // A card with a measurable clock and a position past zero is a resume; everything else —
          // including progress the player never measured — honestly offers the first step.
          const started = times !== null && progress.positionSeconds > 0;
          const ctaLabel = started ? 'Retomar' : 'Começar';

          const open = (): void =>
            setTarget({
              kind: 'episode',
              id: episodeId,
              title: `${item.titleRomaji} · ${label}`,
            });

          return (
            <li key={item.id} style={{ display: 'flex', minWidth: 0 }}>
              <article aria-label={`${item.titleRomaji} ${label}`} style={cardStyle}>
                <button
                  type="button"
                  style={triggerStyle}
                  aria-label={`Continuar assistindo ${item.titleRomaji} ${label}`}
                  onClick={open}
                >
                  {item.coverImage === null ? (
                    <span aria-hidden="true" style={coverFallbackStyle}>
                      {titleInitials(item.titleRomaji)}
                    </span>
                  ) : (
                    <img src={item.coverImage} alt="" style={coverStyle} />
                  )}
                  <span style={bodyStyle}>
                    <span style={titleStyle}>{item.titleRomaji}</span>
                    <span style={episodeStyle}>{label}</span>
                  </span>
                </button>

                <div style={footStyle}>
                  <div style={progressStyle}>
                    <ProgressBar
                      value={percent}
                      max={100}
                      size="sm"
                      label={`Progresso de ${item.titleRomaji} ${label}`}
                      valueText={`${percent}%`}
                    />
                    {times === null ? null : (
                      <span style={timesStyle}>
                        <span>{`${times.elapsed} de ${times.total}`}</span>
                        <span style={remainingStyle}>{times.remaining}</span>
                      </span>
                    )}
                  </div>

                  <Button
                    size="sm"
                    variant={started ? 'primary' : 'secondary'}
                    aria-label={`${ctaLabel} ${item.titleRomaji} ${label}`}
                    onClick={open}
                  >
                    {ctaLabel}
                  </Button>
                </div>
              </article>
            </li>
          );
        })}
      </ul>

      <PlayerModal target={target} onClose={() => setTarget(null)} />
    </section>
  );
}
