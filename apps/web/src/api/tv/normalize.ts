import { QUEUE_PHASES } from '../types';
import type { EpisodeDTO, PlaybackDTO, QueuePhase, SeriesDetailDTO } from '../types';
import type { TvEpisode, TvEpisodeProgress, TvSeriesDetail } from './types';

/**
 * A series, playback or progress read, normalised for the TV: every field the desktop contract does
 * not carry yet is read defensively, so an older api answers `null`/`[]`, never `undefined`.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const optionalString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/** A JSON string array read defensively: blanks and non-strings dropped, duplicates collapsed —
 * a repeated chip is a bug on screen, and a missing field answers `[]`. */
const stringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const list: string[] = [];
  for (const candidate of value) {
    const item = optionalString(candidate);
    if (item === null || seen.has(item)) continue;
    seen.add(item);
    list.push(item);
  }
  return list;
};

/** AniList's 0–100 score, or `null`: anything that is not a finite number in range is "unknown". */
const score = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;

export const readPhase = (value: unknown): QueuePhase | null =>
  typeof value === 'string' && (QUEUE_PHASES as readonly string[]).includes(value)
    ? (value as QueuePhase)
    : null;

const readProgress = (value: unknown): TvEpisodeProgress | null => {
  if (!isRecord(value)) return null;
  const position = value['positionSeconds'];
  const duration = value['durationSeconds'];
  if (typeof position !== 'number' || typeof duration !== 'number') return null;
  return {
    positionSeconds: position,
    durationSeconds: duration,
    watched: value['watched'] === true,
  };
};

/**
 * The persisted playback verdict, read defensively (spec 58).
 *
 * An absent or unknown state is never readiness: a row with a file defaults to `unverified`, and a
 * fileless row to `no_file`. The API always sends the field; older fixtures/answers stay valid.
 */
const readEpisodePlayback = (
  value: unknown,
  hasFile: boolean,
): NonNullable<EpisodeDTO['playback']> => {
  const fallbackState = hasFile ? 'unverified' : 'no_file';
  if (!isRecord(value)) return { state: fallbackState, reason: null };
  const state = value['state'];
  const valid =
    state === 'no_file' ||
    state === 'unverified' ||
    state === 'player_unavailable' ||
    state === 'ready';
  if (!valid) return { state: fallbackState, reason: null };
  return {
    state,
    reason: optionalString(value['reason']) as NonNullable<EpisodeDTO['playback']>['reason'],
  };
};

/** A row from an api that predates the field reads as `null`, never as `undefined`. */
const normalizeEpisode = (raw: EpisodeDTO): TvEpisode => {
  const episode = raw as EpisodeDTO & { progress?: unknown; thumbUrl?: unknown };
  return {
    ...raw,
    progress: readProgress(episode.progress),
    thumbUrl: optionalString(episode.thumbUrl),
    playback: readEpisodePlayback(episode.playback, raw.hasFile === true),
  };
};

export function normalizeSeries(raw: SeriesDetailDTO): TvSeriesDetail {
  const series = raw as SeriesDetailDTO & {
    bannerImage?: unknown;
    description?: unknown;
    genres?: unknown;
    studios?: unknown;
    averageScore?: unknown;
  };
  return {
    ...raw,
    bannerImage: optionalString(series.bannerImage),
    genres: stringList(series.genres),
    studios: stringList(series.studios),
    averageScore: score(series.averageScore),
    description: optionalString(series.description),
    episodes: (Array.isArray(raw.episodes) ? raw.episodes : []).map(normalizeEpisode),
  };
}

/** A player setting: empty when the api left it out, which is its own "not configured". */
const textOrEmpty = (value: unknown): string => optionalString(value) ?? '';

/** The subtitle half: an unknown state or source is "nothing", and `translated` is the api's flag. */
const readSubtitle = (subtitle: Record<string, unknown>): PlaybackDTO['subtitle'] => {
  const state = subtitle['state'];
  const source = subtitle['source'];
  return {
    state: state === 'ptbr' || state === 'live' ? state : 'none',
    source: source === 'embedded' || source === 'translated' ? source : 'none',
    translated: subtitle['translated'] === true,
    track: null,
  };
};

/** The playback body, defensively: an answer with no `mode` is not playable, whatever it claims. */
export function readPlayback(value: unknown): PlaybackDTO | null {
  if (!isRecord(value)) return null;
  const mode = value['mode'];
  if (mode !== 'file' && mode !== 'live' && mode !== 'none') return null;
  const subtitle = isRecord(value['subtitle']) ? value['subtitle'] : {};
  return {
    enabled: value['enabled'] === true,
    mode,
    hash: optionalString(value['hash']),
    file_index: typeof value['file_index'] === 'number' ? value['file_index'] : null,
    title: typeof value['title'] === 'string' ? value['title'] : '',
    hls_url: optionalString(value['hls_url']),
    playerBaseUrl: textOrEmpty(value['playerBaseUrl']),
    playerToken: textOrEmpty(value['playerToken']),
    subtitle: readSubtitle(subtitle),
    playerUrl: optionalString(value['playerUrl']),
    ...(optionalString(value['reason']) === null
      ? {}
      : { reason: optionalString(value['reason']) as string }),
  };
}
