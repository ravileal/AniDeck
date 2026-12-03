import { visualContract } from './screen';

/**
 * `/` — the library. The screen the column regression hit.
 *
 * The grid is the contract: `ItemGrid` derives its column count from the container and the floor
 * `minColumnWidth`, so a 24 px change in the rail, the page padding or the floor itself moves the
 * count without touching a single test that renders in jsdom. The resume strip and the title block
 * are pinned by box for the same reason: both were "redesigned" accidentally by a sibling change.
 */
visualContract({
  name: 'library',
  route: '/',
  anchor: '.library-page .ui-item-grid-cell',
  grid: '.library-page .ui-item-grid',
  boxes: {
    page: '.library-page',
    header: '.library-header',
    title: '.library-header h1',
    resume: 'section[aria-label="Continuar assistindo"]',
    resumeCard: 'section[aria-label="Continuar assistindo"] li:first-child',
    grid: '.library-page .ui-item-grid',
    card: '.library-page .ui-item-grid-cell:first-child > *',
    cardTitle: '.library-page .ui-item-grid-cell:first-child .ui-item-title',
    strip: '.library-season-strip',
  },
});
