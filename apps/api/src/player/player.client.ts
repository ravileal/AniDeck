import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { PlayerUnreachableError } from './player.port.js';
import { fetchWithTrace } from '../common/trace-fetch.js';
import { probeFailure } from './player.failures.js';
import type {
  LiveTranslation,
  PlayerFile,
  PlayerPort,
  PlayerSubtitleInfo,
  PlayerTorrent,
} from './player.port.js';

/**
 * HTTP adapter of `PlayerPort` (task T36 frente B).
 *
 * Every call is bounded by `PLAYER_TIMEOUT_MS`: the playback route runs on the "Assistir" click, so
 * a player that accepts the connection and never answers must not hold the request open. The
 * documented failure split is:
 *
 * - transport error, timeout or any other non-2xx → `PlayerUnreachableError` (the service answers 502);
 * - 404 on a `(hash, index)` route → `PlayerUnknownTorrentError` (the service answers `mode:"none"`,
 *   because an episode the player does not carry is not an outage);
 * - 403 `outside_library` / 409 → `PlayerRefusedError`: the player is up and rejected this exact
 *   path, which is a misconfiguration (the two sides mounting the library differently) and not an
 *   outage, so it must never surface as `player_unreachable`/502;
 * - anything wrong with `POST …/translate` → `null`, never an exception: live subtitles are a
 *   bonus, and a refused pair must not turn a working playback into an error;
 * - anything wrong with `DELETE /api/local/session` → `false`, never an exception (T52): the stop of
 *   the player's copy of a deleted file is retried on the next cycle, not reported as a 5xx.
 *
 * `X-Player-Token` is sent whenever `PLAYER_TOKEN` is set; the player answers 401 without it.
 */

/** One player call never costs more than this (a fill is the only slow step, and it is streamed). */
export const PLAYER_TIMEOUT_MS = 8_000;

/**
 * Budget of `POST /api/torrents` (T37 F6 S3).
 *
 * Shorter than `PLAYER_TIMEOUT_MS`, and deliberately so: the player waits up to 60 s for metadata
 * before it answers an add (`METADATA_TIMEOUT` in its own transmission client), and the "Assistir"
 * click cannot wait for that. The add keeps running inside the player after the aborted request,
 * which is why `PlayerService` re-reads the list instead of trusting this answer alone.
 */
export const PLAYER_ADD_TIMEOUT_MS = 4_000;

/**
 * Budget of `DELETE /api/local/session` (T52).
 *
 * Shorter than `PLAYER_TIMEOUT_MS` on purpose: the stop is a bookkeeping call the delete makes after
 * the row is already gone, so a player that hangs must not hold the request for 8 s. A stop that
 * times out stays pending and is retried on the next cycle.
 */
export const PLAYER_STOP_TIMEOUT_MS = 3_000;

/** Both idempotent readers used below, trimmed of their trailing slashes once. */
const baseUrl = (url: string): string => url.replace(/\/+$/, '');

@Injectable()
export class PlayerClient implements PlayerPort {
  private readonly url: string;
  private readonly token: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.url = baseUrl(config.playerInternalUrl);
    this.token = config.playerToken;
  }

  async listTorrents(): Promise<PlayerTorrent[]> {
    const body = await this.get('/api/torrents');
    return parseTorrents(body);
  }

  /**
   * `POST /api/torrents` with `{"magnet": …}`, never throwing: the player refusing the magnet
   * (400), the token (401) or the whole connection is a `false` the caller turns into
   * `player_unavailable`, not an exception that would surface as a 5xx.
   */
  async addTorrent(magnet: string): Promise<boolean> {
    try {
      const response = await this.send(
        '/api/torrents',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ magnet }),
        },
        PLAYER_ADD_TIMEOUT_MS,
      );
      // Drain the body so the socket is reusable; the answer itself (hash/id/name) adds nothing:
      // the api already knows the hash it asked for.
      await response.text();
      return response.ok;
    } catch {
      return false;
    }
  }

  async subtitleInfo(hash: string, index: number): Promise<PlayerSubtitleInfo> {
    return this.readSubtitleInfo(this.torrentPath(hash, index, 'subtitle-info'), hash, index);
  }

  /**
   * The same probe over a library file (T41), keyed by the base64url ref the local HLS route takes.
   * A ref the player refuses is a 404, exactly like an unknown torrent pair.
   */
  async localSubtitleInfo(ref: string): Promise<PlayerSubtitleInfo> {
    return this.readSubtitleInfo(`/api/local/subtitle-info?ref=${encodeURIComponent(ref)}`, ref, 0);
  }

  private async readSubtitleInfo(
    path: string,
    identity: string,
    index: number,
  ): Promise<PlayerSubtitleInfo> {
    let response: Response;
    try {
      response = await this.send(path, { method: 'GET' });
    } catch (error) {
      throw asUnreachable(error);
    }
    const failure = await probeFailure(response, identity, index);
    if (failure !== null) throw failure;
    return parseSubtitleInfo(await readJson(response, 'subtitle-info'));
  }

  async enableLiveTranslation(hash: string, index: number): Promise<LiveTranslation | null> {
    try {
      const response = await this.send(this.torrentPath(hash, index, 'translate'), {
        method: 'POST',
      });
      if (!response.ok) {
        // 409 `no_text_track` / `translator_unavailable`, 503 probe pending: the playback still works
        // without subtitles, so the refusal is a value, not an error.
        return null;
      }
      const body = await readJson(response, 'translate');
      return parseTranslation(body);
    } catch {
      return null;
    }
  }

  private torrentPath(hash: string, index: number, action: string): string {
    return `/api/torrents/${encodeURIComponent(hash)}/${index}/${action}`;
  }

  /**
   * `DELETE /api/local/session?ref=<base64url>` (T52), never throwing.
   *
   * The player drops the HLS session of that file and its cached segments. An answer that is not 2xx
   * — a version that does not know the route (404), an error, or no answer at all — is a `false` the
   * caller keeps pending, so a player that is down never fails a delete the user already made.
   */
  async stopLibrarySession(ref: string): Promise<boolean> {
    try {
      const response = await this.send(
        `/api/local/session?ref=${encodeURIComponent(ref)}`,
        { method: 'DELETE' },
        PLAYER_STOP_TIMEOUT_MS,
      );
      // Drain the body so the socket is reusable; the answer carries nothing the api needs.
      await response.text();
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * `DELETE /api/torrents/{hash}/{index}/purge` (spec 49), never throwing.
   *
   * The player drops the cached thumbnails of that one torrent file. Any non-2xx — a version that
   * does not know the route yet (the liveplay endpoint is the sibling spec 04), an error, or no
   * answer at all — is a `false` the caller keeps pending.
   */
  async purgeTorrentIndex(hash: string, index: number): Promise<boolean> {
    try {
      const response = await this.send(
        this.torrentPath(hash, index, 'purge'),
        { method: 'DELETE' },
        PLAYER_STOP_TIMEOUT_MS,
      );
      await response.text();
      return response.ok;
    } catch {
      return false;
    }
  }

  /** A GET whose any failure is an outage. */
  private async get(path: string): Promise<unknown> {
    try {
      const response = await this.send(path, { method: 'GET' });
      if (!response.ok) {
        throw new PlayerUnreachableError(`player answered ${response.status} for ${path}`);
      }
      return await readJson(response, path);
    } catch (error) {
      throw asUnreachable(error);
    }
  }

  private async send(
    path: string,
    init: RequestInit,
    timeoutMs: number = PLAYER_TIMEOUT_MS,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...((init.headers as Record<string, string> | undefined) ?? {}),
    };
    if (this.token !== '') headers['x-player-token'] = this.token;
    return fetchWithTrace(`${this.url}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
}

const asUnreachable = (error: unknown): PlayerUnreachableError =>
  error instanceof PlayerUnreachableError
    ? error
    : new PlayerUnreachableError(error instanceof Error ? error.message : String(error));

const readJson = async (response: Response, what: string): Promise<unknown> => {
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new PlayerUnreachableError(`player answered invalid JSON for ${what}`);
  }
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

const asNumber = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const asNumberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * `{"torrents":[…]}` → the port shape. `index` is `files[].index` — the value every player route
 * takes — and only falls back to the array position for a payload that omits it; an entry the
 * player cannot name is skipped instead of throwing, because one bad torrent must not blind the
 * whole playback route.
 */
export const parseTorrents = (body: unknown): PlayerTorrent[] => {
  const list = asRecord(body).torrents;
  if (!Array.isArray(list)) throw new PlayerUnreachableError('player list has no torrents array');

  const torrents: PlayerTorrent[] = [];
  for (const entry of list) {
    const record = asRecord(entry);
    const hash = asString(record.hash).trim().toLowerCase();
    if (hash === '') continue;
    const files = Array.isArray(record.files) ? record.files : [];
    torrents.push({
      hash,
      name: asString(record.name),
      percentDone: asNumber(record.percentDone),
      files: files.map((file, index) => parseFile(file, index)),
    });
  }
  return torrents;
};

const parseFile = (file: unknown, position: number): PlayerFile => {
  const record = asRecord(file);
  const length = asNumber(record.length);
  const completed = asNumber(record.bytesCompleted);
  const index = asNumberOrNull(record.index);
  return {
    index: index === null || index < 0 ? position : index,
    name: asString(record.name),
    length,
    bytesCompleted: completed > length ? length : completed,
  };
};

export const parseSubtitleInfo = (body: unknown): PlayerSubtitleInfo => {
  const record = asRecord(body);
  const tracks = Array.isArray(record.tracks) ? record.tracks : [];
  return {
    ptbr: record.ptbr === true,
    source: record.source === 'embedded' ? 'embedded' : 'none',
    tracks: tracks.map((track) => {
      const entry = asRecord(track);
      return {
        index: asNumber(entry.index),
        lang: asString(entry.lang),
        title: asString(entry.title),
        text: entry.text === true,
        default: entry.default === true,
      };
    }),
    defaultOrdinal: asNumberOrNull(record.default),
    defaultIndex: asNumberOrNull(record.default_index),
    defaultLang: asString(record.default_lang),
    translate: record.translate === true,
  };
};

const parseTranslation = (body: unknown): LiveTranslation => {
  const record = asRecord(body);
  const playlist = asString(record.playlist);
  return { enabled: record.enabled === true, playlist: playlist === '' ? null : playlist };
};
