import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { DEFAULT_WATCHED_REMAINING_RATIO, resolveWatchedRemainingRatio } from '../db/config.js';
import type { PlayerTorrent } from '../player/player.port.js';
import { libraryRef, resolveLibraryFile } from '../player/library-file.js';
import {
  THUMB_FALLBACK_SECONDS,
  localThumbUrl,
  pickVideoIndex,
  playerAssetUrl,
  thumbSeconds,
  torrentThumbUrl,
} from '../player/thumb.js';
import { countsAsProgress, isWatched, progressOf } from './progress.dto.js';
import { PACK944_FILES } from './pack944.fixture.js';

/**
 * T37 F5 — the two rules the whole feature hangs on, pinned as pure functions: the 15% watched
 * verdict and the thumbnail instant/URL. Nothing here touches a database, a player or the network.
 */

const config = (
  overrides: Partial<AppConfig> = {},
): Pick<AppConfig, 'playerUrl' | 'playerToken'> => ({
  playerUrl: 'http://player.local:8498',
  playerToken: 'tok en/32',
  ...overrides,
});

describe('isWatched — WATCHED_REMAINING_RATIO', () => {
  it('counts an episode watched when at most 15% remains', () => {
    // 850/1000 leaves exactly 15%: the contract's `<=` includes the boundary.
    expect(isWatched(850, 1000, 0.15)).toBe(true);
    expect(isWatched(999, 1000, 0.15)).toBe(true);
    expect(isWatched(1000, 1000, 0.15)).toBe(true);
    // A file played past its own metadata is finished, not "not watched".
    expect(isWatched(1200, 1000, 0.15)).toBe(true);
  });

  it('does not count an episode watched while more than 15% remains', () => {
    expect(isWatched(849.99, 1000, 0.15)).toBe(false);
    expect(isWatched(0, 1000, 0.15)).toBe(false);
    expect(isWatched(500, 1000, 0.15)).toBe(false);
  });

  it('never calls an episode watched when the duration is unknown or zero', () => {
    expect(isWatched(0, 0, 0.15)).toBe(false);
    expect(isWatched(100, 0, 0.15)).toBe(false);
    expect(isWatched(100, -1, 0.15)).toBe(false);
    expect(isWatched(Number.NaN, 1000, 0.15)).toBe(false);
    expect(isWatched(100, Number.POSITIVE_INFINITY, 0.15)).toBe(false);
  });

  it('reads the threshold from the environment with the documented default', () => {
    expect(resolveWatchedRemainingRatio({})).toBe(DEFAULT_WATCHED_REMAINING_RATIO);
    expect(resolveWatchedRemainingRatio({ WATCHED_REMAINING_RATIO: '' })).toBe(
      DEFAULT_WATCHED_REMAINING_RATIO,
    );
    expect(resolveWatchedRemainingRatio({ WATCHED_REMAINING_RATIO: '0.3' })).toBe(0.3);
    // Garbage falls back to the default instead of failing the process at boot.
    expect(resolveWatchedRemainingRatio({ WATCHED_REMAINING_RATIO: 'half' })).toBe(
      DEFAULT_WATCHED_REMAINING_RATIO,
    );
    expect(resolveWatchedRemainingRatio({ WATCHED_REMAINING_RATIO: '7' })).toBe(
      DEFAULT_WATCHED_REMAINING_RATIO,
    );
  });

  it('derives the DTO from a stored row and answers null for an episode nobody played', () => {
    const stored = {
      episodeId: 7,
      positionSeconds: 1800,
      durationSeconds: 1440,
      updatedAt: '2026-11-13T10:00:00.000Z',
    };
    expect(progressOf(stored, 0.15)).toEqual({
      positionSeconds: 1800,
      durationSeconds: 1440,
      watched: true,
    });
    expect(progressOf(null)).toBeNull();
  });
});

describe('countsAsProgress — the 10 s floor', () => {
  it('rejects a play-and-leave position at or below 10 s', () => {
    expect(countsAsProgress(0)).toBe(false);
    expect(countsAsProgress(5)).toBe(false);
    // A2: 10 s exactly is still below the floor.
    expect(countsAsProgress(10)).toBe(false);
  });

  it('records anything past 10 s, including a seek', () => {
    expect(countsAsProgress(11)).toBe(true);
    expect(countsAsProgress(600)).toBe(true);
    expect(countsAsProgress(1440)).toBe(true);
  });

  it('never records a non-finite position', () => {
    expect(countsAsProgress(Number.NaN)).toBe(false);
    expect(countsAsProgress(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('thumbSeconds', () => {
  it('takes the frame at 10% of a known duration', () => {
    expect(thumbSeconds(1440)).toBe(144);
    expect(thumbSeconds(24)).toBe(2.4);
  });

  it('falls back to 30 s when the duration is unknown', () => {
    expect(thumbSeconds(null)).toBe(THUMB_FALLBACK_SECONDS);
    expect(thumbSeconds(undefined)).toBe(THUMB_FALLBACK_SECONDS);
    expect(thumbSeconds(0)).toBe(THUMB_FALLBACK_SECONDS);
    expect(thumbSeconds(-5)).toBe(THUMB_FALLBACK_SECONDS);
    expect(thumbSeconds(Number.NaN)).toBe(THUMB_FALLBACK_SECONDS);
  });
});

describe('thumbnail URLs', () => {
  it('builds an absolute player URL with the token and the instant', () => {
    expect(torrentThumbUrl(config(), 'abc123', 2, 144)).toBe(
      'http://player.local:8498/thumb/abc123/2?token=tok+en%2F32&t=144',
    );
    expect(localThumbUrl(config(), 'L2FuaW1lcy9FUDAxLm1rdg', 30)).toBe(
      'http://player.local:8498/thumb/local/L2FuaW1lcy9FUDAxLm1rdg?token=tok+en%2F32&t=30',
    );
  });

  it('omits the token when the player runs without one', () => {
    expect(torrentThumbUrl(config({ playerToken: '' }), 'abc', 0, 30)).toBe(
      'http://player.local:8498/thumb/abc/0?t=30',
    );
  });

  it('answers null when there is no public player to point at', () => {
    expect(playerAssetUrl(config({ playerUrl: '' }), '/thumb/local/x', 30)).toBeNull();
    expect(torrentThumbUrl(config({ playerUrl: '' }), 'abc', 0, 30)).toBeNull();
  });

  it('trims trailing slashes of the configured base', () => {
    expect(torrentThumbUrl(config({ playerUrl: 'http://player.local:8498//' }), 'abc', 0, 30)).toBe(
      'http://player.local:8498/thumb/abc/0?token=tok+en%2F32&t=30',
    );
  });

  it('changes a loopback base for the host the client actually used', () => {
    // The compose default is `127.0.0.1`: a TV that opened the api by LAN address must not be handed
    // a thumbnail pointing at itself.
    const loopback = config({ playerUrl: 'http://127.0.0.1:8498' });
    expect(torrentThumbUrl(loopback, 'abc', 0, 30, '192.168.1.12:8481')).toContain(
      'http://192.168.1.12:8498/thumb/abc/0?',
    );
    // A non-loopback base is respected verbatim, whatever Host the request carried.
    expect(torrentThumbUrl(config(), 'abc', 0, 30, '10.0.0.5:8481')).toContain(
      'http://player.local:8498/thumb/abc/0?',
    );
  });
});

const torrent = (files: { index: number; name: string; length: number }[]): PlayerTorrent => ({
  hash: 'abc',
  name: 'Show S01',
  percentDone: 1,
  files: files.map((file) => ({ ...file, bytesCompleted: file.length })),
});

describe('pickVideoIndex', () => {
  it('uses the file name the row knows, not the largest video', () => {
    const files = torrent([
      { index: 0, name: '[G] Show - 01.mkv', length: 900 },
      { index: 1, name: '[G] Show - 02.mkv', length: 1200 },
      { index: 2, name: 'readme.txt', length: 10 },
    ]);
    expect(pickVideoIndex(files, '[G] Show - 01.mkv')).toBe(0);
  });

  it('falls back to the largest video, and answers null without one', () => {
    const files = torrent([
      { index: 0, name: '[G] Show - 01.mkv', length: 900 },
      { index: 1, name: '[G] Show - 02.mkv', length: 1200 },
    ]);
    expect(pickVideoIndex(files, null)).toBe(1);
    expect(
      pickVideoIndex(torrent([{ index: 0, name: 'readme.txt', length: 10 }]), null),
    ).toBeNull();
  });

  // Frente C (anideck-episodio-errado): sem source_path, o episodio pedido vence o maior do pack.
  const pack = torrent([
    { index: 0, name: 'Pack/[G] Show - 01.mkv', length: 900 },
    { index: 1, name: 'Pack/[G] Show - 02.mkv', length: 1200 },
    { index: 2, name: 'Pack/[G] Show - 60.mkv', length: 5000 },
  ]);

  it('sem source_path, escolhe o arquivo que nomeia o episodio pedido, nao o maior (ep. 60)', () => {
    expect(pickVideoIndex(pack, null, { episode: 1, season: 1 })).toBe(0);
    expect(pickVideoIndex(pack, null, { episode: 2, season: 1 })).toBe(1);
  });

  it('sem match nomeado para o episodio pedido, recusa em vez de adivinhar o maior', () => {
    expect(pickVideoIndex(pack, null, { episode: 7, season: 1 })).toBeNull();
  });

  it('season errada nao casa S02E01 para um pedido S01E01', () => {
    const wrongSeason = torrent([
      { index: 0, name: 'Pack/[G] Show - S02E01.mkv', length: 5000 },
      { index: 1, name: 'Pack/[G] Show - 02.mkv', length: 900 },
    ]);
    expect(pickVideoIndex(wrongSeason, null, { episode: 1, season: 1 })).toBeNull();
    expect(pickVideoIndex(wrongSeason, null, { episode: 1, season: 2 })).toBe(0);
  });

  it('o nome que a row conhece (source_path) continua vencendo o numero do episodio', () => {
    expect(pickVideoIndex(pack, '[G] Show - 02.mkv', { episode: 1, season: 1 })).toBe(1);
  });

  it('arquivo unico sem numero no nome continua sendo o unico candidato', () => {
    const single = torrent([{ index: 0, name: '[G] Show.mkv', length: 900 }]);
    expect(pickVideoIndex(single, null, { episode: 5, season: 1 })).toBe(0);
  });

  // Fixture real pack944 (Fullmetal, anime2): nos intervalos sem arquivo importado o pedido
  // S1E1 fez 111 requisicoes ao indice 59 (ep. 60, o maior) e zero ao 0.
  it('fixture pack944: pedido S1E1 sem source_path escolhe o indice 0, nunca o maior (59)', () => {
    const fixture = torrent([...PACK944_FILES]);
    expect(pickVideoIndex(fixture, null, { episode: 1, season: 1 })).toBe(0);
    expect(pickVideoIndex(fixture, null, { episode: 60, season: 1 })).toBe(59);
    expect(pickVideoIndex(fixture, null, { episode: 65, season: 1 })).toBeNull();
  });

  it('fixture pack944: ep. 12 e ep. 64 caem nos proprios indices, nao no maior nem no primeiro', () => {
    const fixture = torrent([...PACK944_FILES]);
    expect(pickVideoIndex(fixture, null, { episode: 12, season: 1 })).toBe(11);
    expect(pickVideoIndex(fixture, null, { episode: 64, season: 1 })).toBe(63);
  });

  it('fixture pack944 com tamanhos invertidos: a selecao continua pelo numero, nao pelo tamanho', () => {
    const inverted = torrent(
      PACK944_FILES.map((file, i) => ({
        ...file,
        length: PACK944_FILES[PACK944_FILES.length - 1 - i]!.length,
      })),
    );
    // No fixture invertido o maior arquivo e o indice 4 (ep. 5); nem ep. 1 nem ep. 60 caem nele.
    expect(pickVideoIndex(inverted, null, { episode: 1, season: 1 })).toBe(0);
    expect(pickVideoIndex(inverted, null, { episode: 60, season: 1 })).toBe(59);
  });

  it('nomes sem numero de episodio legivel nao casam: recusa em vez do primeiro ou do maior', () => {
    const unreadable = torrent([
      { index: 0, name: '[G] Show.mkv', length: 900 },
      { index: 1, name: '[G] Show (1080p).mkv', length: 5000 },
    ]);
    expect(pickVideoIndex(unreadable, null, { episode: 1, season: 1 })).toBeNull();
  });

  it('S01E09v2 casa o ep. 9, e numero sem zero a esquerda idem', () => {
    const seasonStyle = torrent([
      { index: 0, name: '[G] Show - S01E09v2.mkv', length: 900 },
      { index: 1, name: '[G] Show - S01E10.mkv', length: 5000 },
    ]);
    expect(pickVideoIndex(seasonStyle, null, { episode: 9, season: 1 })).toBe(0);
    expect(pickVideoIndex(seasonStyle, null, { episode: 10, season: 1 })).toBe(1);

    const plain = torrent([
      { index: 0, name: '[G] Show - 9.mkv', length: 900 },
      { index: 1, name: '[G] Show - 10.mkv', length: 5000 },
    ]);
    expect(pickVideoIndex(plain, null, { episode: 9, season: 1 })).toBe(0);
    expect(pickVideoIndex(plain, null, { episode: 10, season: 1 })).toBe(1);
  });
});

describe('library files and refs', () => {
  const root = mkdtempSync(join(tmpdir(), 'anideck-thumb-'));

  it('accepts a regular file inside the library and refuses everything else', () => {
    mkdirSync(join(root, 'Show'), { recursive: true });
    const inside = join(root, 'Show', 'EP01.mkv');
    writeFileSync(inside, 'x');
    const outside = join(tmpdir(), 'anideck-outside.mkv');
    writeFileSync(outside, 'x');

    try {
      expect(resolveLibraryFile(root, inside)).toBe(inside);
      expect(resolveLibraryFile(root, outside)).toBeNull();
      expect(resolveLibraryFile(root, join(root, 'Show', 'missing.mkv'))).toBeNull();
      expect(resolveLibraryFile(root, '')).toBeNull();
      // The ref is the absolute path in base64url — what `/thumb/local/<ref>` takes.
      expect(Buffer.from(libraryRef(inside), 'base64url').toString('utf8')).toBe(inside);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { force: true });
    }
  });
});
