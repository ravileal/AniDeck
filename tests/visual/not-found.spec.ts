import { visualContract } from './screen';

/**
 * `/nao-existe` — the 404, inside the shell.
 *
 * It has no data to wait for: the anchor is the empty state's title, which is the first node of
 * the screen and is painted with the route. The rail is still the desktop rail, so the contract is
 * that a stale bookmark lands on a full page with a way back, not on a bare sentence.
 */
visualContract({
  name: 'not-found',
  route: '/nao-existe',
  anchor: '.ui-empty-state-title',
  grid: null,
  boxes: {
    page: '.ui-empty-state',
    title: '.ui-empty-state-title',
    description: '.ui-empty-state-description',
    action: '.ui-empty-state-action',
    link: '.ui-empty-state-action .app-link',
  },
});
