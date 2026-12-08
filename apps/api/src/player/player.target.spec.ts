import { describe, expect, it } from 'vitest';
import { isLiveDownloadState, normaliseInfoHashOrNull } from '@ravileal/anime-tracker-domain';
import type { Episode, QueueItemWithContext } from '../db/types.js';
import {
  deletedFromLibrary,
  isLive,
  libraryCandidates,
  pickProducingRow,
  playbackTargetOf,
} from './player.target.js';

/**
 * The pure predicates the two playback routes share. They are the rules that used to be inline in the
 * service: which row produced an episode (T71), whether a row is a download in flight (T45), which
 * paths a library file can live at (T73) and whether the file was deleted (T47).
 */
const episode = (overrides: Partial<Episode> = {}): Episode => ({
  id: 3,
  seriesId: 7,
  season: 1,
  number: 3,
  title: 'Yagate Kimi ni Naru',
  airDate: null,
  monitored: true,
  hasFile: true,
  file: null,
  ...overrides,
});

const row = (overrides: Partial<QueueItemWithContext> = {}): QueueItemWithContext => ({
  id: 'row-1',
  seriesId: 7,
  releaseId: null,
  season: 1,
  episodes: [3],
  magnet: null,
  torrentUrl: null,
  infoHash: null,
  state: 'imported',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-11-12T10:00:00.000Z',
  updatedAt: '2026-11-12T10:05:00.000Z',
  seriesTitle: 'Yagate Kimi ni Naru',
  release: null,
  ...overrides,
});

describe('the shared normaliser and live-state list', () => {
  it('trims and lower-cases, and answers null for nothing', () => {
    expect(normaliseInfoHashOrNull(' ABCDEF0123 ')).toBe('abcdef0123');
    expect(normaliseInfoHashOrNull('   ')).toBeNull();
    expect(normaliseInfoHashOrNull(null)).toBeNull();
  });

  it('covers the four states that legitimately have no library file yet', () => {
    for (const state of ['queued', 'published', 'downloading', 'importing'] as const) {
      expect(isLiveDownloadState(state)).toBe(true);
    }
    for (const state of ['imported', 'failed'] as const) {
      expect(isLiveDownloadState(state)).toBe(false);
    }
  });
});

describe('isLive', () => {
  it('is live while the row downloads or the player says the torrent is incomplete', () => {
    expect(isLive(row({ state: 'downloading' }), { percentDone: 1 })).toBe(true);
    expect(isLive(row({ state: 'imported' }), { percentDone: 0.99 })).toBe(true);
    expect(isLive(row({ state: 'imported' }), { percentDone: 1 })).toBe(false);
  });
});

describe('deletedFromLibrary', () => {
  it('reads the removal mark of the row and tolerates a row that never had one', () => {
    expect(deletedFromLibrary(row({ removedEpisodes: [3] }), 3)).toBe(true);
    expect(deletedFromLibrary(row({ removedEpisodes: [4] }), 3)).toBe(false);
    expect(deletedFromLibrary(row(), 3)).toBe(false);
  });
});

describe('libraryCandidates', () => {
  it('tries path then source_path and drops empty values', () => {
    expect(libraryCandidates(episode({ file: fileFixture('/a.mkv', 'b.mkv') }))).toEqual([
      '/a.mkv',
      'b.mkv',
    ]);
    expect(libraryCandidates(episode({ file: fileFixture('/a.mkv', null) }))).toEqual(['/a.mkv']);
    expect(libraryCandidates(episode({ file: null }))).toEqual([]);
  });
});

describe('pickProducingRow', () => {
  it('answers null when no row covers the episode', () => {
    expect(pickProducingRow([row({ season: 2 })], episode())).toBeNull();
    expect(pickProducingRow([row({ episodes: [4] })], episode())).toBeNull();
  });

  it('prefers the imported row even when a newer re-grab covers the episode', () => {
    const cover = row({
      id: 'cover',
      state: 'downloading',
      createdAt: '2026-11-20T10:00:00.000Z',
    });
    const imported = row({ id: 'imported', createdAt: '2026-11-01T10:00:00.000Z' });
    expect(pickProducingRow([cover, imported], episode())?.id).toBe('imported');
  });

  it('ignores the settled imported row once the file is gone (T71)', () => {
    const imported = row({ id: 'imported', createdAt: '2026-11-12T10:00:00.000Z' });
    const regrab = row({ id: 'regrab', state: 'published', createdAt: '2026-11-11T10:00:00.000Z' });
    expect(pickProducingRow([imported, regrab], episode({ hasFile: false }))?.id).toBe('regrab');
  });
});

describe('playbackTargetOf', () => {
  it('carries the library path and the torrent path of the episode file', () => {
    const target = playbackTargetOf(
      row(),
      episode({ file: fileFixture('/a.mkv', 'b.mkv') }),
      null,
      true,
    );
    expect(target).toMatchObject({
      libraryPath: '/a.mkv',
      torrentPath: 'b.mkv',
      fileRemoved: true,
      translation: null,
    });
  });

  it('answers two nulls when the episode has no file row', () => {
    const target = playbackTargetOf(row(), episode({ file: null }), { status: 'ok' }, false);
    expect(target.libraryPath).toBeNull();
    expect(target.torrentPath).toBeNull();
    expect(target.translation).toEqual({ status: 'ok' });
  });
});

function fileFixture(path: string, sourcePath: string | null) {
  return {
    id: 1,
    episodeId: 3,
    path,
    sourcePath,
    method: null,
    size: 1,
    quality: null,
    releaseGroup: null,
    importedAt: '2026-11-12T10:00:00.000Z',
  };
}
