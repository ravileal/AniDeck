/**
 * The playback answer of both player routes (T36, T41): how the file is served, which subtitle the
 * player must start on, and where the player lives.
 */

/**
 * How the live player serves this file (T36): `live` is an episode still downloading in the
 * client, `file` an imported file, `none` when there is nothing to stream.
 */
export type PlaybackMode = 'live' | 'file' | 'none';

/** Which route answers the read: one episode by its row id, or one queue item by its uuid. */
export type PlaybackKind = 'episode' | 'queue';

/** What subtitle the player will show, decided by the api at play time (T36). */
export type PlaybackSubtitleState = 'ptbr' | 'live' | 'none';

/** Where that subtitle comes from: a PT-BR track in the container, a translation, or nothing. */
export type PlaybackSubtitleSource = 'embedded' | 'translated' | 'none';

/**
 * The track the player must start on (T41). `ordinal` is the position inside the file's own track
 * list (what the bundle selects), `index` the absolute stream index (`null` for a stored
 * translation). A track tagged `und` and titled "Português" is still a PT-BR track.
 */
export interface PlaybackSubtitleTrackDTO {
  ordinal: number;
  index: number | null;
  lang: string;
  title: string;
  source: PlaybackSubtitleSource;
}

/** The subtitle half of the playback answer — the modal's badge reads only `state`. */
export interface PlaybackSubtitleDTO {
  state: PlaybackSubtitleState;
  source: PlaybackSubtitleSource;
  /**
   * `false` exactly when the file's own PT-BR track is served and nothing is translated (T41).
   * Absent means the api predates the field.
   */
  translated?: boolean;
  /** The chosen PT-BR track; absent when the api predates the field or nothing is served. */
  track?: PlaybackSubtitleTrackDTO | null;
}

/** The three labels the badge can wear, in the kit's tone vocabulary (T36). */
export interface PlaybackSubtitleBadge {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
}

/**
 * `GET /api/v1/episodes/:id/playback` and `GET /api/v1/queue/:id/playback` (T36).
 *
 * `enabled:false` is the feature flag: the player is not configured on the stack, so the screens
 * draw no button at all. `503 {error:"player_disabled"}` carries the same verdict as an HTTP error
 * for the routes that cannot answer a body.
 *
 * `hash` + `file_index` are what the iframe needs (the player identifies the torrent itself);
 * `hls_url` is optional and only informational for now.
 */
export interface PlaybackDTO {
  enabled: boolean;
  mode: PlaybackMode;
  hash: string | null;
  /** 0-based index of the episode's file inside the torrent (Transmission's numbering). */
  file_index: number | null;
  title: string;
  hls_url: string | null;
  subtitle: PlaybackSubtitleDTO;
  /** Why there is nothing to play; rendered verbatim by the modal when present. */
  reason?: string;
  /**
   * Public player URL, when the api carries it with the answer (the contract allows it here or in
   * `GET /config`). Absent means the bundle's `VITE_PLAYER_URL` is the only source (T36).
   */
  playerUrl?: string | null;
  /**
   * Public player origin **without** the credential — the `baseUrl` the player UI library mounts
   * with (T38). Empty/absent when nothing is configured or the api predates the field.
   */
  playerBaseUrl?: string;
  /**
   * The player's session token (`PLAYER_TOKEN`), verbatim; **empty** when the player runs without
   * one. The library's `token`, and the `X-Player-Token` of a progress report (T38).
   */
  playerToken?: string;
}
