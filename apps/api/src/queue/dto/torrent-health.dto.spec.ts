import { describe, expect, it } from 'vitest';
import {
  TORRENT_HEALTH_VERDICTS,
  isBadHealth,
  parseTorrentHealthSnapshot,
  toTorrentHealth,
  toTorrentHealthBatch,
} from './torrent-health.dto.js';
import type { TorrentHealth } from './torrent-health.dto.js';

/**
 * T28.3 — the `torrent-health` stdout validator. Every verdict the command promises is accepted
 * with its facts intact, `-1` tracker counts stay unknown, and anything the watchdog could misread
 * is refused instead of defaulted (a missing `peers_connected` must never become 0 peers).
 */

const rawHealth = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  event: 'torrent.health',
  info_hash: 'abcdef0123456789abcdef0123456789abcdef01',
  checked_at: '2026-10-31T18:04:22Z',
  found: true,
  name: 'Show S01 1080p',
  status: 4,
  status_name: 'downloading',
  percent: 3.2,
  rate_download: 0,
  eta_seconds: null,
  peers_connected: 0,
  peers_sending: 0,
  trackers: [
    {
      host: 'tracker.example',
      announce: 'success',
      seeds: 3,
      leechers: 12,
      last_announce_at: '2026-10-31T17:59:00Z',
    },
  ],
  age_seconds: 540,
  idle_seconds: 515,
  error: 0,
  error_string: '',
  verdict: 'no_peers',
  reason: '0 peers connected, incomplete, idle 515s, tracker announced 3 seeds',
  ...overrides,
});

describe('toTorrentHealth', () => {
  it('maps the documented payload to the camelCase DTO', () => {
    expect(toTorrentHealth(rawHealth())).toEqual({
      verdict: 'no_peers',
      found: true,
      peersConnected: 0,
      status: 4,
      statusName: 'downloading',
      percent: 3.2,
      rateDownload: 0,
      ageSeconds: 540,
      idleSeconds: 515,
      trackers: [
        {
          host: 'tracker.example',
          announce: 'success',
          seeds: 3,
          leechers: 12,
          lastAnnounceAt: '2026-10-31T17:59:00Z',
        },
      ],
      reason: '0 peers connected, incomplete, idle 515s, tracker announced 3 seeds',
    });
  });

  it('accepts every verdict the command can produce', () => {
    for (const verdict of TORRENT_HEALTH_VERDICTS) {
      const health = toTorrentHealth(rawHealth({ verdict }));
      expect(health?.verdict).toBe(verdict);
    }
  });

  it('keeps -1 tracker counts as unknown instead of clamping them to zero', () => {
    const health = toTorrentHealth(
      rawHealth({
        trackers: [
          {
            host: 'silent.example',
            announce: 'failure',
            seeds: -1,
            leechers: -1,
            last_announce_at: null,
          },
        ],
      }),
    );

    expect(health?.trackers[0]).toMatchObject({ seeds: -1, leechers: -1, lastAnnounceAt: null });
  });

  it('accepts a missing torrent with its zeroed facts', () => {
    const health = toTorrentHealth(
      rawHealth({
        found: false,
        status: 0,
        status_name: 'missing',
        percent: 0,
        peers_connected: 0,
        trackers: [],
        verdict: 'missing',
        reason: 'the client does not have this torrent',
      }),
    );

    expect(health).toMatchObject({ verdict: 'missing', found: false, trackers: [] });
  });

  it('refuses unknown verdicts instead of guessing one', () => {
    expect(toTorrentHealth(rawHealth({ verdict: 'dead' }))).toBeNull();
    expect(toTorrentHealth(rawHealth({ verdict: undefined }))).toBeNull();
  });

  it('refuses malformed payloads', () => {
    const malformed: unknown[] = [
      null,
      undefined,
      'torrent.health',
      [],
      rawHealth({ found: 'yes' }),
      rawHealth({ status_name: 4 }),
      rawHealth({ reason: null }),
      rawHealth({ peers_connected: undefined }),
      rawHealth({ peers_connected: '0' }),
      rawHealth({ percent: Number.NaN }),
      rawHealth({ age_seconds: null }),
      rawHealth({ trackers: { host: 'x' } }),
      rawHealth({ trackers: ['not-a-tracker'] }),
    ];

    for (const payload of malformed) {
      expect(toTorrentHealth(payload)).toBeNull();
    }
  });
});

describe('isBadHealth', () => {
  const probe = (overrides: Record<string, unknown> = {}): TorrentHealth => {
    const health = toTorrentHealth(rawHealth(overrides));
    if (health === null) throw new Error('the fixture must validate');
    return health;
  };

  it('accuses no_peers, idle and missing whatever the percentage', () => {
    expect(
      TORRENT_HEALTH_VERDICTS.filter((verdict) => isBadHealth(probe({ verdict, percent: 100 }))),
    ).toEqual(['no_peers', 'idle', 'missing']);
    for (const verdict of ['no_peers', 'idle', 'missing'] as const) {
      expect(isBadHealth(probe({ verdict, percent: 100 }))).toBe(true);
    }
  });

  it('never accuses a verdict that is health: healthy and complete', () => {
    expect(isBadHealth(probe({ verdict: 'healthy', percent: 12 }))).toBe(false);
    expect(isBadHealth(probe({ verdict: 'complete', percent: 100 }))).toBe(false);
  });

  it('accuses a stopped torrent while the download is incomplete (T39)', () => {
    // The measured row: paused eight days at 0 %, strikes zeroed on every tick.
    expect(
      isBadHealth(
        probe({
          verdict: 'stopped',
          status: 0,
          status_name: 'stopped',
          percent: 0,
          peers_connected: 0,
          reason: 'status stopped, not downloading',
        }),
      ),
    ).toBe(true);
    expect(isBadHealth(probe({ verdict: 'stopped', percent: 99.9 }))).toBe(true);
  });

  it('treats stopped as healthy only when the download is complete', () => {
    expect(isBadHealth(probe({ verdict: 'stopped', percent: 100 }))).toBe(false);
    expect(isBadHealth(probe({ verdict: 'stopped', percent: 150 }))).toBe(false);
  });
});

describe('parseTorrentHealthSnapshot', () => {
  it('round-trips the stored snapshot through the same validator', () => {
    const health = toTorrentHealth(rawHealth());
    expect(health).not.toBeNull();

    expect(parseTorrentHealthSnapshot(health)).toEqual(health);
  });

  it('answers null for a corrupt or partial snapshot', () => {
    expect(parseTorrentHealthSnapshot(null)).toBeNull();
    expect(parseTorrentHealthSnapshot({ verdict: 'no_peers' })).toBeNull();
    expect(parseTorrentHealthSnapshot('{}')).toBeNull();
  });
});

describe('toTorrentHealthBatch', () => {
  const batchOf = (torrents: unknown[], checkedAt: unknown = '2026-10-31T18:04:22Z') => ({
    event: 'torrent.health.batch',
    checked_at: checkedAt,
    count: Array.isArray(torrents) ? torrents.length : 0,
    torrents,
  });

  it('keys every entry by its normalised infohash', () => {
    const other = '89ABCDEF0123456789ABCDEF0123456789ABCDEF';
    const batch = toTorrentHealthBatch(
      batchOf([rawHealth(), rawHealth({ info_hash: other, verdict: 'healthy' })]),
    );

    expect(batch).not.toBeNull();
    expect(batch?.checkedAt).toBe('2026-10-31T18:04:22Z');
    expect([...(batch?.byHash.keys() ?? [])]).toEqual([
      'abcdef0123456789abcdef0123456789abcdef01',
      '89abcdef0123456789abcdef0123456789abcdef',
    ]);
    expect(batch?.byHash.get('89abcdef0123456789abcdef0123456789abcdef')?.verdict).toBe('healthy');
  });

  it('drops a malformed entry instead of failing the whole batch', () => {
    const batch = toTorrentHealthBatch(
      batchOf([
        rawHealth(),
        rawHealth({ peers_connected: undefined }),
        rawHealth({ info_hash: 'not-a-hash' }),
        'nonsense',
      ]),
    );

    expect(batch?.byHash.size).toBe(1);
    expect(batch?.byHash.get('abcdef0123456789abcdef0123456789abcdef01')?.verdict).toBe('no_peers');
  });

  it('accepts an empty batch instead of inventing verdicts', () => {
    const batch = toTorrentHealthBatch(batchOf([]));

    expect(batch).not.toBeNull();
    expect(batch?.byHash.size).toBe(0);
  });

  it('refuses a document without a torrents array', () => {
    expect(toTorrentHealthBatch(null)).toBeNull();
    expect(toTorrentHealthBatch({ checked_at: '2026-10-31T18:04:22Z' })).toBeNull();
    expect(toTorrentHealthBatch({ torrents: 'nope' })).toBeNull();
    // The single-torrent shape of the old command is not a batch.
    expect(toTorrentHealthBatch(rawHealth())).toBeNull();
  });
});
