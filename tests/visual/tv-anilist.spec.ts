import { visualContract } from './screen';

/**
 * `/tv/anilist/16498` — the TV's search preview (T46 §3).
 *
 * It is a full-bleed screen (backdrop, poster, title, three action rows), so the anchor is the
 * title element the ready branch paints — `[data-tv-preview-title]` — and not the poster: the
 * backdrop and the poster are drawn from the same answer, but the title is the node the screen
 * adds last.
 *
 * The same fixture as the desktop preview (`anilist-16498.json`): 16498 is not in the library, so
 * the three actions are «voltar / baixar tudo / apenas adicionar».
 */
visualContract({
  name: 'tv-anilist',
  route: '/tv/anilist/16498',
  anchor: '[data-tv-preview-title]',
  grid: null,
  boxes: {
    preview: '[data-tv-preview]',
    body: '.tv-preview-body',
    poster: '[data-tv-preview-cover]',
    title: '[data-tv-preview-title]',
    actions: '.tv-preview-actions',
    firstAction: '.tv-preview-action:first-child',
  },
});
