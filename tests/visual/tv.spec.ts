import { visualContract } from './screen';

/**
 * `/tv` — the 10-foot shelf.
 *
 * It has no sidebar from the desktop shell (the rail is its own `TvSidebar`), so this spec pins the
 * TV's own 88 px rail against the wall: the wall is the grid, the sections are the bands, and the
 * tile box is what makes a font-scale or padding change visible from the couch distance it is
 * designed for.
 */
visualContract({
  name: 'tv',
  route: '/tv',
  anchor: '#tv-section-library .tv-home-grid > *',
  grid: '#tv-section-library .tv-home-grid',
  boxes: {
    shell: '.tv-shell',
    home: '.tv-home',
    rail: '.tv-sidebar',
    recent: '#tv-section-recent',
    shelf: '#tv-section-library',
    shelfTile: '#tv-section-library .tv-home-grid > *:first-child',
  },
});
