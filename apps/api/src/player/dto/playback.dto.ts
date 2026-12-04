/**
 * Wire shape of the playback routes (task T36, docs/contracts.md §Playback).
 *
 * The two route paths and the `{enabled, mode, hash, file_index, title, hls_url, subtitle}` body are
 * frozen by the plan (`docs/tasks/t36-player-integration.md`) and are consumed by the web in the
 * same wave, so `file_index` and `hls_url` keep the snake_case spelling the contract shows even
 * though the rest of the api speaks camelCase. Renaming them here would silently break frente C, so
 * the exception is deliberate and documented.
 *
 * `playerUrl` is the one addition: the web builds the iframe `src` from the player origin plus
 * `hash`/`file_index`, and carrying the origin with the answer means a deploy that only sets
 * `PLAYER_URL` on the api needs nothing rebuilt in the bundle. The api also injects its own
 * `PLAYER_TOKEN` into that URL (`?token=…`, `&` when `PLAYER_URL` already has a query), so the web
 * never needs `VITE_PLAYER_TOKEN` — the credential stays on the server and rotating it needs no
 * rebuild.
 */

export type PlaybackMode = 'live' | 'file' | 'none';

/** `ptbr` = a PT-BR track is available; `live` = being translated while it plays; `none` = no text. */
export type PlaybackSubtitleState = 'ptbr' | 'live' | 'none';

/** Where a `ptbr` subtitle came from: the file itself, or a translation the translator stored. */
export type PlaybackSubtitleSource = 'embedded' | 'translated' | 'none';

/**
 * The track the player must start on (T41).
 *
 * `ordinal` is the zero-based position inside the file's own track list — what the bundle selects;
 * `index` is the same track's absolute stream index (what the player's own routes name), `null` for
 * the synthetic track a stored translation stands for. `source` repeats the verdict's own origin so
 * a consumer that only reads `track` cannot disagree with it.
 */
export interface PlaybackSubtitleTrackDto {
  ordinal: number;
  index: number | null;
  /** Language tag as the file carries it (`por`, `pt-BR`, `und`…); `pt-BR` for a translation. */
  lang: string;
  /** Stream title as the file carries it (`Português`, `Brazilian`…); empty when unnamed. */
  title: string;
  source: PlaybackSubtitleSource;
}

export interface PlaybackSubtitleDto {
  state: PlaybackSubtitleState;
  source: PlaybackSubtitleSource;
  /**
   * `true` when the answer is (or will be) machine-translated; **`false`** when the file's own
   * track is served and nothing is translated. With PT-BR present this is always `false`: the api
   * neither turns live translation on nor asks the translator for a permanent track (T41).
   */
  translated: boolean;
  /** The chosen PT-BR track, or `null` while there is nothing to serve. */
  track: PlaybackSubtitleTrackDto | null;
}

export interface PlaybackDto {
  /** `true` on every 200; the flag exists so the web can cache the "player off" answer shape. */
  enabled: boolean;
  /** `live` while the torrent is still downloading, `file` when it is complete, `none` if unknowable. */
  mode: PlaybackMode;
  /**
   * Lower-case infohash the player keys the torrent by, or `null` when the episode has no torrent —
   * including a *library file* (`mode:"file"` with `reason:"library_file"`), which the player serves
   * from the path itself and which therefore carries no hash and no file index.
   */
  hash: string | null;
  /** Index of the video file inside the torrent, or `null` when nothing playable was resolved. */
  file_index: number | null;
  /** Torrent name the player reports, else the episode title; never `null` (empty when unknown). */
  title: string;
  /**
   * HLS master playlist (token included when the player needs one), or `null`.
   * For a library file it is `{PLAYER_URL}/hls/local/{ref}/master.m3u8`, where `ref` is the absolute
   * path in base64url — the same value the local deep link carries. On a `*.localhost` base it is
   * the same-origin path instead (`/player/hls/…`, see `player.proxy.ts`).
   */
  hls_url: string | null;
  subtitle: PlaybackSubtitleDto;
  /**
   * Public player base the web extends into the iframe `src` (`PLAYER_URL`, already carrying
   * `?token=…` when the api has a `PLAYER_TOKEN`); empty when no public URL is configured. A library
   * file comes with `?local=<ref>&autoplay=1` already appended — that answer is used verbatim.
   */
  playerUrl: string | null;
  /**
   * Public player origin **without** the credential: what the player UI library takes as `baseUrl`
   * (`mount(el, {baseUrl, token, …})`). Empty when no public URL is configured.
   *
   * Same host rewrite as `playerUrl` (a loopback `PLAYER_URL` becomes the request's own host) and
   * no `?token=` — the library sends the token itself, as `?token=` on its own requests and as
   * `X-Player-Token` on the ones that take a header. A deploy that only sets `PLAYER_URL` on the api
   * therefore needs nothing rebuilt in the bundle.
   *
   * A `*.localhost` base answers `/player`: every browser resolves that name to its own loopback, so
   * the api serves the player under its own origin instead (see `player.proxy.ts`). The web turns the
   * path into an absolute URL of the origin it was loaded from.
   */
  playerBaseUrl: string;
  /**
   * The player's session token (`PLAYER_TOKEN`), verbatim; **empty** when the player runs without
   * one. It is the pair of `playerBaseUrl`: the library's `token`, and the same value the web sends
   * as `X-Player-Token` when it reports progress. It travels in the answer because the credential
   * must never be a build-time `VITE_*` secret.
   */
  playerToken: string;
  /** Non-fatal notes (`no_info_hash`, `torrent_not_in_player`, `translation_request_failed`, …). */
  reason?: string;
}
