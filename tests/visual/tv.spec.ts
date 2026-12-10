import { visualContract } from './screen';

/**
 * `/tv` — the 10-foot shelf.
 *
 * Its navigation is the TV's own top bar (`TvTopNav`), not the desktop shell: this spec pins the
 * bar against the wall, because the wall is the grid, the sections are the bands, and the tile box
 * is what makes a font-scale or padding change visible from the couch distance it is designed for.
 */
visualContract({
  name: 'tv',
  route: '/tv',
  anchor: '#tv-section-library .tv-home-grid > *',
  grid: '#tv-section-library .tv-home-grid',
  boxes: {
    shell: '.tv-shell',
    home: '.tv-home',
    nav: '.tv-topnav',
    recent: '#tv-section-recent',
    shelf: '#tv-section-library',
    shelfTile: '#tv-section-library .tv-home-grid > *:first-child',
  },
});
