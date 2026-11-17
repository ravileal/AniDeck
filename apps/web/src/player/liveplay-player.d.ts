/**
 * Types of the player UI library (`@ravileal/liveplay-player`), which ships no `.d.ts` of its own.
 *
 * The package is a bundled ES module (`dist/player-ui.js`) plus a stylesheet under `.lp-root`. The
 * surface below is the *stable* one the library documents in its README, kept deliberately small:
 * `mount` returns a handle whose `handleKey`/`destroy` are the only two methods the host calls.
 */
declare module '@ravileal/liveplay-player' {
  /** What the player opens: a torrent's file, or a library file by its base64url ref. */
  export type PlayerTarget =
    { kind: 'torrent'; hash: string; index: number } | { kind: 'local'; ref: string };

  /** One progress report: the player sends it every 15 s and on pause/ended. */
  export interface PlayerReport {
    position: number;
    duration: number;
  }

  /**
   * There is no subtitle option (0.3.12): the library derives the track from the file itself — a
   * pt-BR track (language or title) is chosen and nothing is translated over it, and a file without
   * one gets the automatic `Português (auto)` rendition while it downloads. The former `translate`
   * option is ignored, so the host no longer passes it.
   */
  export interface PlayerMountOptions {
    /** Origin of the liveplay server, e.g. `http://host:8498` (no `?token=`, no path). */
    baseUrl: string;
    /** Session token, sent as `?token=` and as `X-Player-Token`. Empty when the player has none. */
    token?: string;
    target: PlayerTarget;
    autoplay?: boolean;
    /**
     * TV mode: the library paints its lean chrome instead of the desktop one — no fullscreen button
     * and no (x), because a remote owns those keys (T40 §2). Absent or `false` is the desktop player.
     */
    tv?: boolean;
    /** Raw name; the bar shows it cleaned and keeps the raw one in `title`. */
    title?: string;
    /** `false` disables the resume position stored in `localStorage`. */
    storage?: boolean;
    /** Prefixed keys of the resume storage (default `liveplay.`). */
    storagePrefix?: string;
    /** X / Esc. Without it the library paints no close button at all. */
    onClose?: () => void;
    onReport?: (report: PlayerReport) => void;
    /**
     * The "Próximo episódio" pill. The pill is painted only when this is a function, so a host with
     * no next episode passes nothing and the viewer is not offered a dead control.
     */
    onNext?: () => void;
    /** A `fetch` implementation, for hosts that need to go through a proxy. */
    fetch?: typeof fetch;
  }

  export interface PlayerHandle {
    /** `true` when the player consumed the key (the host must then swallow it too). */
    handleKey(key: string): boolean;
    /** Removes the subtree, its listeners and its timers. Idempotent. */
    destroy(): void;
    /** The target the handle was opened on (read-only, handy for a router key). */
    readonly target: { kind: PlayerTarget['kind']; key: string };
  }

  export const VERSION: string;
  export function mount(container: HTMLElement, options: PlayerMountOptions): PlayerHandle;
  const _default: { mount: typeof mount; VERSION: string };
  export default _default;
}

/** The stylesheet, imported for its side effect (`dist/player-ui.css`, everything under `.lp-root`). */
declare module '@ravileal/liveplay-player/player-ui.css';
