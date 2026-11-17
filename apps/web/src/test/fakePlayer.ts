import type { PlayerHandle, PlayerMountOptions } from '../player/playerMount';

/**
 * A stand-in for `@ravileal/liveplay-player`, for the two screens that mount it (T38).
 *
 * The real artifact is a 1 MB HLS bundle that needs `MediaSource`, a `<video>` that can decode and a
 * player server to talk to; a jsdom test can only prove it crashed. What the screens owe the library
 * is a *contract*, and that is what this fake records: the container, the `{baseUrl, token, target,
 * autoplay, title}` it was mounted with, every key handed to `handleKey`, and whether it was
 * destroyed on unmount. The library derives the subtitle from the file (0.3.12), so there is no
 * `translate` option to record.
 *
 * Test files install it with a hoisted mock that returns this module:
 *
 * ```ts
 * vi.mock('../../player/playerMount', () => import('../../test/fakePlayer'));
 * ```
 */
export interface PlayerMountRecord {
  container: HTMLElement;
  options: PlayerMountOptions;
  /** Keys handed to `handleKey`, in order. */
  keys: string[];
  /** Whether `destroy()` was called (the unmount path). */
  destroyed: boolean;
  /** What `handleKey` answers; `true` = the player took the key (the host must swallow it). */
  consume: (key: string) => boolean;
}

/** Every mount of this test file, oldest first. Reset it in `beforeEach`. */
export const playerMounts: PlayerMountRecord[] = [];

/** The last mount, or `null`; the common case in an assertion. */
export const lastPlayerMount = (): PlayerMountRecord | null =>
  playerMounts.length === 0 ? null : (playerMounts[playerMounts.length - 1] ?? null);

/** Empties the record between tests. */
export function resetPlayerMounts(): void {
  playerMounts.length = 0;
}

/** Same signature as the real bridge. */
export const mountPlayer = (container: HTMLElement, options: PlayerMountOptions): PlayerHandle => {
  const record: PlayerMountRecord = {
    container,
    options,
    keys: [],
    destroyed: false,
    consume: () => true,
  };
  playerMounts.push(record);

  return {
    handleKey: (key: string): boolean => {
      record.keys.push(key);
      // The library's documented behaviour: `Escape` closes the open menu, else it calls `onClose`
      // (and a player mounted without one paints no close button at all).
      if (key === 'Escape') {
        record.options.onClose?.();
        record.consume(key);
        return true;
      }
      return record.consume(key);
    },
    destroy: (): void => {
      record.destroyed = true;
    },
    target: {
      kind: options.target.kind,
      key: options.target.kind === 'torrent' ? options.target.hash : options.target.ref,
    },
    // 0.4.0 exposes the bar's label as plain text; the real library answers `—` until it paints,
    // which is also what a mount with no title ends up showing.
    get title(): string {
      const label = options.title;
      if (typeof label === 'object' && label !== null) {
        const text = [label.episode, label.series]
          .map((part) => (typeof part === 'string' ? part.trim() : ''))
          .filter((part) => part !== '')
          .join(' · ');
        return text === '' ? '—' : text;
      }
      return typeof label === 'string' && label.trim() !== '' ? label.trim() : '—';
    },
  };
};
