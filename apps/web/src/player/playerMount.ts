import { mount } from '@ravileal/liveplay-player';
import type { PlayerHandle, PlayerMountOptions, PlayerReport } from '@ravileal/liveplay-player';

/**
 * The one seam between the app and the player UI library (T38).
 *
 * The library is a bundled ES module that paints its own subtree under `.lp-root`, takes no
 * `window` listener and exports `mount`: the host owns the container, the keys and the routing.
 * Wrapping the single call here (instead of importing `mount` in two screens) gives the unit tests
 * one module to replace — the real artifact is a 1 MB HLS bundle and jsdom has no `MediaSource`,
 * so a test that mounts it for real could only prove that it crashed.
 */
export type { PlayerHandle, PlayerMountOptions, PlayerReport };

/** Mounts the player into `container`; the caller owns `handleKey` and `destroy`. */
export const mountPlayer = (container: HTMLElement, options: PlayerMountOptions): PlayerHandle =>
  mount(container, options);
