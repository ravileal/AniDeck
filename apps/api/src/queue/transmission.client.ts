import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import {
  readTorrentFiles,
  TransmissionUnavailableError,
  type TorrentGetArguments,
} from './transmission.protocol.js';
import type { TorrentFile, TransmissionPort } from './transmission.port.js';

export { TransmissionProtocolError } from './transmission.protocol.js';
export { TransmissionUnavailableError };

/**
 * HTTP adapter for the Transmission RPC (task T9.20).
 *
 * The handshake, the hard timeout and the "every log line is not part of the payload" rule mirror
 * `executor/scripts/transmission-add.sh` in media-stack: Transmission answers `409` with an
 * `X-Transmission-Session-Id` header until the client echoes it back, so the first response is
 * discarded, the id is cached and the request is retried exactly once.
 *
 * Auth is optional and read straight from the environment: the sandbox runs the RPC without
 * credentials, prod sets `TRANSMISSION_USER` **and** `TRANSMISSION_PASS` (the same pair the
 * executor already receives).
 */

/** Budget for a single RPC round trip; the executor has its own, larger, budget. */
export const TRANSMISSION_TIMEOUT_MS = 10_000;

interface RpcEnvelope {
  result?: string;
  arguments?: unknown;
}

const basicAuthorization = (): string | null => {
  const user = process.env['TRANSMISSION_USER'] ?? '';
  const pass = process.env['TRANSMISSION_PASS'] ?? '';
  if (user === '' || pass === '') return null;
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
};

@Injectable()
export class TransmissionClient implements TransmissionPort {
  private readonly url: string;
  private readonly authorization: string | null;
  /** Cached `X-Transmission-Session-Id`; empty until the first 409. */
  private sessionId = '';

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.url = config.transmissionUrl;
    this.authorization = basicAuthorization();
  }

  /**
   * The answer is read by `readTorrentFiles`, which owns the two invariants this adapter relies
   * on: `files` and `fileStats` are index-parallel, and every file carries a numeric `length`.
   * A renamed field therefore throws here instead of answering `size: 0, wanted: false`.
   */
  async listFiles(infoHash: string): Promise<TorrentFile[]> {
    const args = await this.rpc<TorrentGetArguments>('torrent-get', {
      ids: [infoHash],
      fields: ['id', 'name', 'files', 'fileStats'],
    });
    return readTorrentFiles(args);
  }

  /**
   * Synchronous variant of the selection. The api request path deliberately never calls this: the
   * executor applies the published selection so a wedged Transmission cannot block the web request.
   */
  async selectFiles(infoHash: string, wanted: readonly number[]): Promise<void> {
    const files = await this.listFiles(infoHash);
    const all = files.map((file) => file.index);
    const selected = new Set(wanted);
    await this.rpc('torrent-set', {
      ids: [infoHash],
      'files-wanted': all.filter((index) => selected.has(index)),
      'files-unwanted': all.filter((index) => !selected.has(index)),
      'priority-normal': all,
    });
  }

  /**
   * `torrent-remove` with `delete-local-data` (T25.1): the only way to make the download payload
   * disappear without leaving the client pointing at files that no longer exist.
   */
  async removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void> {
    const args = await this.rpc<{ torrents?: unknown[] }>('torrent-get', {
      ids: [infoHash],
      fields: ['id'],
    });
    if ((args.torrents?.length ?? 0) === 0) return;

    await this.rpc('torrent-remove', {
      ids: [infoHash],
      'delete-local-data': deleteLocalData,
    });
  }

  /**
   * `queue-move-top` (T-jumpq). The client only moves a torrent it knows, so the existence check is
   * the first half of the answer: an id it does not hold answers `false` without inventing a queue
   * position, which is what lets a `queued` row be jumped before the executor adds it.
   */
  async moveToTop(infoHash: string): Promise<boolean> {
    const args = await this.rpc<{ torrents?: unknown[] }>('torrent-get', {
      ids: [infoHash],
      fields: ['id'],
    });
    if ((args.torrents?.length ?? 0) === 0) return false;

    await this.rpc('queue-move-top', { ids: [infoHash] });
    return true;
  }

  /**
   * `torrent-stop` (T43). No existence pre-check on purpose: the row is allowed to be paused while
   * it is still `queued` (the executor adds it a moment later), and Transmission answers success
   * for an id it does not know. What must never be swallowed is a client that cannot answer — the
   * service turns that into `502 transmission_unavailable` instead of writing a fake `pausedAt`.
   */
  async stopTorrent(infoHash: string): Promise<void> {
    await this.rpc('torrent-stop', { ids: [infoHash] });
  }

  /** `torrent-start` (T43): the other half of a pause. */
  async startTorrent(infoHash: string): Promise<void> {
    await this.rpc('torrent-start', { ids: [infoHash] });
  }

  private async rpc<T>(method: string, args: unknown): Promise<T> {
    const body = JSON.stringify({ method, arguments: args });
    let response = await this.post(body);

    if (response.status === 409) {
      const sessionId = response.headers.get('x-transmission-session-id');
      if (sessionId === null || sessionId.trim() === '') {
        throw new TransmissionUnavailableError(
          'transmission answered HTTP 409 without an X-Transmission-Session-Id header',
        );
      }
      this.sessionId = sessionId.trim();
      response = await this.post(body);
    }

    if (response.status !== 200) {
      throw new TransmissionUnavailableError(
        `transmission answered HTTP ${response.status} for ${method}`,
      );
    }

    let payload: RpcEnvelope;
    try {
      payload = (await response.json()) as RpcEnvelope;
    } catch {
      throw new TransmissionUnavailableError('transmission answered a non-JSON body');
    }

    if (payload.result !== 'success') {
      throw new TransmissionUnavailableError(
        `transmission answered result=${String(payload.result)} for ${method}`,
      );
    }

    return (payload.arguments ?? {}) as T;
  }

  private async post(body: string): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.sessionId !== '') headers['x-transmission-session-id'] = this.sessionId;
    if (this.authorization !== null) headers['authorization'] = this.authorization;

    try {
      return await fetch(this.url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(TRANSMISSION_TIMEOUT_MS),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new TransmissionUnavailableError(`transmission is unreachable: ${message}`);
    }
  }
}
