import { describe, expect, it } from 'vitest';
import type { PlaybackDTO, PlaybackSubtitleDTO } from './types';
import { playerSrc } from './playback';
import { playbackSubtitleBadge } from './playbackSubtitle';

/**
 * The iframe `src` for the two flavours of a playable answer.
 *
 * A complete torrent keeps `?hash=…&index=…&autoplay=1`; a *library file* — the episode already on
 * disk, played without any torrent — has no hash and no index, and the api hands the deep link
 * already built (`?local=<ref>&autoplay=1`). Before this, `playerSrc` refused every answer without a
 * hash, which is exactly the case the library file is.
 */

const answer = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: 'abcdef0123456789abcdef0123456789abcdef01',
  file_index: 1,
  title: 'Episódio 03',
  hls_url: 'https://player.example/hls/abcdef/1/master.m3u8',
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'https://player.example/watch?token=t%20k',
  ...overrides,
});

/** A real library-file answer: the ref is the absolute path in base64url. */
const localRef = (path: string): string => Buffer.from(path, 'utf8').toString('base64url');

describe('playerSrc — library file (no torrent)', () => {
  it('uses the deep link the api built, verbatim', () => {
    const path = '/animes/Tokyo Revengers/Season 4/Tokyo Revengers - S04E06 - Shows Her Color.mkv';
    const ref = localRef(path);
    const src = playerSrc(
      answer({
        mode: 'file',
        hash: null,
        file_index: null,
        hls_url: `https://player.example/hls/local/${ref}/master.m3u8?token=t%20k`,
        playerUrl: `https://player.example/watch?token=t%20k&local=${ref}&autoplay=1`,
        subtitle: { state: 'none', source: 'none', translated: false, track: null },
        reason: 'library_file',
      }),
    );

    expect(src).toBe(`https://player.example/watch?token=t%20k&local=${ref}&autoplay=1`);
    expect(src).toContain('/watch?');
    expect(src).not.toContain('hash=');
  });

  it('refuses an answer with no hash and no local ref', () => {
    expect(playerSrc(answer({ hash: null, file_index: null, mode: 'none' }))).toBeNull();
  });
});

describe('playerSrc — complete torrent keeps its own shape', () => {
  it('rebuilds hash/index/autoplay from the answer', () => {
    const src = playerSrc(answer());
    expect(src).toBe(
      'https://player.example/watch?token=t+k&hash=abcdef0123456789abcdef0123456789abcdef01&index=1&autoplay=1',
    );
  });
});

/**
 * The modal's subtitle badge (T36). The defect this pins: while the player was still reading the
 * file's track list the api answered `subtitle:{state:"none"}` with the `subtitle_pending` note, and
 * the badge — which only read `state` — told the viewer the episode had **no subtitle at all**. A
 * second later the track appeared and the badge corrected itself; the first sentence is the one the
 * viewer reads. Absence is a verdict about a probed file, never the default for "not known yet".
 */
describe('playbackSubtitleBadge — absence is a verdict, not a default', () => {
  const NONE: PlaybackSubtitleDTO = {
    state: 'none',
    source: 'none',
    translated: false,
    track: null,
  };

  it('does not claim there is no subtitle while the api is still probing the file', () => {
    const badge = playbackSubtitleBadge(answer({ subtitle: NONE, reason: 'subtitle_pending' }));

    expect(badge.label).not.toBe('sem legenda');
    expect(badge).toEqual({ label: 'procurando legenda', tone: 'neutral' });
  });

  it('reads the pending note inside a reason that carries more than one', () => {
    const badge = playbackSubtitleBadge(
      answer({ subtitle: NONE, reason: 'library_file,subtitle_pending' }),
    );

    expect(badge.label).toBe('procurando legenda');
  });

  it('does not claim absence before any answer arrived', () => {
    expect(playbackSubtitleBadge(null)).toEqual({ label: 'procurando legenda', tone: 'neutral' });
  });

  it('says sem legenda when the api proved the file carries no track', () => {
    expect(playbackSubtitleBadge(answer({ subtitle: NONE, reason: 'library_file' }))).toEqual({
      label: 'sem legenda',
      tone: 'neutral',
    });
    expect(playbackSubtitleBadge(answer({ subtitle: NONE })).label).toBe('sem legenda');
  });

  it('keeps the two verdicts that are a promise', () => {
    expect(playbackSubtitleBadge(answer())).toEqual({ label: 'PT-BR', tone: 'success' });
    expect(
      playbackSubtitleBadge(
        answer({ subtitle: { state: 'live', source: 'none', translated: false, track: null } }),
      ),
    ).toEqual({ label: 'tradução ao vivo', tone: 'warning' });
  });
});
