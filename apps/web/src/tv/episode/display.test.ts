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

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => {
  const hasFile = overrides.hasFile ?? true;
  return {
    id: 14,
    seriesId: 2,
    season: 4,
    number: 1,
    title: null,
    airDate: PAST,
    monitored: true,
    hasFile,
    watched: false,
    aired: true,
    file: null,
    status: 'imported',
    download: null,
    pack: null,
    synthetic: false,
    progress: null,
    thumbUrl: 'http://player.local:8498/thumb/hash/0?t=144',
    playback: hasFile ? { state: 'ready', reason: null } : { state: 'no_file', reason: null },
    ...overrides,
  };
};

const playing = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: '0123456789abcdef0123456789abcdef01234567',
  file_index: 0,
  title: 'E01',
  hls_url: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'http://player.local:8482/watch',
  ...overrides,
});

const displayOf = (
  overrides: Partial<TvEpisode> = {},
  playback: PlaybackDTO | null = playing(),
  context: Parameters<typeof episodeDisplay>[1] = {},
  options: Parameters<typeof episodeRow>[3] = {},
): ReturnType<typeof episodeDisplay> =>
  episodeDisplay(episodeRow(episode(overrides), playback, NOW, options), context);

describe('the aria sentence', () => {
  /**
   * The measured defect: `Em breve` appeared twice in the same accessible name, because the circle
   * said it and the screen appended it — and neither carried the date.
   */
  it('says Em breve once, with the air date, for an episode that has not aired', () => {
    const display = displayOf({ aired: false, airDate: SOON, hasFile: false });
    expect(display.note).toBe('Em breve · 27/11');
    expect(display.noteTone).toBe('soon');
    expect(display.label.match(/Em breve/g)).toHaveLength(1);
    expect(display.label).toContain('27/11');
    expect(display.label).toContain('S04E01');
  });

  it('keeps the plain sentence for an episode with no date at all', () => {
    const display = displayOf({ aired: false, airDate: null, hasFile: false });
    expect(display.note).toBe('ainda não foi ao ar');
    expect(display.label).toContain('ainda não foi ao ar');
  });

  it('describes a file the player proved with its circle, and says nothing else', () => {
    const display = displayOf();
    expect(display.note).toBeNull();
    expect(display.label).toContain('não iniciado');
  });

  it('spec 58 M-2: unanswered speaks its verify-retry action and code in the aria-label', () => {
    const display = displayOf(
      { hasFile: true, playback: { state: 'unverified', reason: null } },
      null,
    );
    expect(display.label).toContain('Verificar playback de S04E01');
    expect(display.label).not.toContain('baixado');
    expect(display.label).not.toContain('pronto para assistir');
  });
});

describe('the sentence of each state', () => {
  /**
   * T83 §5 is why the note is never suppressed while play is offered — but the sentence itself is
   * the client's verdict now: `state: 'downloading'` alone proves nothing (measured: a `published`
   * row whose torrent the client did not hold at all).
   */
  it('an in-flight row with a moving torrent says it is downloading (T83 §5)', () => {
    const downloading = displayOf(
      {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      },
      // The player serves the torrent while it downloads: the row offers play *and* says Baixando…
      playing({
        mode: 'live',
        subtitle: { state: 'live', source: 'none', translated: false, track: null },
      }),
      { pending: null },
      { downloadPercent: 42, transfer: { kind: 'moving', percent: 42 } },
    );
    expect(downloading.note).toBe('Baixando 42%');
    expect(downloading.noteTone).toBe('progress');
    // Play is not a reason to stop saying what is happening.
    expect(downloading.label).toContain('Baixando 42%');
  });

  it('an in-flight row nobody confirmed says so instead of claiming a transfer', () => {
    const downloading = displayOf(
      {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'published',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      },
      playing({ mode: 'live' }),
      { pending: null },
      { downloadPercent: null, transfer: { kind: 'absent', percent: null } },
    );
    expect(downloading.note).toBe('Não está baixando · o torrent não está no cliente');
    expect(downloading.noteTone).toBe('progress');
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
      {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      },
      playing(),
      { confirming: true },
    );
    expect(display.note).toBe(CANCEL_QUESTION);
    expect(display.noteTone).toBe('danger');
  });
});

describe('the success badge is part of the resolved state (T84 §1)', () => {
  /**
   * The measured defect: 133 rows printed the success badge "pronto para assistir" directly above
   * "O arquivo deste episódio não está mais no disco.", because the badge was read from the api's
   * raw `hasFile` while the player had already answered `file_missing` for that very file. A badge
   * is a statement about what the row offers, so it is read from the same union the sentence is.
   */
  it('never prints a success badge above a file the player says is gone', () => {
    const display = displayOf(
      { hasFile: true },
      playing({
        enabled: false,
        mode: 'none',
        hash: null,
        file_index: null,
        reason: 'file_missing',
      }),
    );
    expect(display.note).toBe('O arquivo deste episódio não está mais no disco.');
    expect(display.noteTone).toBe('danger');
    expect(display.seal).toBeNull();
  });

  it('spec 58: unverified/no-answer file is neutral — no success badge, no play, delete remains', () => {
    const display = displayOf({ hasFile: true }, null);
    expect(display.note).toBeNull();
    expect(display.seal).toBeNull();
    expect(display.tag).toEqual({ text: 'não verificado', tone: 'neutral' });
    expect(display.label).not.toContain('pronto para assistir');
    expect(display.label).not.toContain('baixado');
    const row = episodeRow(episode({ hasFile: true }), null, NOW);
    expect(row.playable).toBe(false);
    expect(row.controls).toContain('delete');
    expect(row.controls).not.toContain('play');
  });

  it('keeps the badge for a file the player proved it can open', () => {
    const display = displayOf({ hasFile: true }, playing());
    expect(display.seal).toEqual({ label: 'pronto para assistir', tone: 'success' });
  });

  it('offers no badge on a row whose file is being removed', () => {
    // The removal is the row's own state (`episodeRow`'s options), not a display context: that is
    // where the badge has to see it. The label reads the same removal from the context.
    const removal = { active: true, undoOpen: false, busy: true };
    const busy = episodeDisplay(
      episodeRow(episode({ hasFile: true }), playing(), NOW, { removal }),
      { removal },
    );
    expect(busy.label).toContain('removendo o arquivo');
    expect(busy.seal).toBeNull();

    const undoneRemoval = { active: true, undoOpen: true, busy: false };
    const undone = episodeDisplay(
      episodeRow(episode({ hasFile: true }), playing(), NOW, { removal: undoneRemoval }),
      { removal: undoneRemoval },
    );
    expect(undone.label).toContain('removido');
    expect(undone.seal).toBeNull();
  });

  it('has no row at all that pairs a success badge with a file-gone sentence', () => {
    // The whole class, swept: every answer the api can send for a file that is on disk.
    const answers: Array<PlaybackDTO | null> = [
      null,
      playing(),
      playing({ mode: 'live' }),
      playing({ enabled: false, mode: 'none', reason: 'file_missing' }),
      playing({ enabled: false, mode: 'none', reason: 'no_file' }),
      playing({ enabled: false, mode: 'none', reason: 'player_refused' }),
      playing({ enabled: false, mode: 'none', reason: 'player_unavailable' }),
    ];
    for (const answer of answers) {
      const display = displayOf({ hasFile: true }, answer);
      const claimsGone = display.note !== null && /não está mais no disco/.test(display.note);
      if (claimsGone) expect(display.seal?.tone).not.toBe('success');
    }
  });
});

describe('the failure tag follows the reason (spec 58 M-1)', () => {
  it.each(['file_missing', 'no_file'])(
    'a row with hasFile=true and %s paints arquivo ausente, not player indisponível',
    (reason) => {
      const display = displayOf(
        { hasFile: true },
        playing({ enabled: false, mode: 'none', reason }),
      );
      expect(display.tag).toEqual({ text: 'arquivo ausente', tone: 'danger' });
      expect(display.tag.text).not.toBe('player indisponível');
      expect(display.note).toMatch(/arquivo/i);
      expect(display.label).not.toContain('baixado');
      expect(display.label).not.toContain('pronto para assistir');
    },
  );

  it('keeps player indisponível for a real player failure and reserves success for ready', () => {
    const unavailable = displayOf(
      { hasFile: true },
      playing({ enabled: false, mode: 'none', reason: 'player_unavailable' }),
    );
    expect(unavailable.tag).toEqual({ text: 'player indisponível', tone: 'danger' });
    expect(unavailable.tag.tone).not.toBe('success');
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
    expect(undo.label).toContain('removido');
  });
  it('names the failure question and its detail on a failed row (M1)', () => {
    const failed = displayOf(
      {
        hasFile: false,
        download: {
          queueItemId: 'q-failed',
          state: 'failed',
          infoHash: null,
          phase: 'failed',
          prepareError: null,
          lastError: 'download_failed',
          jumpedAt: null,
        },
      },
      null,
      {
        pending: {
          phase: 'error',
          action: 'watch',
          message: 'O download falhou de novo.',
          detail: 'motivo do servidor',
        },
      },
    );
    expect(failed.label).toContain('Tentar de novo S04E01');
    expect(failed.label).toContain('motivo do servidor');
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
      episode({
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
      playing({ mode: 'live' }),
      NOW,
      { downloadPercent: 43 },
    );
    const display = episodeDisplay(row);
    expect(display.downloadingOrb).toBe(true);
    expect(display.ringPercent).toBe(43);
  });

  it('wears the watched share when the episode was played while downloading', () => {
    const row = episodeRow(
      episode({
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
        progress: { positionSeconds: 360, durationSeconds: 1440, watched: false },
      }),
      playing({ mode: 'live' }),
      NOW,
      { downloadPercent: 43 },
    );
    const display = episodeDisplay(row);
    // positive
    expect(display.downloadingOrb).toBe(false);
    expect(display.ringPercent).toBe(25);
    expect(display.orb.label).toContain('assistidos');
    expect(display.label).toContain('assistidos');
    expect(display.label).toContain(display.tag.text);
    // negative
    expect(display.orb.label).not.toContain('Assistir enquanto baixa');
    expect(display.label).not.toContain('Assistir enquanto baixa · 42%');
  });
});

describe('the one status tag of the card (lane tv-status-tags)', () => {
  /**
   * The owner's vocabulary, in its priority order. A row carries exactly one of these, so the matrix
   * asserts both halves of each case: the tag it must speak and the tags it must not.
   */
  const VOCABULARY = [
    'removendo',
    'cancelando',
    'falhou',
    'player indisponível',
    'arquivo ausente',
    'verificando',
    'baixando',
    'Iniciando download',
    'aguardando lançamento',
    'pronto para agendar',
    'baixado',
    'não verificado',
    'pronto para baixar',
  ] as const;

  const spoken = (tag: string): string[] =>
    VOCABULARY.filter((word) =>
      word === 'baixando' ? tag.startsWith('baixando') : tag === word,
    ).map((word) => (word === 'baixando' ? tag : word));

  const inflight = (
    overrides: Partial<TvEpisode> = {},
    options: Parameters<typeof episodeRow>[3] = {},
  ): ReturnType<typeof episodeDisplay> =>
    displayOf(
      {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
        ...overrides,
      },
      null,
      {},
      options,
    );

  it.each<[string, ReturnType<typeof episodeDisplay>, string]>([
    ['missing', displayOf({ hasFile: false }, null), 'pronto para baixar'],
    ['unavailable', displayOf({ id: null, hasFile: false }, null), 'pronto para baixar'],
    [
      'upcoming monitorado',
      displayOf({ aired: false, airDate: SOON, monitored: true, hasFile: false }),
      'aguardando lançamento',
    ],
    [
      'upcoming não monitorado',
      displayOf({ aired: false, airDate: SOON, monitored: false, hasFile: false }),
      'pronto para agendar',
    ],
    [
      'preparing',
      inflight(
        {
          download: {
            queueItemId: 'q-1',
            state: 'queued',
            infoHash: null,
            phase: 'queued',
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        },
        { transfer: { kind: 'not_started', percent: null } },
      ),
      'Iniciando download',
    ],
    [
      'baixando com percentual',
      inflight({}, { downloadPercent: 42, transfer: { kind: 'moving', percent: 42 } }),
      'baixando 42%',
    ],
    [
      'baixando sem amostra',
      inflight({}, { transfer: { kind: 'undetermined', percent: null } }),
      'Iniciando download',
    ],
    ['downloaded', displayOf(), 'baixado'],
    ['unanswered', displayOf({}, null), 'não verificado'],
    [
      'failed arquivo ausente',
      displayOf(
        { hasFile: true },
        playing({ enabled: false, mode: 'none', reason: 'file_missing' }),
      ),
      'arquivo ausente',
    ],
    [
      'failed player indisponível',
      displayOf(
        { hasFile: true },
        playing({ enabled: false, mode: 'none', reason: 'player_unavailable' }),
      ),
      'player indisponível',
    ],
    [
      'removing',
      displayOf({}, playing(), { removal: { active: true, undoOpen: false, busy: false } }),
      'removendo',
    ],
    [
      'failed',
      displayOf(
        {
          hasFile: false,
          download: {
            queueItemId: 'q-1',
            state: 'failed',
            infoHash: null,
            phase: 'failed',
            prepareError: null,
            lastError: 'download_failed',
            jumpedAt: null,
          },
        },
        null,
      ),
      'falhou',
    ],
  ])('%s speaks only its own tag', (_name, display, expected) => {
    expect(display.tag.text).toBe(expected);
    expect(spoken(display.tag.text)).toEqual([expected]);
    // The aria sentence carries the badge, so a screen reader hears the same status.
    expect(display.label.toLowerCase()).toContain(display.tag.text.toLowerCase());
  });

  it('cancelando wins over a download in flight', () => {
    const display = displayOf(
      {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          infoHash: null,
          phase: 'downloading',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      },
      null,
      { pending: { phase: 'queuing', action: 'cancel', message: 'Cancelando…' } },
      { downloadPercent: 42, transfer: { kind: 'moving', percent: 42 } },
    );
    expect(display.tag.text).toBe('cancelando');
    expect(spoken(display.tag.text)).toEqual(['cancelando']);
    expect(display.label.toLowerCase()).toContain('cancelando');
  });

  it('removendo wins over failed and over cancelando', () => {
    const failed = displayOf(
      {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'failed',
          infoHash: null,
          phase: 'failed',
          prepareError: null,
          lastError: 'download_failed',
          jumpedAt: null,
        },
      },
      null,
      {
        removal: { active: true, undoOpen: false, busy: true },
        pending: { phase: 'queuing', action: 'cancel', message: 'Cancelando…' },
      },
    );
    expect(failed.tag.text).toBe('removendo');
    expect(spoken(failed.tag.text)).toEqual(['removendo']);
  });

  /**
   * The reviewer's LOW: in the undo window the label used to say `removido` and then the badge was
   * appended as `removendo`, so the viewer heard both words for the same fact. The badge stays
   * `removendo` on the pixels; the spoken sentence says the removal once.
   */
  it.each([
    [false, 'removendo o arquivo', ['removendo o arquivo'], ['removido']],
    [true, 'removido', ['removido'], ['removendo']],
  ] as const)(
    'the removal speaks its own word once (undoOpen=%s)',
    (undoOpen, expected, present, absent) => {
      const display = displayOf({}, playing(), {
        removal: { active: true, undoOpen, busy: false },
      });
      // The badge is still the removal's, whichever half of the window owns the row.
      expect(display.tag.text).toBe('removendo');
      expect(display.label).toContain(expected);
      for (const word of present) expect(display.label).toContain(word);
      for (const word of absent) expect(display.label).not.toContain(word);
      // Never both removal words in the same accessible name.
      expect(display.label).not.toMatch(/removido, removendo/);
    },
  );
});
