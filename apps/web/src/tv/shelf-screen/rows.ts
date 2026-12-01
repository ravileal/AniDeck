import type { TvHomeCard, ShelfId, ShelfInput } from './types';
import { continueCard, libraryCard, recentCard, sectionCard } from './cards';
import { continueEpisodeOf, recentHitOf } from './hits';
import { parseInstant } from './labels';

/**
 * Which series lands on which shelf, and in what order — the pure half of `buildSections`.
 *
 * The three lists are built together on purpose: one walk over the A–Z library feeds all of them,
 * and each series is looked at once, so «recent» and «continue» cannot disagree about which episode
 * is the live one. A section's heading and the rule that an empty section is left out stay with the
 * screen (`buildSections`), because they are what the viewer sees, not how the rows are chosen.
 */

/** One card list per shelf. A list may be empty; the screen decides whether that shelf is painted. */
export type ShelfRows = Record<ShelfId, TvHomeCard[]>;

/** The three card lists, each in the order the viewer asked to read it. */
export function shelfRows({ series, episodesById, now }: ShelfInput): ShelfRows {
  const ordered = [...series].sort((left, right) =>
    left.titleRomaji.localeCompare(right.titleRomaji, 'pt-BR', {
      sensitivity: 'base',
      numeric: true,
    }),
  );

  const recent: Array<{ card: TvHomeCard; at: number; upcoming: boolean }> = [];
  const watching: Array<{ card: TvHomeCard; at: number }> = [];
  const library: TvHomeCard[] = [];

  for (const item of ordered) {
    const episodes = episodesById[item.id] ?? [];

    const hit = recentHitOf(item, episodes, now);
    if (hit !== null) {
      recent.push({ card: recentCard(item, hit, now), at: hit.at, upcoming: hit.upcoming });
    }

    const episode = continueEpisodeOf(episodes);
    if (episode !== null) {
      watching.push({ card: continueCard(item, episode), at: parseInstant(episode.airDate) ?? 0 });
    }

    library.push(libraryCard(item));
  }

  return {
    recent: sortRecent(recent).map((row) => sectionCard('recent', row.card)),
    continue: sortWatching(watching).map((row) => sectionCard('continue', row.card)),
    library: library.map((card) => sectionCard('library', card)),
  };
}

/** Aired first (newest on top), then what is still to come (soonest first). */
const sortRecent = (
  rows: Array<{ card: TvHomeCard; at: number; upcoming: boolean }>,
): Array<{ card: TvHomeCard; at: number; upcoming: boolean }> =>
  rows.sort((left, right) => {
    if (left.upcoming !== right.upcoming) return left.upcoming ? 1 : -1;
    return left.upcoming ? left.at - right.at : right.at - left.at;
  });

/** The episode watched most recently is the one to resume; without a date, A–Z is the tie-break. */
const sortWatching = (
  rows: Array<{ card: TvHomeCard; at: number }>,
): Array<{ card: TvHomeCard; at: number }> => rows.sort((left, right) => right.at - left.at);
