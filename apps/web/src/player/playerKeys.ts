/**
 * Where a remote press stops being the screen's and becomes the player's (T38).
 *
 * The library has no `window` listener on purpose: the host routes every key through
 * `handleKey(key)`, which answers `true` when the player consumed it (play/pause, seek, volume,
 * subtitle menu, Esc). That answer is what decides whether the press is also swallowed for the
 * rest of the page — a `true` the screen ignores turns one press into two actions.
 *
 * Two of the TV's keys do not arrive as a `key`: webOS' back button is a raw `keyCode` 461, so it is
 * translated to `Escape` here, exactly like `tvActionFor` does for the focus ring.
 */

/** webOS' back key: a `keyCode` with no usable `key`. */
export const TV_BACK_KEY_CODE = 461;

/** The key name to hand `handleKey`, or `null` when the press carries no key at all. */
export function playerKeyOf(event: { key?: string; keyCode?: number }): string | null {
  if (event.keyCode === TV_BACK_KEY_CODE) return 'Escape';
  const key = typeof event.key === 'string' ? event.key.trim() : '';
  if (key === '' || key === 'Unidentified' || key === 'Dead') return null;
  return key;
}
