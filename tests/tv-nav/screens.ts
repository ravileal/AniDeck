/**
 * The four TV screens under the arrow-key contract, and the visual regions each one is made of.
 *
 * `focusables` is the real selector the engine uses: every ring stop in the app carries
 * `data-tv-card` (`TvHomeTile`, `SeasonTile`, `SeasonHeader`, `SituationColumn`, `StillCard`,
 * `SeriesBackdrop`, the preview actions), and the rail's items carry `data-section-id`. Nothing is
 * discovered from `[tabindex]`: every ring stop is `tabIndex={-1}` on purpose (the remote is the
 * only way in), so the attribute would find none of them.
 *
 * The rail is in scope wherever the remote can reach it: `/tv` and `/tv/season` hand `←` on the
 * leftmost column over to it (`useRailReturn`, `useSeasonRail`), and the two detail screens do the
 * same from their facts column (`TvRailEdge`) — the dock is a stop of all four.
 *
 * `regions` are the visual bands the spatial oracle reasons about. They are containers, not the
 * stop map: a section of the shelf, the rail, the tabs row, the wall, the chips, the episode list.
 */
export interface RegionSpec {
  name: string;
  selector: string;
}

export interface ScreenSpec {
  /** Stable id, also the graph file name. */
  name: string;
  route: string;
  /** Selector that only exists once the screen's own data has painted. */
  anchor: string;
  focusables: string;
  regions: RegionSpec[];
  /** Regions whose `←` hands the ring to the rail — the screen's declared hand-over. */
  railFrom: string[];
}

const RAIL: RegionSpec = { name: 'rail', selector: '[data-tv-rail]' };

export const SCREENS: readonly ScreenSpec[] = [
  {
    name: 'tv',
    route: '/tv',
    anchor: '#tv-section-library .tv-home-grid > *',
    focusables: '[data-tv-card], [data-section-id]',
    regions: [
      RAIL,
      { name: 'recent', selector: '#tv-section-recent' },
      { name: 'continue', selector: '#tv-section-continue' },
      { name: 'library', selector: '#tv-section-library' },
    ],
    railFrom: ['recent', 'continue', 'library'],
  },
  {
    name: 'tv-season',
    route: '/tv/season',
    anchor: '[data-tv-season] .tv-home-grid > *',
    focusables: '[data-tv-card], [data-section-id]',
    regions: [
      RAIL,
      { name: 'pasts', selector: '.tv-season-pasts' },
      { name: 'tabs', selector: '.tv-season-tabs' },
      { name: 'wall', selector: '[data-tv-season-grid]' },
    ],
    railFrom: ['wall'],
  },
  {
    name: 'tv-series',
    route: '/tv/series/2',
    anchor: '[data-tv-series] .tv-series-item',
    focusables: '[data-tv-card], [data-section-id]',
    regions: [
      RAIL,
      { name: 'back', selector: '.tv-series-back' },
      { name: 'chips', selector: '.tv-series-chips' },
      { name: 'removal', selector: '[data-tv-removal-surface]' },
      { name: 'episodes', selector: '[data-tv-shelf]' },
    ],
    // The facts column is the screen's left edge: `←` on it hands the ring to the rail's dock.
    railFrom: ['back', 'chips', 'removal'],
  },
  {
    name: 'tv-anilist',
    route: '/tv/anilist/16498',
    anchor: '[data-tv-preview-title]',
    focusables: '[data-tv-card], [data-section-id]',
    regions: [RAIL, { name: 'actions', selector: '.tv-preview-actions' }],
    railFrom: ['actions'],
  },
];
