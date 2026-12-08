import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackDTO } from '../api/types';
import { localRef, playbackTarget, playerBase, playerCredential } from './playbackTarget';

/**
 * The one rule both screens share (T38): what the player library is mounted with.
 *
 * The api answers `playerBaseUrl` (no credential) plus `playerToken`, and the target comes from
 * `hash`+`file_index` (a torrent) or from the library ref of a local file. Everything here is pure,
 * so the derivation is asserted where it lives instead of through two React screens.
 */

const HASH = '0123456789abcdef0123456789abcdef01234567';
const REF = Buffer.from('/animes/Série/S04E06.mkv', 'utf8').toString('base64url');

const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 3,
  title: 'Tokyo Revengers · S04E06',
  hls_url: `http://player.local:8498/hls/${HASH}/3/master.m3u8?token=sekret`,
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: `http://player.local:8498?token=sekret`,
  playerBaseUrl: 'http://player.local:8498',
  playerToken: 'sekret',
  ...overrides,
});

beforeEach(() => {
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('playbackTarget', () => {
  it('builds a torrent target from the hash and the file index', () => {
    expect(playbackTarget(playback())).toEqual({ kind: 'torrent', hash: HASH, index: 3 });
  });

  it('normalises an uppercase, padded hash before handing it to the player', () => {
    // Behavioural regression: the old target only trimmed the hash, so the player looked up a
    // mixed-case identity and never found the torrent the api had just answered.
    expect(playbackTarget(playback({ hash: '  ABCDEF0123  ' }))).toEqual({
      kind: 'torrent',
      hash: 'abcdef0123',
      index: 3,
    });
  });

  it('builds a local target from the deep link first', () => {
    const answer = playback({
      hash: null,
      file_index: null,
      hls_url: `http://player.local:8498/hls/local/${REF}/master.m3u8?token=sekret`,
      playerUrl: `http://player.local:8498?token=sekret&local=${REF}&autoplay=1`,
    });

    expect(playbackTarget(answer)).toEqual({ kind: 'local', ref: REF });
  });

  it('reads the ref from the HLS url when the deep link does not carry it', () => {
    const answer = playback({
      hash: null,
      file_index: null,
      hls_url: `http://player.local:8498/hls/local/${REF}/index.m3u8`,
      playerUrl: null,
    });

    expect(localRef(answer)).toBe(REF);
  });

  it('answers null when the api said there is nothing to play', () => {
    expect(playbackTarget(null)).toBeNull();
    expect(playbackTarget(playback({ mode: 'none' }))).toBeNull();
    expect(playbackTarget(playback({ enabled: false }))).toBeNull();
    // A hash without an index is not a file: index 0 of the wrong file plays the wrong thing.
    expect(playbackTarget(playback({ file_index: null }))).toBeNull();
    expect(playbackTarget(playback({ hash: null, hls_url: null, playerUrl: null }))).toBeNull();
  });
});

describe('playerBase / playerCredential', () => {
  it('keeps the credential out of the base the library receives', () => {
    expect(playerBase(playback())).toBe('http://player.local:8498');
    expect(playerCredential(playback())).toBe('sekret');
  });

  it('strips a query the deploy wrote into the base', () => {
    const answer = playback({ playerBaseUrl: 'http://player.local:8498/?lang=pt#x' });
    expect(playerBase(answer)).toBe('http://player.local:8498');
  });

  it('falls back to playerUrl minus its query on an api that predates the field', () => {
    const answer = playback({ playerBaseUrl: undefined });
    expect(playerBase(answer)).toBe('http://player.local:8498');
    expect(playerCredential(answer)).toBe('sekret');
  });

  it('falls back to the bundle on an answer that names no player at all', () => {
    vi.stubEnv('VITE_PLAYER_URL', 'https://player.lan/bundled');
    vi.stubEnv('VITE_PLAYER_TOKEN', 'bundle-token');
    const answer = playback({ playerBaseUrl: undefined, playerToken: undefined, playerUrl: null });

    expect(playerBase(answer)).toBe('https://player.lan/bundled');
    expect(playerCredential(answer)).toBe('bundle-token');
  });

  it('turns the same-origin proxy base into an absolute one, which the library joins once', () => {
    const answer = playback({ playerBaseUrl: '/player', playerUrl: '/player?token=sekret' });
    // The library's HLS `xhrSetup` re-joins an already-joined URL: with `/player` it asked for
    // `/player/player/hls/...` (measured). An absolute base is recognised and left alone.
    expect(playerBase(answer)).toBe(`${window.location.origin}/player`);
  });

  it('answers an empty token when the stack has none, never a made-up one', () => {
    vi.stubEnv('VITE_PLAYER_TOKEN', '');
    const answer = playback({ playerToken: '', playerUrl: 'http://player.local:8498' });

    expect(playerCredential(answer)).toBe('');
    expect(playerBase(answer)).toBe('http://player.local:8498');
  });
});
