import { visualContract } from './screen';

/**
 * `/series/2/scoring` — the per-series override of the scoring rules (T9.11).
 *
 * The screen only paints once the series' effective profile has answered: before that it is the
 * `ScoringLoading` placeholder, which has no `.ui-card` at all. The anchor is therefore the first
 * weight card inside the tab panel, and the tab strip plus the header's three actions are pinned
 * by box because the setup layout is what a change to `PageHeader` or `Tabs` moves first.
 *
 * The fixture is the sandbox's own answer for series 2 (`series-scoring.json`), so the number of
 * weight cards and the copy of the source banner are the ones the api really sends.
 */
visualContract({
  name: 'series-scoring',
  route: '/series/2/scoring',
  anchor: '.scoring-page [role="tabpanel"] .ui-card',
  grid: null,
  boxes: {
    page: '.scoring-page',
    header: '.scoring-page .ui-page-header',
    title: '.scoring-page .ui-page-header-title',
    actions: '.scoring-page .ui-page-header-actions',
    tabs: '.scoring-page .ui-tabs',
    panel: '.scoring-page [role="tabpanel"]',
    card: '.scoring-page [role="tabpanel"] .ui-card:first-of-type',
  },
});
