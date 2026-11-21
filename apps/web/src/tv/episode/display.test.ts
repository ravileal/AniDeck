import { describe, expect, it } from 'vitest';
import type { PlaybackDTO } from '../../api/types';
import type { TvEpisode } from '../tvSeriesApi';
import { CANCEL_QUESTION, episodeDisplay } from './display';
import { episodeRow } from './row';

/**
 * The screen's copy, decided once (T83 §2 and §6).
 *
 * The reviewed bundle composed the row's sentence at the call site —
 * `note = row.upcoming ? 'Em breve' : row.note` — which is how the aria came out with `Em breve`
 * twice and no date. Here every word, tone and marker of a row is a value this module returns, so
 * the screen cannot disagree with the card and a test can read the sentence without a DOM.
 */

const NOW = Date.parse('2026-11-21T20:00:00.000Z');
const PAST = '2026-10-02T16:53:00.000Z';
/** 27/11 on the device's calendar, at local noon. */
const SOON = new Date(2026, 10, 27, 12, 0, 0).toISOString();

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => ({
  id: 14,
  seriesId: 2,
  season: 4,
  number: 1,
  title: null,
  airDate: PAST,
  monitored: true,
  hasFile: true,
  aired: true,
  file: null,
  status: 'imported',
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: 'http://player.local:8498/thumb/hash/0?t=144',
  ...overrides,
});

const playing = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: '0123456789abcdef0123456789abcdef01234567',
  file_index: 0,
  title: 'E01',
  hls_url: null,
  subtitle: { state: 'ptbr', source: 'embedded' },
  playerUrl: 'http://player.local:8482/watch',
  ...overrides,
});

const displayOf = (
  overrides: Partial<TvEpisode> = {},
  playback: PlaybackDTO | null = playing(),
  context: Parameters<typeof episodeDisplay>[1] = {},
): ReturnType<typeof episodeDisplay> =>
  episodeDisplay(episodeRow(episode(overrides), playback, NOW), context);

describe('the aria sentence', () => {
  /**
   * The measured defect: `Em breve` appeared twice in the same accessible name, because the circle
   * said it and the screen appended it — and neither carried the date.
   */
  it('says Em breve once, with the air date, for an episode that has not aired', () => {
    const display = displayOf({ aired: false, airDate: SOON });
    expect(display.note).toBe('Em breve · 27/11');
    expect(display.noteTone).toBe('soon');
    expect(display.label.match(/Em breve/g)).toHaveLength(1);
    expect(display.label).toContain('27/11');
    expect(display.label).toContain('S04E01');
  });

  it('keeps the plain sentence for an episode with no date at all', () => {
    const display = displayOf({ aired: false, airDate: null });
    expect(display.note).toBe('ainda não foi ao ar');
    expect(display.label).toContain('ainda não foi ao ar');
  });

  it('describes a file the player proved with its circle, and says nothing else', () => {
    const display = displayOf();
    expect(display.note).toBeNull();
    expect(display.label).toContain('não iniciado');
  });
});

describe('the sentence of each state', () => {
  it('an in-flight row always says it is downloading (T83 §5)', () => {
    const downloading = displayOf(
      {
        hasFile: false,
        download: { queueItemId: 'q-1', state: 'downloading' },
      },
      // The player serves the torrent while it downloads: the row offers play *and* says Baixando…
      playing({ mode: 'live', subtitle: { state: 'live', source: 'none' } }),
      { pending: null },
    );
    expect(downloading.note).toBe('Baixando…');
    expect(downloading.noteTone).toBe('progress');
    // Play is not a reason to stop saying what is happening.
    expect(downloading.label).toContain('Baixando…');
  });

  it('a file nobody answered for yet says nothing about failing (T83 §1)', () => {
    const display = displayOf({ hasFile: true }, null);
    expect(display.note).toBeNull();
    expect(display.label).not.toMatch(/Falhou|player_unavailable/);
  });

  it('a failure is a sentence, never a code (T83 §4)', () => {
    const display = displayOf(
      { hasFile: true },
      playing({ enabled: false, mode: 'none', reason: 'player_unavailable' }),
    );
    expect(display.note).toBe('O player não conseguiu abrir este episódio.');
    expect(display.noteTone).toBe('danger');
    expect(display.label).not.toContain('player_unavailable');
  });

  it('what this press is doing wins over the row’s own sentence (T53)', () => {
    const display = displayOf({ hasFile: false }, null, {
      pending: { phase: 'error', message: 'Nenhum lançamento aprovado', detail: 'nada aprovado' },
    });
    expect(display.note).toBe('Nenhum lançamento aprovado');
    expect(display.noteTone).toBe('danger');
    expect(display.detail).toBe('nada aprovado');
  });

  it('the cancellation’s question wins over the row’s own sentence', () => {
    const display = displayOf(
      { hasFile: false, download: { queueItemId: 'q-1', state: 'downloading' } },
      playing(),
      { confirming: true },
    );
    expect(display.note).toBe(CANCEL_QUESTION);
    expect(display.noteTone).toBe('danger');
  });
});

describe('the removal owns the row', () => {
  it('describes the wait, and the undo once the window is open', () => {
    const busy = displayOf({}, playing(), {
      removal: { active: true, undoOpen: false, busy: true },
    });
    expect(busy.removal).toEqual({ active: true, undoOpen: false, busy: true });
    expect(busy.label).toContain('removendo o arquivo');

    const undo = displayOf({}, playing(), {
      removal: { active: true, undoOpen: true, busy: false },
    });
    expect(undo.label).toContain('removido, desfazer');
  });
});

describe('the artwork and the ring', () => {
  it('carries the thumb, the watched share and the episode number', () => {
    const display = displayOf({
      thumbUrl: 'http://player.local:8498/thumb/hash/1?t=144',
      progress: { positionSeconds: 360, durationSeconds: 1440, watched: false },
    });
    expect(display.thumbUrl).toBe('http://player.local:8498/thumb/hash/1?t=144');
    expect(display.number).toBe(1);
    expect(display.progressPercent).toBe(25);
    // Not downloading: the ring is the watched share.
    expect(display.downloadingOrb).toBe(false);
    expect(display.ringPercent).toBe(25);
  });

  it('wears the download share while bytes move', () => {
    const row = episodeRow(
      episode({ hasFile: false, download: { queueItemId: 'q-1', state: 'downloading' } }),
      playing({ mode: 'live' }),
      NOW,
      { downloadPercent: 43 },
    );
    const display = episodeDisplay(row);
    expect(display.downloadingOrb).toBe(true);
    expect(display.ringPercent).toBe(43);
  });
});
