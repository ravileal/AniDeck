import { api, request, withQuery } from './client';
import type { RequestOptions } from './client';
import type {
  CoverageDTO,
  ListCoverageQuery,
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

/** `GET /api/v1/series/:id/releases?season=&episode=` — searches every enabled indexer. */
export const fetchReleases = (
  seriesId: number,
  query: ListReleasesQuery = {},
  options: RequestOptions = {},
): Promise<ReleaseDTO[]> => api.listReleases(seriesId, query, options);

/**
 * `GET /api/v1/series/:id/releases/coverage?season=` (task T9.9).
 *
 * Database only: the api never searches and never writes, so this is cheap enough to refetch every
 * time the selected episode's release list finishes loading. It lives here rather than on the shared
 * `api` client object because the client is not part of this task's scope.
 */
export const fetchCoverage = (
  seriesId: number,
  query: ListCoverageQuery = {},
  options: RequestOptions = {},
): Promise<CoverageDTO> =>
  request<CoverageDTO>(
    withQuery(`/api/v1/series/${encodeURIComponent(String(seriesId))}/releases/coverage`, {
      ...query,
    }),
    options,
  );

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

/** Display helpers for values the parser may not have found. */
export const resolutionLabel = (release: ReleaseDTO): string => release.parsed.resolution ?? '—';

/**
 * Scorer points for the `Pontos` column. Shown verbatim so the user can see the ranking reason
 * beside the verdict; the table never re-sorts by it because the API already ordered the rows.
 */
export const scoreLabel = (release: ReleaseDTO): string =>
  Number.isFinite(release.score) ? String(release.score) : '—';

export const groupLabel = (release: ReleaseDTO): string => release.parsed.group ?? '—';
