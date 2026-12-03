import { visualContract } from './screen';

/**
 * `/scoring` — the global rules screen (T11.3).
 *
 * Same setup layout as the per-series page, one card per value set: the anchor is the first card
 * of the «Valores» tab, which only exists after `GET /api/v1/scoring` has answered. The panel and
 * the tab strip are pinned because the value editor is the tallest form in the app and a padding
 * change there is invisible to every jsdom test.
 */
visualContract({
  name: 'scoring',
  route: '/scoring',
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
