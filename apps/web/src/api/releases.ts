import { api } from './client';
import type { RequestOptions } from './client';
import type {
  EpisodeDownloadDTO,
  ListReleasesQuery,
  ReleaseDTO,
  ReleaseVerdict,
  SubtitleVerdict,
} from './types';

/**
 * Release data access and presentation helpers (task T7.3).
 *
 * The list is rendered in the exact order the API returns it (accepted → unsure → rejected, score
 * desc, seeders desc — docs/contracts.md). Nothing here sorts: reordering would hide the scorer's
 * ranking from the user, and the scorer is the only thing that knows why a row is where it is.
 */

/**
 * Budget for a release read. The api prices the stored rows with the running rule before answering,
 * and that walk takes seconds on a real series — measured 10–13 s for ~70 rows of one episode of a
 * 148-episode title — so `REQUEST_TIMEOUT_MS` (8 s, a transport budget) would abort a healthy read and
 * leave the Lançamentos table and the options modal showing `Request timed out after 8000 ms`.
 */
export const RELEASES_TIMEOUT_MS = 60_000;

/** `GET /api/v1/series/:id/releases?season=&episode=` — searches every enabled indexer. */
export const fetchReleases = (
  seriesId: number,
  query: ListReleasesQuery = {},
  options: RequestOptions = {},
): Promise<ReleaseDTO[]> =>
  api.listReleases(seriesId, query, {
    ...options,
    timeoutMs: options.timeoutMs ?? RELEASES_TIMEOUT_MS,
  });

/**
 * `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17).
 *
 * The queue row behind one episode. It lives here, with `formatBytes`, because the modal that
 * renders it is a release-provenance view and needs no other data source.
 */
export const fetchEpisodeDownload = (
  seriesId: number,
  season: number,
  number: number,
  options: RequestOptions = {},
): Promise<EpisodeDownloadDTO> => api.getEpisodeDownload(seriesId, season, number, options);

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * Human size for the release table. Binary units (1024) because torrent clients and the api's
 * `size` column both speak bytes; one decimal keeps `1.4 GB` readable without lying about precision.
 */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${SIZE_UNITS[unit] ?? 'B'}`;
};

/** Subtitle verdict as the one word a user scanning the table needs. */
export const subsLabel = (subs: SubtitleVerdict): string => {
  switch (subs) {
    case 'ptbr':
      return 'PT-BR';
    case 'multi':
      return 'Multi';
    case 'eng':
      return 'Inglês';
    case 'raw':
      return 'Raw';
    case 'unknown':
      return 'Desconhecido';
  }
};

/** Scorer verdict, in PT-BR because it is user-facing. */
export const verdictLabel = (verdict: ReleaseVerdict): string => {
  switch (verdict) {
    case 'accepted':
      return 'Aprovado';
    case 'rejected':
      return 'Rejeitado';
    case 'unsure':
      return 'Em dúvida';
  }
};

/**
 * Why the scorer rejected or flagged a row, as the sentence the user needs (T9.8).
 *
 * The codes are machine tokens (`episode_pack`, `rejected_term:camrip`, …); printing them verbatim
 * told the user nothing. PT-BR because it is user-facing, and an unknown code falls back to the raw
 * string so a code added later is never hidden.
 */
export const rejectedReasonLabel = (reason: string): string => {
  if (reason.startsWith('rejected_term:')) {
    return `Contém termo descartado: ${reason.slice('rejected_term:'.length)}`;
  }
  if (reason.startsWith('missing_required:')) {
    return `Falta ${reason.slice('missing_required:'.length)}`;
  }

  switch (reason) {
    case 'episode_pack':
      return 'Pacote completo, não é este episódio';
    case 'episode_missing':
      return 'Sem número de episódio';
    case 'episode_mismatch':
      return 'Episódio diferente';
    case 'title_mismatch':
      return 'Título não confere';
    default:
      return reason;
  }
};

export const verdictTone = (verdict: ReleaseVerdict): 'success' | 'danger' | 'warning' => {
  switch (verdict) {
    case 'accepted':
      return 'success';
    case 'rejected':
      return 'danger';
    case 'unsure':
      return 'warning';
  }
};

/** Only accepted rows are grabbable; unsure is a deliberate "needs a human" verdict. */
export const isGrabbable = (release: ReleaseDTO): boolean => release.verdict === 'accepted';

/** Approved rows in the API's order — the options the screen may offer (T19.2). */
export const approvedOptions = (releases: readonly ReleaseDTO[]): ReleaseDTO[] =>
  releases.filter(isGrabbable);

/** A `refresh=true` read walks the indexers on top of the priced read, so it gets a bigger budget. */
export const EPISODE_OPTIONS_TIMEOUT_MS = 120_000;

export interface EpisodeOptionsQuery {
  /** Omitted for a film: the request then carries neither `season` nor `episode` (T9.15). */
  season?: number;
  episode?: number;
}

export interface EpisodeOptionsResult {
  /** Approved rows only, in the order the api answered (score desc) — never re-sorted. */
  releases: ReleaseDTO[];
  /** `true` when the indexers were searched because the stored read had no approved row. */
  searched: boolean;
}

/**
 * The options one episode may download from (T19.2): the stored approved rows, or — when there is
 * none — one `refresh=true` search. Both reads run on `RELEASES_TIMEOUT_MS` (a priced read is not an
 * 8 s request); the search that also walks the indexers gets `EPISODE_OPTIONS_TIMEOUT_MS`, and the
 * fallback runs exactly once.
 */
export const fetchEpisodeOptions = async (
  seriesId: number,
  query: EpisodeOptionsQuery = {},
  options: RequestOptions = {},
): Promise<EpisodeOptionsResult> => {
  const stored = approvedOptions(await fetchReleases(seriesId, query, options));
  if (stored.length > 0) return { releases: stored, searched: false };
  const fresh = await fetchReleases(
    seriesId,
    { ...query, refresh: true },
    { ...options, timeoutMs: EPISODE_OPTIONS_TIMEOUT_MS },
  );
  return { releases: approvedOptions(fresh), searched: true };
};

/** Display helpers for values the parser may not have found. */
export const resolutionLabel = (release: ReleaseDTO): string => release.parsed.resolution ?? '—';

/**
 * Scorer points for the `Pontos` column. Shown verbatim so the user can see the ranking reason
 * beside the verdict; the table never re-sorts by it because the API already ordered the rows.
 */
export const scoreLabel = (release: ReleaseDTO): string =>
  Number.isFinite(release.score) ? String(release.score) : '—';

export const groupLabel = (release: ReleaseDTO): string => release.parsed.group ?? '—';

/**
 * Seeder count as the options row states it (T23.1).
 *
 * The API keeps `null` for "this indexer's feed carries no count" (TokyoTosho) and `0` for a
 * measured dead torrent. A row the API serves is never dead, so the only thing left for `null` is
 * the dash: printing `null seeders` would leak the wire value, and `0 seeders` would be a lie.
 */
export const seedersLabel = (release: ReleaseDTO): string =>
  release.seeders === null ? '— seeders' : `${release.seeders} seeders`;
