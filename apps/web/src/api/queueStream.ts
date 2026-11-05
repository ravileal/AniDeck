import { formatBytes } from './releases';
import type { ProgressEnvelopeDTO, TorrentProgressDTO } from './types';

/**
 * Live download numbers for `/queue` (task T24.1).
 *
 * Queue *state* keeps coming from the 3 s poll of `GET /api/v1/queue`; this stream only carries
 * the numbers that change faster than a row can move state. The browser cannot reach the hub, so
 * the api relays one shared upstream: `EventSource` reconnects by itself, and every frame is
 * treated as optional data — a malformed frame is dropped instead of throwing, a stale sample is
 * painted as a warning, and no handler may run after `close()` (unmount must not set state).
 */

/** A sample older than this is shown as stale, never as a live rate. */
export const QUEUE_PROGRESS_STALE_MS = 60_000;

/** Same-origin endpoint the api writes by hand (`docs/contracts.md` §Queue progress stream). */
export const QUEUE_STREAM_URL = '/api/v1/queue/stream';

/** What the row's tone cares about: the relay is up, the upstream is live, or neither. */
export type QueueProgressState = 'connecting' | 'live' | 'down';

export interface QueueProgressStreamHandlers {
  /** `event: ready` — the api accepted this client; the hub may still be reconnecting. */
  onReady?: () => void;
  /** `snapshot` (last sample the api saw) or `progress` (a fresh one), in arrival order. */
  onProgress?: (envelope: ProgressEnvelopeDTO, kind: 'snapshot' | 'progress') => void;
  /** `hub` frames and transport errors, collapsed into the three states the screen renders. */
  onState?: (state: QueueProgressState) => void;
  /** `event: lag` — the api dropped this many upstream samples for this client. */
  onLag?: (skipped: number) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * Validates one torrent the api relayed. The api already rejects a bad hub payload, but the
 * browser still re-checks the two fields it keys and renders on: a row must never paint a
 * percentage that was not in the sample.
 */
const toTorrentProgress = (value: unknown): TorrentProgressDTO | null => {
  if (!isRecord(value)) return null;
  const { infoHash, percent } = value;
  if (typeof infoHash !== 'string' || infoHash === '') return null;
  if (!isFiniteNumber(percent)) return null;

  const numberOr = (field: unknown, fallback: number): number =>
    isFiniteNumber(field) ? field : fallback;
  const stringOr = (field: unknown, fallback: string): string =>
    typeof field === 'string' ? field : fallback;

  return {
    infoHash: infoHash.toLowerCase(),
    name: stringOr(value.name, ''),
    percent,
    rateDownload: numberOr(value.rateDownload, 0),
    rateUpload: numberOr(value.rateUpload, 0),
    etaSeconds: isFiniteNumber(value.etaSeconds) ? value.etaSeconds : null,
    status: numberOr(value.status, 0),
    leftBytes: numberOr(value.leftBytes, 0),
    totalBytes: numberOr(value.totalBytes, 0),
    downloadedBytes: numberOr(value.downloadedBytes, 0),
    downloadDir: stringOr(value.downloadDir, ''),
    error: numberOr(value.error, 0),
    errorString: stringOr(value.errorString, ''),
  };
};

/** Parses a `snapshot`/`progress` frame body, or `null` when it cannot be trusted. */
export const parseProgressEnvelope = (data: string): ProgressEnvelopeDTO | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const { topic, seq, receivedAt, payload } = parsed;
  if (typeof topic !== 'string' || !isFiniteNumber(seq)) return null;
  if (typeof receivedAt !== 'string') return null;
  if (!isRecord(payload)) return null;

  const { source, sampledAt, count, torrents } = payload;
  if (typeof source !== 'string' || typeof sampledAt !== 'string') return null;
  if (!isFiniteNumber(count) || !Array.isArray(torrents)) return null;

  const mapped: TorrentProgressDTO[] = [];
  for (const torrent of torrents) {
    const dto = toTorrentProgress(torrent);
    if (dto === null) return null;
    mapped.push(dto);
  }

  return {
    topic,
    seq,
    receivedAt,
    payload: { source, sampledAt, count, torrents: mapped },
  };
};

/** Maps an api `hub` frame to the screen state: only `live` counts as live. */
const hubState = (data: string): QueueProgressState | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.state !== 'string') return null;
  if (parsed.state === 'live') return 'live';
  if (parsed.state === 'reconnecting' || parsed.state === 'down') return 'down';
  return null;
};

/**
 * Opens the SSE stream and routes its frames to `handlers`; returns the idempotent `close()`.
 *
 * `EventSource` already retries a dropped connection, so the wrapper only translates frames and
 * reports transport failures as `down`. The absence of `EventSource` (SSR, jsdom) degrades to a
 * closed stream instead of a thrown render.
 */
export const openQueueProgressStream = (handlers: QueueProgressStreamHandlers): (() => void) => {
  if (typeof EventSource === 'undefined') {
    handlers.onState?.('down');
    return () => {};
  }

  const source = new EventSource(QUEUE_STREAM_URL);
  let closed = false;

  const on = (name: string, handler: (data: string) => void): void => {
    source.addEventListener(name, (event: Event) => {
      if (closed) return;
      const data = (event as MessageEvent<unknown>).data;
      if (typeof data === 'string') handler(data);
    });
  };

  const onEvent = (name: string, handler: () => void): void => {
    source.addEventListener(name, () => {
      if (closed) return;
      handler();
    });
  };

  onEvent('ready', () => handlers.onReady?.());
  on('snapshot', (data) => {
    const envelope = parseProgressEnvelope(data);
    if (envelope !== null) handlers.onProgress?.(envelope, 'snapshot');
  });
  on('progress', (data) => {
    const envelope = parseProgressEnvelope(data);
    if (envelope !== null) handlers.onProgress?.(envelope, 'progress');
  });
  on('hub', (data) => {
    const state = hubState(data);
    if (state !== null) handlers.onState?.(state);
  });
  on('lag', (data) => {
    try {
      const parsed: unknown = JSON.parse(data);
      if (isRecord(parsed) && isFiniteNumber(parsed.skipped)) handlers.onLag?.(parsed.skipped);
    } catch {
      // A keep-alive comment or a truncated frame is not an error worth surfacing.
    }
  });
  onEvent('error', () => handlers.onState?.('down'));

  return () => {
    if (closed) return;
    closed = true;
    source.close();
  };
};

/** Joins a sample to queue rows: keyed by lowercase infohash, last entry wins. */
export const indexProgress = (
  torrents: readonly TorrentProgressDTO[],
): Map<string, TorrentProgressDTO> =>
  new Map(torrents.map((torrent) => [torrent.infoHash.toLowerCase(), torrent]));

/**
 * Whether a sample is too old to call live. An absent or unparsable timestamp counts as stale:
 * the stream says nothing about freshness, so silence is not evidence of a fresh sample.
 */
export const isStale = (sampledAt: string | null, now: number = Date.now()): boolean => {
  if (sampledAt === null || sampledAt === '') return true;
  const at = Date.parse(sampledAt);
  if (Number.isNaN(at)) return true;
  return now - at > QUEUE_PROGRESS_STALE_MS;
};

/** Transmission's seeding states (`5` wait, `6` seed); they render as a word, not a rate. */
const SEEDING_STATUS = new Set([5, 6]);

/** pt-BR decimal comma on a value `formatBytes` already humanised (`1.2 MB` → `1,2 MB`). */
const ptBr = (value: string): string => value.replace('.', ',');

/** `42.7` → `42,7`; a whole number stays `100` instead of claiming a tenth it does not have. */
const formatPercent = (percent: number): string => {
  const fixed = percent.toFixed(1);
  return ptBr(fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed);
};

/** Short remaining time; `null`/unparsable/zero means no estimate, printed as an em dash. */
const formatEta = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `faltam ${Math.round(seconds)} s`;
  if (seconds < 3600) return `faltam ${Math.floor(seconds / 60)} min`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes > 0 ? `faltam ${hours} h ${minutes} min` : `faltam ${hours} h`;
};

/**
 * One line of live numbers under the row's bar: `42,7% · 1,2 MB/s · faltam 5 min`.
 * A seeding torrent has no rate worth showing, so it says what it is doing instead.
 */
export const progressLabel = (torrent: TorrentProgressDTO): string => {
  if (SEEDING_STATUS.has(torrent.status)) return '100% · semeando';
  const rate = `${ptBr(formatBytes(torrent.rateDownload))}/s`;
  return `${formatPercent(torrent.percent)}% · ${rate} · ${formatEta(torrent.etaSeconds)}`;
};
