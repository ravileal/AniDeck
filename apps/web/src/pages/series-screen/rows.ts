import { downloadPercentFor } from '../../api/series';
import { transferForEpisode } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import type {
  EpisodeDTO,
  QueueItemDTO,
  SeriesDetailDTO,
  TorrentProgressDTO,
} from '../../api/types';

/**
 * The rows of one tracked item, and the identity the screen keys them by.
 *
 * One tracked item is one season (T9.15): the api returns only that season, and the filtering here
 * keeps a stale payload from another cour out. A film is one row labelled `Filme`, always.
 */

/** `Filme` for a film; `E03` otherwise — the number, never a title the api does not fill (T26.3). */
export const episodeCode = (episode: EpisodeDTO, movie: boolean): string =>
  movie ? 'Filme' : `E${String(episode.number).padStart(2, '0')}`;

/** Stable identity of an episode row across synthetic and persisted rows (T19.2). */
export const rowKey = (episode: EpisodeDTO): string => `${episode.season}:${episode.number}`;

/** The table's React key: a synthetic row has no id, so its season and number are the identity. */
export const tableRowKey = (episode: EpisodeDTO): string =>
  episode.id === null ? `synthetic:${episode.season}:${episode.number}` : String(episode.id);

/** The one row a film renders even without an episode count (T9.15): no id, read-only, like any
 * synthetic row. It counts as aired — a film is one released item, with no "future" side. */
export const movieRow = (series: SeriesDetailDTO): EpisodeDTO => ({
  id: null,
  seriesId: series.id,
  season: series.season,
  number: 1,
  title: null,
  airDate: null,
  monitored: series.monitored,
  hasFile: false,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
  file: null,
  status: series.monitored ? 'ready' : 'untracked',
  download: null,
  pack: null,
  synthetic: true,
});

/** The season's episodes in airing order; a film narrows to its single `Filme` row. */
export const selectSeasonEpisodes = (series: SeriesDetailDTO | null): EpisodeDTO[] => {
  if (series === null) return [];
  const ordered = series.episodes
    .filter((item) => item.season === series.season)
    .sort((left, right) => left.number - right.number);
  if (series.format !== 'MOVIE') return ordered;
  return [ordered[0] ?? movieRow(series)];
};

/**
 * The download modal's label: a film says `Filme`; an episode needs no label, its number is on the
 * row that opened the modal (T9.15).
 */
export const modalLabel = (movie: boolean): string | undefined => (movie ? 'Filme' : undefined);

/**
 * The options modal's label: `Filme`, the episode's own code, or nothing while no row is picked —
 * the modal is laid out before it has an episode, and an empty label is not a `null` one.
 */
export const optionsLabel = (episode: EpisodeDTO | null, movie: boolean): string =>
  movie ? 'Filme' : episode === null ? '' : episodeCode(episode, false);

/**
 * T64: the download share of every in-flight row, from the queue stream the api already serves.
 * The number is only ever painted for a row the api says is `downloading`, and a sample that is not
 * there yet leaves the button plain — a border filled to a guessed percentage is worse than none.
 */
export const buildProgressFor = (
  series: SeriesDetailDTO | null,
  episodes: readonly EpisodeDTO[],
  items: readonly QueueItemDTO[] | null,
  torrents: ReadonlyMap<string, TorrentProgressDTO>,
): ReadonlyMap<string, number> => {
  const map = new Map<string, number>();
  if (series === null || items === null) return map;
  for (const episode of episodes) {
    if (episode.status !== 'downloading') continue;
    const percent = downloadPercentFor(items, torrents, {
      seriesId: series.id,
      season: series.season,
      number: episode.number,
    });
    if (percent !== null) map.set(rowKey(episode), percent);
  }
  return map;
};

/**
 * What the download client says about each row's torrent, per `season:number`.
 *
 * `status === 'downloading'` is the api's word for "a queue row covers this episode and is in
 * flight" — it does not mean the client holds the torrent, let alone that bytes move. The badge
 * needs the client's own sample, so the page joins it here once and the cell reads a verdict
 * instead of re-deriving it. `clientKnown` is the caller's fact that the stream is live and fresh:
 * only then does a missing sample prove the torrent is absent.
 */
export const buildTransferFor = (
  series: SeriesDetailDTO | null,
  episodes: readonly EpisodeDTO[],
  items: readonly QueueItemDTO[] | null,
  torrents: ReadonlyMap<string, TorrentProgressDTO>,
  clientKnown: boolean,
): ReadonlyMap<string, TransferVerdict> => {
  const map = new Map<string, TransferVerdict>();
  if (series === null) return map;
  const rows = items ?? [];
  for (const episode of episodes) {
    if (episode.status !== 'downloading') continue;
    const transfer = transferForEpisode(
      rows,
      torrents,
      { seriesId: series.id, season: series.season, number: episode.number },
      clientKnown,
    );
    if (transfer !== null) map.set(rowKey(episode), transfer);
  }
  return map;
};
