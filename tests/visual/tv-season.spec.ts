import { visualContract } from './screen';

/**
 * `/tv/season` — «Lançamentos» on the television (T51 §3, T63).
 *
 * The wall paints only after the first page of the cour has answered, so the anchor is a tile of
 * `[data-tv-season]`'s grid. The stub answers the recorded page and says it is the last one
 * (`x-season-has-next: false`), which is what makes the foot read «Fim da temporada» instead of
 * walking an endless cour — the lazy list is otherwise a screen that keeps painting while it is
 * measured.
 *
 * The rail and the head are pinned because the 10-foot layout is where an 88 px rail turning into
 * a 264 px one is a change of genre, not of spacing.
 */
visualContract({
  name: 'tv-season',
  route: '/tv/season',
  anchor: '[data-tv-season] .tv-home-grid > *',
  grid: '[data-tv-season] .tv-home-grid',
  boxes: {
    shell: '.tv-shell',
    rail: '.tv-sidebar',
    season: '[data-tv-season]',
    head: '.tv-season-head',
    wall: '[data-tv-season] .tv-home-grid',
    firstTile: '[data-tv-season] .tv-home-grid > *:first-child',
    foot: '[data-tv-season-foot]',
  },
});
