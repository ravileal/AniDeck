/**
 * Browser-facing shape of the hub's `download.progress` sample (task T24.1).
 *
 * The hub publishes snake_case (the wire contract in contracts §Hub event payloads) while the rest
 * of the api answers camelCase, and the web joins `torrents[].infoHash` against
 * `QueueItemDTO.source.infoHash`. Keeping the translation in one pure function means a malformed
 * sample is dropped once, before it reaches a screen: a row must never render a made-up percentage.
 */

export interface TorrentProgressDto {
  infoHash: string;
  name: string;
  percent: number;
  rateDownload: number;
  rateUpload: number;
  etaSeconds: number | null;
  status: number;
  leftBytes: number;
  totalBytes: number;
  downloadedBytes: number;
  downloadDir: string;
  error: number;
  errorString: string;
}

export interface DownloadProgressDto {
  source: string;
  sampledAt: string;
  count: number;
  torrents: TorrentProgressDto[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const stringOr = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value : fallback;

const optionalEta = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * Maps one hub sample to the DTO the browser reads, or `null` when the sample cannot be trusted.
 *
 * Required: `event === 'download.progress'`, `torrents` an array, and every torrent carries a
 * non-empty `info_hash` plus a finite `percent` (the two values the row renders and joins on).
 * Everything else is optional and defaults to `0`/`''`, except `eta_seconds`, which stays `null`
 * because "no estimate" and "zero seconds left" mean different things.
 */
export const toDownloadProgressDto = (payload: unknown): DownloadProgressDto | null => {
  if (!isRecord(payload) || payload.event !== 'download.progress') return null;

  const torrents = payload.torrents;
  if (!Array.isArray(torrents)) return null;

  const mapped: TorrentProgressDto[] = [];
  for (const torrent of torrents) {
    if (!isRecord(torrent)) return null;

    const infoHash = torrent.info_hash;
    const percent = torrent.percent;
    if (typeof infoHash !== 'string' || infoHash === '') return null;
    if (typeof percent !== 'number' || !Number.isFinite(percent)) return null;

    mapped.push({
      // Lowercase so the join against `source.infoHash` cannot miss on case.
      infoHash: infoHash.toLowerCase(),
      name: stringOr(torrent.name, ''),
      percent,
      rateDownload: numberOr(torrent.rate_download, 0),
      rateUpload: numberOr(torrent.rate_upload, 0),
      etaSeconds: optionalEta(torrent.eta_seconds),
      status: numberOr(torrent.status, 0),
      leftBytes: numberOr(torrent.left_bytes, 0),
      totalBytes: numberOr(torrent.total_bytes, 0),
      downloadedBytes: numberOr(torrent.downloaded_bytes, 0),
      downloadDir: stringOr(torrent.download_dir, ''),
      error: numberOr(torrent.error, 0),
      errorString: stringOr(torrent.error_string, ''),
    });
  }

  return {
    source: stringOr(payload.source, ''),
    sampledAt: stringOr(payload.sampled_at, ''),
    // A payload that omits `count` still describes the torrents it carries; report that number
    // instead of claiming an empty sample.
    count: numberOr(payload.count, mapped.length),
    torrents: mapped,
  };
};
