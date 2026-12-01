import type { TorrentFile } from './transmission.port.js';

/**
 * The RPC vocabulary the HTTP adapter shares with its callers (T9.20, T25.1, T43): the two
 * failures a route turns into `502 transmission_unavailable`, the shape of a `torrent-get`
 * answer, and the guard that refuses one the adapter cannot read.
 *
 * The guard is here, not inline in `listFiles`, because the answer is the only place a field
 * rename upstream can be caught: Transmission silently drops a field it does not know and still
 * answers `result: success`, so `length` becoming `bytes_` would otherwise be indistinguishable
 * from a torrent of zero-byte files and `fileStats` vanishing would mark every file unwanted —
 * both green. Reading a recorded answer is what makes that testable (`fixtures/transmission/`).
 */

/** Raised for every failure the routes map to `502 transmission_unavailable`. */
export class TransmissionUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransmissionUnavailableError';
  }
}

/**
 * A `success` answer whose payload no longer carries what the adapter reads. It extends
 * `TransmissionUnavailableError` on purpose: the api has one contract for "the download client
 * cannot be trusted right now", and it is this one, so `/files` errors instead of returning a
 * list where every file looks unwanted.
 */
export class TransmissionProtocolError extends TransmissionUnavailableError {
  /** The RPC method whose answer was unusable, so the message and the logs name it. */
  readonly method: string;
  readonly detail: string;

  constructor(method: string, detail: string) {
    super(`${method} answered a payload this client cannot read: ${detail}`);
    this.name = 'TransmissionProtocolError';
    this.method = method;
    this.detail = detail;
  }
}

/** The subset of `torrent-get`'s arguments this adapter reads; every field is optional on the wire. */
export interface TorrentGetArguments {
  torrents?: {
    name?: string;
    files?: { name?: string; length?: number; bytesCompleted?: number }[];
    fileStats?: { wanted?: boolean }[];
  }[];
}

/**
 * `files` and `fileStats` are index-parallel in Transmission, and `wanted` lives only in the
 * second. Two arrays of different length mean the pair cannot be zipped, so the whole answer is
 * refused rather than truncating to the shorter one (which is the silent `wanted:false`).
 *
 * `length` is required: it is the file's identity on screen and in the selection, and a missing
 * one is a renamed field, not a zero. `bytesCompleted` only feeds the progress bar, so an absent
 * one still reads as `0`.
 */
export const readTorrentFiles = (args: TorrentGetArguments): TorrentFile[] => {
  const torrent = args.torrents?.[0];
  if (torrent === undefined) return [];

  const files = torrent.files ?? [];
  const stats = torrent.fileStats ?? [];
  if (files.length !== stats.length) {
    throw new TransmissionProtocolError(
      'torrent-get',
      `${files.length} files but ${stats.length} fileStats for the same torrent`,
    );
  }

  return files.map((file, index) => {
    if (typeof file.length !== 'number') {
      throw new TransmissionProtocolError('torrent-get', `file ${index} has no numeric length`);
    }
    return {
      index,
      name: file.name ?? '',
      size: file.length,
      bytesCompleted: typeof file.bytesCompleted === 'number' ? file.bytesCompleted : 0,
      wanted: stats[index]?.wanted === true,
    };
  });
};
