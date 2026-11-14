/**
 * How the TV screen leaves itself (task T37, F2/F3 seam).
 *
 * Two whole-page moves, deliberately not wrapped in the router:
 *
 * - the player is another origin (`liveplay`), so it is a `location.href` — the plan's decision 3.
 *   The desktop keeps its `PlayerModal` with the iframe; the TV cannot, because remote keys do not
 *   cross an iframe boundary reliably and the player already has its own TV chrome;
 * - the back key climbs one level with `history.back()`, which is what "voltar" means on webOS.
 *
 * Kept as an object — not two bare functions — because that is the seam a test can observe: jsdom
 * forbids assigning `window.location.href`, so the assertions replace these two methods instead of
 * pretending a navigation happened.
 *
 * **T38: nothing calls `open` any more.** The player is mounted in-app (`/tv/play`), so the TV never
 * leaves the document; the screens navigate with the router. `back` is still the honest webOS
 * gesture and stays for the screens that have no destination of their own.
 */
export const tvNavigation = {
  /** Abre o player em página inteira (nunca o modal/iframe do desktop). */
  open(url: string): void {
    window.location.href = url;
  },
  /** Um nível acima: o histórico do navegador é o único "pai" que a TV tem. */
  back(): void {
    window.history.back();
  },
};
