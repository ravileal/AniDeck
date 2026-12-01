import { useEffect } from 'react';

/**
 * Re-reads the season when the document comes back into view (T37, rule 2 of the screen).
 *
 * A whole-page trip to the player and back is a fresh document, and `pageshow` is the moment the
 * browser says the page is live again — that is when the episode the viewer just watched needs its
 * new position. `visibilitychange` covers the tab that was hidden instead of unloaded. The first
 * `pageshow` of a document is its own load, so it is skipped: the hook is not a duplicate of mount.
 */
export function useSeasonRefresh(reload: () => void): void {
  useEffect(() => {
    let seen = false;
    const refresh = (): void => {
      if (!seen) {
        seen = true;
        return;
      }
      reload();
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);
}
