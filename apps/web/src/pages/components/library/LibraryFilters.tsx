import type { ReactElement } from 'react';
import type { SeriesDTO } from '../../../api/types';

/**
 * The shelf's status filter (task T-H2).
 *
 * The four pills are the whole `?status=` vocabulary: `all` (the absent parameter), `releasing`,
 * `finished` and `announced`. The three named ones are exactly the card tag's buckets, so a series
 * that reads "em exibição" on its cover is also the one the "Em exibição" pill keeps — one
 * vocabulary, one mapping. A row whose `airingStatus` is `null`, `CANCELLED` or `HIATUS` belongs to
 * no named bucket and is therefore only visible under "Todas": an unknown state is not a claim, and
 * inventing a fourth pill for it would be one.
 *
 * The helpers are pure and exported because the page owns the filtering (the grid only ever gets an
 * already-filtered list) and the header's counts derive from the same numbers the pills print.
 */

export type LibraryStatusFilter = 'all' | 'releasing' | 'finished' | 'announced';

/** The AniList status each named pill keeps; `all` has no status of its own. */
const FILTER_STATUS: Record<Exclude<LibraryStatusFilter, 'all'>, string> = {
  releasing: 'RELEASING',
  finished: 'FINISHED',
  announced: 'NOT_YET_RELEASED',
};

/** The pill's copy, in reading order: the whole shelf first, then the three states. */
const FILTERS: ReadonlyArray<{ value: LibraryStatusFilter; label: string }> = [
  { value: 'all', label: 'Todas' },
  { value: 'releasing', label: 'Em exibição' },
  { value: 'finished', label: 'Finalizadas' },
  { value: 'announced', label: 'Anunciadas' },
];

const isFilter = (value: string): value is LibraryStatusFilter =>
  FILTERS.some((filter) => filter.value === value);

/**
 * `?status=` read the way `?q=` is read: straight from the URL, no second state to keep in sync.
 * Anything the page does not publish (a typo, a hand-edited address) reads as "Todas" instead of an
 * empty shelf.
 */
export const parseStatusFilter = (raw: string | null): LibraryStatusFilter =>
  raw !== null && isFilter(raw) ? raw : 'all';

const keeps = (series: SeriesDTO, filter: LibraryStatusFilter): boolean =>
  filter === 'all' || (series.airingStatus ?? null) === FILTER_STATUS[filter];

/** How many of the shelf's series each pill stands for; `all` counts the whole array. */
export const libraryStatusCounts = (series: SeriesDTO[]): Record<LibraryStatusFilter, number> => ({
  all: series.length,
  releasing: series.filter((item) => keeps(item, 'releasing')).length,
  finished: series.filter((item) => keeps(item, 'finished')).length,
  announced: series.filter((item) => keeps(item, 'announced')).length,
});

/** The list the grid receives: filtered here, never inside `LibraryResults`. */
export const filterByStatus = (series: SeriesDTO[], filter: LibraryStatusFilter): SeriesDTO[] =>
  filter === 'all' ? series : series.filter((item) => keeps(item, filter));

export interface LibraryFiltersProps {
  value: LibraryStatusFilter;
  counts: Record<LibraryStatusFilter, number>;
  onChange: (next: LibraryStatusFilter) => void;
}

/**
 * The pill row above the grid. All four pills always render — a shelf with nothing on air still
 * says "Em exibição 0": a pill that disappears with the data makes the user hunt for a control that
 * moved, and "0 anunciadas" is a sentence that reads fine on its own.
 */
export function LibraryFilters({ value, counts, onChange }: LibraryFiltersProps): ReactElement {
  return (
    <div
      role="group"
      aria-label="Filtrar a biblioteca"
      style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}
    >
      {FILTERS.map((filter) => {
        const active = filter.value === value;
        return (
          <button
            key={filter.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(filter.value)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 28,
              padding: '0 11px',
              border: `1px solid ${active ? 'var(--accent)' : 'var(--ui-border)'}`,
              borderRadius: 999,
              background: active ? 'var(--ui-surface-2)' : 'transparent',
              color: active ? 'var(--accent)' : 'var(--muted)',
              fontFamily: 'inherit',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {filter.label}
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                color: 'inherit',
              }}
            >
              {counts[filter.value]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
