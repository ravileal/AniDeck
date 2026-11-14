import { describe, expect, it } from 'vitest';
import { FEED_TRACKERS, magnetForRelease, torrentUrlOf, usableMagnet } from './watch.magnet.js';

/**
 * T37 F6 S3 — the magnet the player receives.
 *
 * The player refuses anything that is not `magnet:?…xt=urn:btih:…`, so this module is the one
 * place where a release becomes that string. The three sources the contract names are pinned
 * here: the release's own magnet, the infohash alone, and a release with neither.
 */

const HASH = '090ca6a19e2ea614a5bafde4d7bbbe11b8603d85';
const TITLE = '[SubsPlease] Show - 01 (1080p) [ABCD1234].mkv';

const params = (magnet: string): string[] => magnet.slice('magnet:?'.length).split('&');

describe('magnetForRelease — rule 1: the release already carries a magnet', () => {
  it('keeps the release magnet and only fills in what it lacks', () => {
    const own = `magnet:?xt=urn:btih:${HASH}&dn=Show&tr=${encodeURIComponent('udp://own.test:80/announce')}`;

    const built = magnetForRelease({ magnet: own, infoHash: HASH, title: TITLE });

    expect(built?.source).toBe('release');
    // The release's own `dn`/`tr` survive verbatim: nothing is rewritten or duplicated.
    expect(built?.magnet.startsWith(own)).toBe(true);
    expect(
      params(built?.magnet ?? '').filter((part) => part === `dn=${encodeURIComponent(TITLE)}`),
    ).toEqual([]);
    const announces = params(built?.magnet ?? '').filter((part) => part.startsWith('tr='));
    expect(new Set(announces).size).toBe(announces.length);
    expect(announces).toContain(`tr=${encodeURIComponent('udp://own.test:80/announce')}`);
  });

  it('adds the feed trackers to a bare magnet, so the player can find peers without DHT', () => {
    const built = magnetForRelease({ magnet: `magnet:?xt=urn:btih:${HASH}`, title: TITLE });

    expect(built?.source).toBe('release');
    expect(built?.magnet).toContain(`dn=${encodeURIComponent(TITLE)}`);
    for (const tracker of FEED_TRACKERS) {
      expect(built?.magnet).toContain(`tr=${encodeURIComponent(tracker)}`);
    }
  });

  it('ignores a magnet the player would refuse for lacking xt=urn:btih:', () => {
    expect(usableMagnet('magnet:?dn=Show')).toBeNull();
    expect(usableMagnet('https://feed.test/x.torrent')).toBeNull();

    const built = magnetForRelease({ magnet: 'magnet:?dn=Show', infoHash: HASH, title: TITLE });
    expect(built?.source).toBe('info_hash');
    expect(built?.magnet).toContain(`xt=urn:btih:${HASH}`);
  });
});

describe('magnetForRelease — rule 2: only the infohash', () => {
  it('builds xt + dn + the announce URLs the tracker feeds publish', () => {
    const built = magnetForRelease({ infoHash: HASH.toUpperCase(), title: TITLE });

    expect(built?.source).toBe('info_hash');
    // The infohash is normalised, and the colon of `urn:btih:` stays literal (the player's gate
    // looks for that exact prefix, so `URLSearchParams` would have broken it).
    expect(built?.magnet.startsWith(`magnet:?xt=urn:btih:${HASH}`)).toBe(true);
    expect(built?.magnet).toContain(`&dn=${encodeURIComponent(TITLE)}`);
    expect(FEED_TRACKERS.length).toBeGreaterThan(0);
    for (const tracker of FEED_TRACKERS) {
      expect(built?.magnet).toContain(`&tr=${encodeURIComponent(tracker)}`);
    }
    expect(params(built?.magnet ?? '')).toHaveLength(2 + FEED_TRACKERS.length);
  });

  it('omits dn when no title is known', () => {
    const built = magnetForRelease({ infoHash: HASH });

    expect(built?.magnet).toBe(
      [
        `magnet:?xt=urn:btih:${HASH}`,
        ...FEED_TRACKERS.map((tracker) => `tr=${encodeURIComponent(tracker)}`),
      ].join('&'),
    );
  });
});

describe('magnetForRelease — rule 3: nothing to send', () => {
  it('answers null when the release has neither magnet nor infohash', () => {
    expect(magnetForRelease({ infoHash: null, title: TITLE, guid: 'g-9' })).toBeNull();
    expect(magnetForRelease({ infoHash: '   ', title: TITLE })).toBeNull();
    expect(magnetForRelease({})).toBeNull();
  });
});

describe('torrentUrlOf — what a release without an infohash did have', () => {
  it('recognises a .torrent feed handle and nothing else', () => {
    expect(torrentUrlOf('https://nyaa.si/download/123.torrent')).toBe(
      'https://nyaa.si/download/123.torrent',
    );
    expect(torrentUrlOf('https://nyaa.si/view/123')).toBeNull();
    expect(torrentUrlOf('g-5')).toBeNull();
    expect(torrentUrlOf(null)).toBeNull();
  });
});
