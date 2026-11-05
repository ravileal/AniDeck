import { describe, expect, it } from 'vitest';
import { toDownloadProgressDto } from './download-progress.dto.js';

/**
 * T24.1 DTO coverage: the hub speaks snake_case, the browser reads camelCase, and the join with
 * `QueueItemDTO.source.infoHash` must not miss on case. Anything the hub cannot vouch for becomes
 * `null` so the row shows no bar instead of a fabricated percentage.
 */

const torrent = (overrides: Record<string, unknown> = {}) => ({
  info_hash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
  name: 'Yagate Kimi ni Naru - 01.mkv',
  percent: 42.7,
  rate_download: 1_250_000,
  rate_upload: 34_000,
  eta_seconds: 3600,
  status: 4,
  left_bytes: 600,
  total_bytes: 1000,
  downloaded_bytes: 400,
  download_dir: '/downloads/anime',
  error: 0,
  error_string: '',
  ...overrides,
});

const payload = (overrides: Record<string, unknown> = {}) => ({
  event: 'download.progress',
  source: 'transmission',
  sampled_at: '2026-11-04T00:01:00.000Z',
  count: 1,
  torrents: [torrent()],
  ...overrides,
});

describe('toDownloadProgressDto', () => {
  it('maps the snake_case sample to the camelCase DTO', () => {
    expect(toDownloadProgressDto(payload())).toEqual({
      source: 'transmission',
      sampledAt: '2026-11-04T00:01:00.000Z',
      count: 1,
      torrents: [
        {
          infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
          name: 'Yagate Kimi ni Naru - 01.mkv',
          percent: 42.7,
          rateDownload: 1_250_000,
          rateUpload: 34_000,
          etaSeconds: 3600,
          status: 4,
          leftBytes: 600,
          totalBytes: 1000,
          downloadedBytes: 400,
          downloadDir: '/downloads/anime',
          error: 0,
          errorString: '',
        },
      ],
    });
  });

  it('defaults missing optional torrent fields to 0/empty and keeps eta null', () => {
    const dto = toDownloadProgressDto(
      payload({
        torrents: [{ info_hash: 'ABCDEF', percent: 3 }],
      }),
    );

    expect(dto?.torrents[0]).toEqual({
      infoHash: 'abcdef',
      name: '',
      percent: 3,
      rateDownload: 0,
      rateUpload: 0,
      etaSeconds: null,
      status: 0,
      leftBytes: 0,
      totalBytes: 0,
      downloadedBytes: 0,
      downloadDir: '',
      error: 0,
      errorString: '',
    });
  });

  it('keeps an explicit null eta as null', () => {
    const dto = toDownloadProgressDto(payload({ torrents: [torrent({ eta_seconds: null })] }));

    expect(dto?.torrents[0]?.etaSeconds).toBeNull();
  });

  it.each([
    ['the event is not download.progress', payload({ event: 'download.queued' })],
    ['the payload is not an object', 'nope'],
    ['torrents is not an array', payload({ torrents: { info_hash: 'a', percent: 1 } })],
    ['a torrent is not an object', payload({ torrents: ['nope'] })],
    ['a torrent has no info_hash', payload({ torrents: [torrent({ info_hash: undefined })] })],
    ['a torrent has an empty info_hash', payload({ torrents: [torrent({ info_hash: '' })] })],
    ['a torrent has no percent', payload({ torrents: [torrent({ percent: undefined })] })],
    ['a torrent has a non-numeric percent', payload({ torrents: [torrent({ percent: '42' })] })],
    [
      'a torrent has a non-finite percent',
      payload({ torrents: [torrent({ percent: Number.NaN })] }),
    ],
  ])('returns null when %s', (_label, sample) => {
    expect(toDownloadProgressDto(sample)).toBeNull();
  });

  it('never throws on hostile input', () => {
    expect(() => toDownloadProgressDto(undefined)).not.toThrow();
    expect(() => toDownloadProgressDto(null)).not.toThrow();
    expect(() => toDownloadProgressDto([])).not.toThrow();
    expect(toDownloadProgressDto([])).toBeNull();
  });
});
