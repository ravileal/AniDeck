/**
 * Where the ring was, when the screen came back (task T37, F3).
 *
 * The TV leaves the app to play: the player is another origin, so `location.href` is a whole-page
 * navigation and coming back (`history.back()`) is a *fresh document*. A React state that lived in
 * the previous page is gone by then, and a remote cannot click the card again — so the ring's stop
 * has to be written down somewhere that survives the round trip.
 *
 * `sessionStorage` is the only store with the three properties that matter here: it is per tab (a
 * second window keeps its own), it survives a full navigation inside the same tab (the browser
 * restores it for the session), and it never leaks to another origin (the player cannot read it).
 *
 * Keys are `screen` strings chosen by the screens (`shelf`, `series:<id>`), and the value is the
 * *card id* the ring was on — an id, not an index, because the queue is live and a row can appear
 * or disappear between the two visits while the card the viewer chose is still the same one.
 *
 * Every access is guarded: a browser with storage disabled (Safari private mode, a kiosk profile)
 * throws on `sessionStorage`, and focus restoration is a nicety — it must never break the screen.
 */

const KEY_PREFIX = 'anime-tracker:tv-focus:';

/** A screen name plus, when it makes sense, the id of what the screen shows (`series:4`). */
export const tvFocusMemory = {
  /** Writes the stop for `screen`; a storage that refuses the write is silently ignored. */
  remember(screen: string, id: string): void {
    try {
      window.sessionStorage.setItem(KEY_PREFIX + screen, id);
    } catch {
      // Storage off (private mode, quota, a policy on the device): the ring starts at the top.
    }
  },

  /** The stop written by the last visit, or `null` when there is none. */
  recall(screen: string): string | null {
    try {
      const value = window.sessionStorage.getItem(KEY_PREFIX + screen);
      return value === null || value.trim() === '' ? null : value;
    } catch {
      return null;
    }
  },

  /** Drops the stop — for a screen whose card stopped existing, so the next visit starts clean. */
  forget(screen: string): void {
    try {
      window.sessionStorage.removeItem(KEY_PREFIX + screen);
    } catch {
      // Same as `remember`: no storage, nothing to forget.
    }
  },
};

/** Storage keys of the two TV screens, kept here so the write and the read cannot drift apart. */
export const TV_SHELF_FOCUS = 'shelf';

/** The series screen's stop belongs to one series: the same season, the same episode list. */
export const tvSeriesFocus = (seriesId: number | string): string => `series:${seriesId}`;
