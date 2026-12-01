import type { AppConfig } from '../config/config.js';
import { resolvePlayerBase } from './player-base.js';

/**
 * Every player URL the playback answer carries, built from one config.
 *
 * Pure by design: no port, no I/O. `PLAYER_URL` is the public origin, with a loopback base rewritten
 * to the host the client actually used (`resolvePlayerBase`), and the token is appended the same way
 * the rest of the api does — `?token=<url-encoded>`, `&` when the URL already carries a query, and
 * nothing at all when the player runs without a token.
 */
export class PlayerUrls {
  constructor(private readonly config: AppConfig) {}

  /** `PLAYER_URL`, with a loopback base rewritten to the host the client actually used. */
  base(origin?: string): string {
    return resolvePlayerBase(this.config.playerUrl, origin);
  }

  /**
   * `PLAYER_URL` with the token already in the query string, which is what the web receives.
   *
   * The token used to travel in the bundle (`VITE_PLAYER_TOKEN`): a build-time secret and a rebuild
   * on every rotation. The api holds the same value (`PLAYER_TOKEN`, sent as `X-Player-Token`), so it
   * hands the web a ready base instead — the web appends `hash`/`index`/`autoplay` to it, so the
   * credential never has to exist in the bundle.
   */
  public(origin?: string): string {
    const base = this.base(origin);
    if (base === '') return '';
    if (this.config.playerToken === '') return base;
    return appendQuery(base, `token=${encodeURIComponent(this.config.playerToken)}`);
  }

  /**
   * The same public origin, **without** the credential (T38).
   *
   * The player UI library takes `mount(el, {baseUrl, token})` apart and appends `?token=` itself, so
   * handing it a base that already carries one would produce `?token=a&token=b`.
   */
  publicBase(origin?: string): string {
    return this.base(origin);
  }

  /** `{PLAYER_URL}/hls/{hash}/{index}/master.m3u8`, token included when the player needs one. */
  hls(hash: string, fileIndex: number, origin?: string): string | null {
    return this.absoluteHls(`/hls/${encodeURIComponent(hash)}/${fileIndex}/master.m3u8`, origin);
  }

  /** `{PLAYER_URL}/hls/local/{ref}/master.m3u8`, token included when the player needs one. */
  localHls(ref: string, origin?: string): string | null {
    return this.absoluteHls(`/hls/local/${ref}/master.m3u8`, origin);
  }

  /** Public player base plus `local=<ref>&autoplay=1`: the iframe opens straight on the file. */
  localPlayer(ref: string, origin?: string): string {
    const base = this.public(origin);
    if (base === '') return '';
    return appendQuery(base, `local=${ref}&autoplay=1`);
  }

  /**
   * An HLS playlist under the player base.
   *
   * Unlike `public()`, the query is always a fresh `?token=`: the base is the bare origin here, so
   * appending `&` to a query it never had would be wrong.
   */
  private absoluteHls(path: string, origin?: string): string | null {
    const base = this.base(origin).replace(/\/+$/, '');
    if (base === '') return null;
    const token = this.config.playerToken;
    const query = token === '' ? '' : `?token=${encodeURIComponent(token)}`;
    return `${base}${path}${query}`;
  }
}

/** Appends a query pair to a base that may already end in `?`/`&` or carry its own query. */
const appendQuery = (base: string, query: string): string => {
  if (base.endsWith('?') || base.endsWith('&')) return `${base}${query}`;
  return `${base}${base.includes('?') ? '&' : '?'}${query}`;
};
