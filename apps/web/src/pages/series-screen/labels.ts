import type { DownloadAllResultDTO, SeriesDetailDTO, SeriesRelationDTO } from '../../api/types';

/**
 * Labels, dates and ordering for `/series/:id` — every sentence the screen prints about a series.
 *
 * Pure on purpose: no React, no fetch, no clock. The page and its header component only lay these
 * out, and the rules (a film is one row, `null` airing status has no badge, an arrow without a date
 * is a lie) are testable without a DOM.
 */

/** AniList airing status as the header badge prints it; `null` (unknown) draws no badge (T26.3). */
export const AIRING_STATUS_LABELS: Record<string, string> = {
  RELEASING: 'Em exibição',
  FINISHED: 'Finalizado',
  HIATUS: 'Em hiato',
  CANCELLED: 'Cancelado',
  NOT_YET_RELEASED: 'Ainda não lançado',
};

/** The kit's badge tones, narrowed so the header cannot paint a tone the kit does not have. */
export type AiringTone = 'success' | 'neutral' | 'warning' | 'danger' | 'info';

const AIRING_STATUS_TONES: Record<string, AiringTone> = {
  RELEASING: 'success',
  FINISHED: 'neutral',
  HIATUS: 'warning',
  CANCELLED: 'danger',
  NOT_YET_RELEASED: 'info',
};

/** The badge text, or `null` when the api does not know the status (T26.3). */
export const airingLabelFor = (airingStatus: string | null): string | null =>
  airingStatus === null ? null : (AIRING_STATUS_LABELS[airingStatus] ?? null);

/** The badge tone; an unknown status wears the neutral tone, never a colour it did not earn. */
export const airingToneFor = (airingStatus: string | null): AiringTone =>
  airingStatus === null ? 'neutral' : (AIRING_STATUS_TONES[airingStatus] ?? 'neutral');

/**
 * A finished or cancelled show has nothing left to monitor (T26.3). `null` is "unknown", not
 * "finished": a row stored before the column existed keeps its switch.
 */
export const isFinishedAiring = (airingStatus: string | null): boolean =>
  airingStatus === 'FINISHED' || airingStatus === 'CANCELLED';

/**
 * `dd/MM HH:mm` in UTC — every timestamp the api sends is ISO-8601 UTC, and the episode table's
 * `Lançamento` column already reads the same clock. Built from parts because pt-BR inserts a comma
 * between the date and the time and this line has no room for it.
 */
export const formatNextEpisodeAt = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).formatToParts(date);
  const part = (type: string): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('day')}/${part('month')} ${part('hour')}:${part('minute')}`;
};

/**
 * `Próximo: E03 em 12/11 21:00` for a releasing show the api scheduled (T26.3); `null` for every
 * other status and for a schedule the api does not know — an arrow without a date is a lie.
 */
export const nextEpisodeLabel = (series: SeriesDetailDTO): string | null => {
  if (series.airingStatus !== 'RELEASING') return null;
  if (series.nextEpisodeNumber === null || series.nextEpisodeAt === null) return null;
  const when = formatNextEpisodeAt(series.nextEpisodeAt);
  if (when === '') return null;
  return `Próximo: E${String(series.nextEpisodeNumber).padStart(2, '0')} em ${when}`;
};

/**
 * `dd/MM/yyyy` (pt-BR, no time) for the AniList/persisted date. `null` and unparseable values are
 * an empty cell: a placeholder symbol in a date column reads as a date that exists.
 */
export const formatAirDate = (value: string | null): string => {
  if (value === null || value.trim() === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
};

export const RELATION_LABELS: Record<string, string> = {
  SEQUEL: 'Sequência',
  PREQUEL: 'Predecessora',
};

/** The relation's own word, or the api's type when the screen has no word for it. */
export const relationLabel = (relationType: string): string =>
  RELATION_LABELS[relationType] ?? relationType;

/**
 * The relation's name: the romaji title, then the English one, and only then the AniList id — a link
 * that says `AniList 2001` is honest about being a series the tracker cannot name yet.
 */
export const relationTitle = (relation: SeriesRelationDTO): string =>
  relation.titleRomaji.trim() !== ''
    ? relation.titleRomaji
    : (relation.titleEnglish ?? `AniList ${relation.anilistId}`);

/**
 * Sequel rows first, then prequels, capped at four. Only the two relation types the detail screen
 * can act on are rendered; AniList's other edges (side story, alternative, adaptation) would turn
 * the header into a second synonym dump.
 */
export const orderedRelations = (relations: SeriesRelationDTO[]): SeriesRelationDTO[] =>
  [
    ...relations.filter((relation) => relation.relationType === 'SEQUEL'),
    ...relations.filter((relation) => relation.relationType === 'PREQUEL'),
  ].slice(0, 4);

/**
 * One line the bulk-download toast shows (T9.18): what entered the queue, what was ignored and —
 * only when it happened — how many episodes had no release at all.
 */
export const downloadAllSummary = (result: DownloadAllResultDTO): string => {
  const base = `${result.queued} episódios na fila, ${result.skipped} ignorados`;
  return result.failed.length > 0 ? `${base}, ${result.failed.length} sem lançamento` : base;
};

/** `13 episódios` / `1 episódio`: the count next to the list, pluralised, never a sum (T9.15). */
export const episodeCountLabel = (count: number): string =>
  `${count} ${count === 1 ? 'episódio' : 'episódios'}`;

/**
 * The `Episódios` section subtitle: the count plus the watched progress, and the progress only when
 * the season has one (T45) — a `0 de 13` label would be a fact nobody asked about.
 */
export const episodesSubtitle = (count: number, watchedLabel: string | null): string =>
  `${episodeCountLabel(count)}${watchedLabel === null ? '' : ` · ${watchedLabel}`}`;
