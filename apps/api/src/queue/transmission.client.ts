import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { readTorrentHashes, type TorrentHashesArguments } from './transmission.hashes.js';
import {
  readTorrentFiles,
  TransmissionUnavailableError,
  type TorrentGetArguments,
} from './transmission.protocol.js';
import { TransmissionRpc } from './transmission.rpc.js';
import type { TorrentFile, TransmissionPort } from './transmission.port.js';

export { TransmissionProtocolError } from './transmission.protocol.js';
export { TransmissionUnavailableError };

/**
 * HTTP adapter for the Transmission RPC (task T9.20): one method per port call, over the transport
 * `TransmissionRpc` owns (handshake, timeout, auth). Every answer is read by a pure validator in
 * `transmission.protocol.ts` / `transmission.hashes.ts`, so a renamed field throws here instead of
 * being reported as a torrent of zero bytes or a client that holds nothing.
 */
@Injectable()
export class TransmissionClient implements TransmissionPort {
  private readonly rpc: TransmissionRpc;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.rpc = new TransmissionRpc(config.transmissionUrl);
  }

  /**
   * The answer is read by `readTorrentFiles`, which owns the two invariants this adapter relies
   * on: `files` and `fileStats` are index-parallel, and every file carries a numeric `length`.
   * A renamed field therefore throws here instead of answering `size: 0, wanted: false`.
   */
  async listFiles(infoHash: string): Promise<TorrentFile[]> {
    const args = await this.rpc.call<TorrentGetArguments>('torrent-get', {
      ids: [infoHash],
      fields: ['id', 'name', 'files', 'fileStats'],
    });
    return readTorrentFiles(args);
  }

  /**
   * `hashString` of every torrent the client holds (T-orphan), in one `torrent-get` without ids.
   * The queue reconcile answers "is this row's torrent still there?" from this list; a client that
   * cannot answer throws, and that is never read as "the client holds nothing".
   */
  async listTorrentHashes(): Promise<string[]> {
    return readTorrentHashes(
      await this.rpc.call<TorrentHashesArguments>('torrent-get', { fields: ['hashString'] }),
    );
  }

  /**
   * Synchronous variant of the selection. The api request path deliberately never calls this: the
   * executor applies the published selection so a wedged Transmission cannot block the web request.
   */
  async selectFiles(infoHash: string, wanted: readonly number[]): Promise<void> {
    const files = await this.listFiles(infoHash);
    const all = files.map((file) => file.index);
    const selected = new Set(wanted);
    await this.rpc.call('torrent-set', {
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
    const args = await this.rpc.call<{ torrents?: unknown[] }>('torrent-get', {
      ids: [infoHash],
      fields: ['id'],
    });
    if ((args.torrents?.length ?? 0) === 0) return;

    await this.rpc.call('torrent-remove', {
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
    const args = await this.rpc.call<{ torrents?: unknown[] }>('torrent-get', {
      ids: [infoHash],
      fields: ['id'],
    });
    if ((args.torrents?.length ?? 0) === 0) return false;

    await this.rpc.call('queue-move-top', { ids: [infoHash] });
    return true;
  }

  /**
   * `torrent-stop` (T43). No existence pre-check on purpose: the row is allowed to be paused while
   * it is still `queued` (the executor adds it a moment later), and Transmission answers success
   * for an id it does not know. What must never be swallowed is a client that cannot answer — the
   * service turns that into `502 transmission_unavailable` instead of writing a fake `pausedAt`.
   */
  async stopTorrent(infoHash: string): Promise<void> {
    await this.rpc.call('torrent-stop', { ids: [infoHash] });
  }

  /** `torrent-start` (T43): the other half of a pause. */
  async startTorrent(infoHash: string): Promise<void> {
    await this.rpc.call('torrent-start', { ids: [infoHash] });
  }
}
