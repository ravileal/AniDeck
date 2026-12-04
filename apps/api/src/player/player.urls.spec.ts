import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { PlayerUrls } from './player.urls.js';

/**
 * The URL half of the playback answer, tested where it lives: which origin, which path and where the
 * token goes. These are the strings the web opens, so the joining rules (existing query, trailing
 * slash, empty config) are asserted instead of inferred from a route test.
 */
const config = (env: Record<string, string> = {}): AppConfig =>
  loadConfig({
    PLAYER_ENABLED: '1',
    PLAYER_URL: 'https://player.example',
    PLAYER_TOKEN: 'secret',
    ...env,
  });

describe('PlayerUrls — HLS playlists', () => {
  it('builds the torrent pair with the token in a fresh query', () => {
    const urls = new PlayerUrls(config());
    expect(urls.hls('abc123', 2)).toBe(
      'https://player.example/hls/abc123/2/master.m3u8?token=secret',
    );
  });

  it('builds the library ref route and encodes the hash', () => {
    const urls = new PlayerUrls(config());
    expect(urls.hls('a b/c', 0)).toBe(
      'https://player.example/hls/a%20b%2Fc/0/master.m3u8?token=secret',
    );
    expect(urls.localHls('cmVmLTE')).toBe(
      'https://player.example/hls/local/cmVmLTE/master.m3u8?token=secret',
    );
  });

  it('omits the query when the player runs without a token', () => {
    const urls = new PlayerUrls(config({ PLAYER_TOKEN: '' }));
    expect(urls.hls('abc123', 1)).toBe('https://player.example/hls/abc123/1/master.m3u8');
    expect(urls.localHls('ref')).toBe('https://player.example/hls/local/ref/master.m3u8');
  });

  it('answers null when no player is configured', () => {
    const urls = new PlayerUrls(config({ PLAYER_URL: '' }));
    expect(urls.hls('abc123', 0)).toBeNull();
    expect(urls.localHls('ref')).toBeNull();
  });

  it('trims trailing slashes before appending the path', () => {
    const urls = new PlayerUrls(config({ PLAYER_URL: 'https://player.example///' }));
    expect(urls.hls('abc123', 0)).toBe(
      'https://player.example/hls/abc123/0/master.m3u8?token=secret',
    );
  });
});

describe('PlayerUrls — the base handed to the web', () => {
  it('appends the token with ? on a bare origin and & on one that already has a query', () => {
    expect(new PlayerUrls(config()).public()).toBe('https://player.example?token=secret');
    const withQuery = new PlayerUrls(config({ PLAYER_URL: 'https://player.example/?a=1' }));
    expect(withQuery.public()).toBe('https://player.example/?a=1&token=secret');
  });

  it('keeps publicBase free of the credential and empty when nothing is configured', () => {
    expect(new PlayerUrls(config()).publicBase()).toBe('https://player.example');
    expect(new PlayerUrls(config({ PLAYER_URL: '' })).public()).toBe('');
    expect(new PlayerUrls(config({ PLAYER_URL: '' })).publicBase()).toBe('');
  });

  it('opens the local deep link with local= and autoplay=1 on top of the token', () => {
    const urls = new PlayerUrls(config());
    expect(urls.localPlayer('cmVmLTE')).toBe(
      'https://player.example?token=secret&local=cmVmLTE&autoplay=1',
    );
    expect(new PlayerUrls(config({ PLAYER_TOKEN: '' })).localPlayer('r')).toBe(
      'https://player.example?local=r&autoplay=1',
    );
    expect(new PlayerUrls(config({ PLAYER_URL: '' })).localPlayer('r')).toBe('');
  });

  it('rewrites a loopback base to the host the client used, keeping the port', () => {
    const urls = new PlayerUrls(config({ PLAYER_URL: 'http://127.0.0.1:8080' }));
    expect(urls.publicBase('tv.lan:3000')).toBe('http://tv.lan:8080');
    expect(urls.hls('abc123', 0, 'tv.lan:3000')).toBe(
      'http://tv.lan:8080/hls/abc123/0/master.m3u8?token=secret',
    );
  });

  /**
   * `*.localhost` is a loopback alias in every browser (RFC 6761): on the TV or on another machine
   * it resolves to *that* machine, where no player runs. The api serves it under its own origin
   * (`/player`) instead, so the address the viewer reaches the app on is the address of the player.
   */
  it('serves a *.localhost base through the api origin, for any client', () => {
    const urls = new PlayerUrls(config({ PLAYER_URL: 'http://player.localhost' }));
    expect(urls.publicBase()).toBe('/player');
    expect(urls.publicBase('192.168.1.12:8481')).toBe('/player');
    expect(urls.publicBase('plugin.plex.tv')).toBe('/player');
    expect(urls.public()).toBe('/player?token=secret');
  });

  it('builds the HLS and deep-link URLs on that proxied base', () => {
    const urls = new PlayerUrls(config({ PLAYER_URL: 'http://player.localhost' }));
    expect(urls.hls('abc123', 0, '192.168.1.12:8481')).toBe(
      '/player/hls/abc123/0/master.m3u8?token=secret',
    );
    expect(urls.localHls('ref')).toBe('/player/hls/local/ref/master.m3u8?token=secret');
    expect(urls.localPlayer('ref')).toBe('/player?token=secret&local=ref&autoplay=1');
  });

  it('leaves a real public player domain verbatim', () => {
    const urls = new PlayerUrls(config({ PLAYER_URL: 'https://player.example' }));
    expect(urls.publicBase('192.168.1.12:8481')).toBe('https://player.example');
    expect(urls.hls('abc123', 0, '192.168.1.12:8481')).toBe(
      'https://player.example/hls/abc123/0/master.m3u8?token=secret',
    );
  });
});
