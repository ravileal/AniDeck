import type { QueueItemDTO } from '../../api/types';

/**
 * When a season read is allowed to fire after the queue stream moves.
 *
 * A burst of `queue` frames is one change of state as far as the screen is concerned: the api
 * stamps a row several times while a torrent is prepared and imported, and reading the season once
 * per frame would paint the same list again and again. One window absorbs the burst; the read
 * happens on its trailing edge, so it carries the last state of the burst.
 */
export const SEASON_REFRESH_WINDOW_MS = 1_000;

/**
 * What the row's status and verbs are drawn from, and nothing else.
 *
 * `updatedAt`, `createdAt`, `attempts` and `timeline` move whenever the api re-stamps a row; a
 * frame that only touches those buys no read. The fields below are the ones the episode row reads
 * to decide its badge, its share and its verbs. `episodes` is sorted so an order change in the
 * frame is not a change of the season.
 */
const rowSegment = (item: QueueItemDTO): string =>
  [
    item.id,
    item.state,
    item.phase ?? '',
    item.prepareError ?? '',
    item.lastError ?? '',
    item.pausedAt ?? '',
    [...item.episodes].sort((left, right) => left - right).join(','),
  ].join('|');

/**
 * The rows of one season, reduced to the fields the screen paints.
 *
 * `null` means the stream has not answered yet — no frame, so no opinion and no read to ask for.
 * An empty string is a real signature: this season has nothing in the queue, which is different
 * from not knowing. The segments are ordered by row id so the signature does not depend on the
 * order the api happened to build the list in.
 */
export const seasonQueueSignature = (
  items: readonly QueueItemDTO[] | null,
  seriesId: number,
  season: number,
): string | null => {
  if (items === null) return null;
  return items
    .filter((item) => item.seriesId === seriesId && item.season === season)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map(rowSegment)
    .join(';');
};
