import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TvEpisode } from '../tvSeriesApi';

/** The recorded torrent, verbatim: every field the web frame needs is read from the fixture. */
export interface RecordedProgressTorrent {
  info_hash: string;
  name: string;
  percent: number;
  rate_download: number;
  rate_upload: number;
  eta_seconds: number | null;
  status: number;
  left_bytes: number;
  total_bytes: number;
  downloaded_bytes: number;
  download_dir: string;
  error: number;
  error_string: string;
}

/** The recorded sample and the row/frame that carry it into the real web DTO. */
export interface ProgressFixture {
  event: string;
  frame: string;
  hash: string;
  queueRow: {
    series: { id: number };
    season: number;
    episodes: number[];
    state: 'published';
    phase: 'queued';
    source: { infoHash: string };
    files: [];
  };
  episode: TvEpisode;
  target: { seriesId: number; season: number; number: number };
  now: number;
}

const repoRoot = (): string => {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('pnpm-workspace.yaml não encontrado acima do cwd');
    dir = parent;
  }
};

/**
 * Reads `download.progress.json` and builds the sample the regression test renders. No percentage
 * is invented here: the frame is the api's snake_case → camelCase translation of the recorded bytes.
 */
export const progressFixture = (): ProgressFixture => {
  const recorded = JSON.parse(
    readFileSync(
      join(repoRoot(), 'apps/api/test/contract/fixtures/payloads/download.progress.json'),
      'utf8',
    ),
  ) as {
    event: string;
    source: string;
    sampled_at: string;
    count: number;
    torrents: RecordedProgressTorrent[];
  };
  const sample = recorded.torrents[0];
  if (sample === undefined) throw new Error('a amostra gravada não tem torrent');
  const hash = sample.info_hash.toLowerCase();

  const frame = JSON.stringify({
    topic: 'download.progress',
    seq: 1,
    receivedAt: recorded.sampled_at,
    payload: {
      source: recorded.source,
      sampledAt: recorded.sampled_at,
      count: recorded.count,
      torrents: [
        {
          infoHash: hash,
          name: sample.name,
          percent: sample.percent,
          rateDownload: sample.rate_download,
          rateUpload: sample.rate_upload,
          etaSeconds: sample.eta_seconds,
          status: sample.status,
          leftBytes: sample.left_bytes,
          totalBytes: sample.total_bytes,
          downloadedBytes: sample.downloaded_bytes,
          downloadDir: sample.download_dir,
          error: sample.error,
          errorString: sample.error_string,
        },
      ],
    },
  });

  return {
    event: recorded.event,
    frame,
    hash,
    // `published` with phase `queued`: the bulk-grab case the regression covers.
    queueRow: {
      series: { id: 2 },
      season: 1,
      episodes: [1],
      state: 'published',
      phase: 'queued',
      source: { infoHash: hash },
      files: [],
    },
    episode: {
      id: 14,
      seriesId: 2,
      season: 1,
      number: 1,
      title: null,
      airDate: '2026-10-02T16:53:00.000Z',
      monitored: true,
      hasFile: false,
      watched: false,
      aired: true,
      file: null,
      status: 'downloading',
      download: {
        queueItemId: 'q-1',
        state: 'published',
        phase: 'queued',
        infoHash: hash,
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
      pack: null,
      synthetic: false,
      progress: null,
      thumbUrl: null,
    },
    target: { seriesId: 2, season: 1, number: 1 },
    now: Date.parse('2026-11-05T00:00:00.000Z'),
  };
};
