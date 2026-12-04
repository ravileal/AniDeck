import type {
  EpisodeDTO,
  EpisodeProgressDTO,
  SeriesDTO,
  SeriesDetailDTO,
} from '../../../api/types';

/**
 * The numbers behind "Continuar assistindo" (T49, redesigned in H3).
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
 * one thing this section must not do.
 *
 * Everything here is pure and exported: the card is the only reader, and these are the rules that
 * deserve a test of their own rather than a render.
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
 * The section's entries, in the order the library handed the series over (H7).
 *
 * Order is the list's only statement about recency, and the card that paints the highlight takes it
 * from the position, not from a status: whatever is first is the newest thing to resume, even when
 * that show already finished airing.
 */
export const continueEntriesFor = (
  series: readonly SeriesDTO[],
  details: Record<number, SeriesDetailDTO>,
): ContinueWatchingEntry[] =>
  series.flatMap((item) => {
    const detail = details[item.id];
    if (detail === undefined) return [];
    const entry = continueEntryFor(item, detail);
    return entry === null ? [] : [entry];
  });

/**
 * `Temporada 4 · Episódio 5` — the resume card's label (H7).
 *
 * The rest of the app speaks the short `T4 · EP05`; the shelf's card spells it out because it is
 * the line a desktop reader lands on. Both nouns stay singular because the number after them is a
 * name, not a count: `Episódio 12`, never `Episódios 12`.
 */
export const episodeLongLabel = (episode: { season: number; number: number }): string =>
  `Temporada ${episode.season} · Episódio ${episode.number}`;

/** What the card's status dot says about the show, or `null` when the api did not say (H7). */
export type AiringState = 'airing' | 'finished';

/**
 * The card's status (H7): `airing` while the api says `RELEASING`, `finished` once it says
 * `FINISHED`.
 *
 * Anything else — a null status, a `NOT_YET_RELEASED` the shelf can hardly hold — is `null`: the
 * card prints no badge rather than turning "the api never said" into a "finalizado" it did not
 * claim.
 */
export const airingState = (series: Pick<SeriesDTO, 'airingStatus'>): AiringState | null => {
  if (series.airingStatus === 'RELEASING') return 'airing';
  if (series.airingStatus === 'FINISHED') return 'finished';
  return null;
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

/**
 * The remaining label without its explanatory tail: `25 min restantes` → `25 min`.
 *
 * The card prints this when the full sentence does not fit beside the clock; a label that is already
 * short (`no fim do episódio`) comes back unchanged. The clock cannot do the same — a clock without a
 * digit is a different time — so it is the sentence's tail that gives way, never a number.
 */
export const compactRemaining = (remaining: string): string =>
  remaining.replace(/ restantes?$/, '');

/** A card with a measurable clock and a position past zero is a resume; anything else is a start. */
export const hasStarted = (entry: ContinueWatchingEntry): boolean => {
  const times = episodeTimes(entry.progress);
  return times !== null && entry.progress.positionSeconds > 0;
};
