import { visualContract } from './screen';

/**
 * `/anilist/16498` — the preview of an entry the library does not track (T9.16).
 *
 * 16498 is *Shingeki no Kyojin* in the recorded answer (`anilist-16498.json`, captured from the
 * sandbox's own `/api/v1/metadata/anilist/16498`), and it is deliberately not one of the fourteen
 * series of the library fixture, so the screen paints its «Adicionar à biblioteca» branch — the
 * one with the mode dialog — instead of the «open in library» one.
 *
 * The anchor is the title inside the ficha: the skeleton branch has no `h1`, so waiting for it is
 * waiting for the read to have answered and the card to have been laid out.
 */
visualContract({
  name: 'anilist',
  route: '/anilist/16498',
  anchor: '.anime-preview-page .ui-page-header-title',
  grid: null,
  boxes: {
    page: '.anime-preview-page',
    header: '.anime-preview-page .ui-page-header',
    title: '.anime-preview-page .ui-page-header-title',
    subtitle: '.anime-preview-page .ui-page-header-subtitle',
    add: '.anime-preview-page .ui-page-header-actions',
    card: '.anime-preview-page .ui-card',
  },
});
