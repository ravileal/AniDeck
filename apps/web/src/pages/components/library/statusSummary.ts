import type { LibraryStatusFilter } from './LibraryFilters';

/**
 * The header's census line (task T-H1).
 *
 * The subtitle is derived from the array already loaded (`1 em exibição · 11 finalizadas · 2
 * anunciadas`) — the same numbers the pill row prints, in the mockup's order. A zero still prints:
 * the header is the shelf's census, and a missing line would read as "no such state" rather than
 * "none right now". Pure and exported because the empty-filter copy agrees with the same nouns.
 */

/** `1 finalizada` / `11 finalizadas`: the count and its noun, agreeing in PT-BR. */
export const counted = (count: number, singular: string, plural: string): string =>
  `${count} ${count === 1 ? singular : plural}`;

/**
 * The three statuses the shelf is read by. "em exibição" does not inflect (`1 em exibição`, `2 em
 * exibição`), so it passes the same word twice.
 */
export const statusSummary = (counts: Record<LibraryStatusFilter, number>): string =>
  [
    counted(counts.releasing, 'em exibição', 'em exibição'),
    counted(counts.finished, 'finalizada', 'finalizadas'),
    counted(counts.announced, 'anunciada', 'anunciadas'),
  ].join(' · ');
