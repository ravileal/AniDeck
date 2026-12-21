import { describe, expect, it } from 'vitest';
import { actionsFor } from './actions';
import { upcomingNote } from './copy';
import {
  deriveEpisodeCardState,
  EPISODE_CARD_KINDS,
  isEpisodeCardKind,
  isEpisodeCardState,
} from './state';
import type {
  EpisodeCardEpisode,
  EpisodeCardInput,
  EpisodeCardState,
  EpisodeDownloadRef,
  EpisodePlaybackAnswer,
} from './state';

/**
 * The decision table of `docs/plans/episode-item-refactor.md` §2.2, row by row, plus the edges the
 * screen got wrong: a playback answer that outlived its file (the `playable` ghost), a queue row
 * that ended in failure, an episode with no release, and a removal that owns its card.
 *
 * Every case here is a pure function call: no DOM, no fetch, no clock but `now`.
 */

const NOW = Date.parse('2026-11-21T20:00:00.000Z');
/** Aired, in the past of {@link NOW}. */
const PAST = '2026-10-02T16:53:00.000Z';
/** Still ahead of {@link NOW}. */
const FUTURE = '2026-12-01T09:00:00.000Z';

const episode = (overrides: Partial<EpisodeCardEpisode> = {}): EpisodeCardEpisode => {
  const hasFile = overrides.hasFile === true;
  return {
    id: 14,
    aired: true,
    airDate: PAST,
    monitored: false,
    hasFile,
    download: null,
    progress: null,
    playback: hasFile ? { state: 'ready', reason: null } : { state: 'no_file', reason: null },
    ...overrides,
  };
};

/** The player proved it can open the file. */
const playing = (overrides: Partial<EpisodePlaybackAnswer> = {}): EpisodePlaybackAnswer => ({
  enabled: true,
  mode: 'file',
  ...overrides,
});

const queued = (overrides: Partial<EpisodeDownloadRef> = {}): EpisodeDownloadRef => ({
  queueItemId: 'q-1',
  state: 'downloading',
  phase: 'downloading',
  ...overrides,
});

const derive = (input: Partial<EpisodeCardInput> = {}): EpisodeCardState =>
  deriveEpisodeCardState({ episode: episode(), playback: null, now: NOW, ...input });

describe('the calendar — upcoming', () => {
  it('calls an episode whose air date is ahead of the clock upcoming, and carries the date', () => {
    const state = derive({ episode: episode({ aired: false, airDate: FUTURE }) });
    expect(state).toEqual({
      kind: 'upcoming',
      airDate: FUTURE,
      note: upcomingNote(FUTURE),
      monitored: false,
    });
  });

  it('carries the monitoring flag the api stores', () => {
    const state = derive({
      episode: episode({ aired: false, airDate: FUTURE, monitored: true }),
    });
    expect(state).toMatchObject({ kind: 'upcoming', monitored: true });
  });

  it('calls an episode the api says has not aired upcoming even without a date', () => {
    expect(derive({ episode: episode({ aired: false, airDate: null }) })).toEqual({
      kind: 'upcoming',
      airDate: null,
      note: 'ainda não foi ao ar',
      monitored: false,
    });
  });

  /**
   * T83 §2: the reviewer read `Em breve` twice in the same accessible name and no date at all. The
   * union now carries the date, and the sentence the card prints is the one derived here — the
   * screen has nothing left to append.
   */
  it('prints the air date once, next to Em breve', () => {
    const state = derive({ episode: episode({ aired: true, airDate: FUTURE }) });
    expect(state).toMatchObject({ kind: 'upcoming', airDate: FUTURE });
    expect(state.kind === 'upcoming' ? state.note : null).toMatch(/^Em breve · \d{2}\/\d{2}$/);
  });

  it('offers only the monitoring toggle on an episode that has not aired', () => {
    expect(actionsFor(derive({ episode: episode({ aired: false, airDate: FUTURE }) }))).toEqual([
      'monitor',
    ]);
  });

  it('does not hide a file that already exists behind an unaired calendar row', () => {
    const state = derive({
      episode: episode({ aired: false, airDate: null, hasFile: true }),
      playback: { enabled: true, mode: 'file', reason: null },
    });
    expect(state.kind).not.toBe('upcoming');
  });

  it('does not call an aired episode with a past date upcoming', () => {
    expect(derive({ episode: episode({ airDate: PAST }) }).kind).toBe('missing');
  });

  it('treats an aired episode with no date as aired, so the row keeps an action', () => {
    expect(derive({ episode: episode({ airDate: null }) }).kind).toBe('missing');
  });
});

describe('downloaded — only what the player proved', () => {
  it('is downloaded when the file is on disk and the answer is playable', () => {
    const state = derive({ episode: episode({ hasFile: true }), playback: playing() });
    expect(state).toEqual({ kind: 'downloaded' });
  });

  it('carries the progress row that came with the episode', () => {
    const progress = { positionSeconds: 720, durationSeconds: 1440, watched: false };
    const state = derive({
      episode: episode({ hasFile: true, progress }),
      playback: playing(),
    });
    expect(state).toEqual({ kind: 'downloaded', progress });
  });

  it('accepts a live answer on an episode that holds its file', () => {
    const state = derive({
      episode: episode({ hasFile: true }),
      playback: playing({ mode: 'live' }),
    });
    expect(state.kind).toBe('downloaded');
  });

  /**
   * Defect 1 of §1: the playback map kept the last good answer and never invalidated it, so a
   * deleted episode kept `data-playable="true"`. The union cannot express that: `downloaded`
   * requires the file, whatever a stale answer says.
   */
  it('is never downloaded from a stale answer once the file is gone', () => {
    const state = derive({ episode: episode({ hasFile: false }), playback: playing() });
    expect(state.kind).not.toBe('downloaded');
    expect(state).toEqual({ kind: 'missing' });
  });

  it('does not let a stale answer mask an in-flight download', () => {
    const state = derive({
      episode: episode({ hasFile: false, download: queued() }),
      playback: playing(),
      downloadPercent: 12,
      transfer: { kind: 'moving', percent: 12 },
    });
    expect(state).toEqual({
      kind: 'downloading',
      percent: 12,
      cancelable: true,
      playable: false,
      transfer: { kind: 'moving', percent: 12 },
    });
  });
});

describe('failed — a file the player refuses, a wait that broke', () => {
  it('M-5: normalizes a suffixed player_refused reason token from /playback', () => {
    const suffixed = 'library_file,player_refused:outside_library';
    const unverified = derive({
      episode: episode({ hasFile: true, playback: { state: 'unverified', reason: null } }),
      playback: playing({ mode: 'none', enabled: false, reason: suffixed }),
    });
    expect(unverified).toEqual({
      kind: 'failed',
      reason: 'player_refused',
      retryable: false,
      hasFile: true,
    });
    const ready = derive({
      episode: episode({ hasFile: true }),
      playback: playing({ mode: 'none', enabled: false, reason: suffixed }),
    });
    expect(ready).toEqual({
      kind: 'failed',
      reason: 'player_refused',
      retryable: false,
      hasFile: true,
    });
    expect(ready.kind === 'failed' ? ready.reason : '').not.toContain(':');
  });

  it('is failed when the file is on disk and the player refuses it', () => {
    const state = derive({
      episode: episode({ hasFile: true }),
      playback: playing({ mode: 'none', reason: 'player_refused' }),
    });
    // ANTES: o arquivo está em disco e o player recusou — o estado carrega a origem do arquivo.
    expect(state).toEqual({
      kind: 'failed',
      reason: 'player_refused',
      retryable: false,
      hasFile: true,
    });
  });

  /**
   * T83 §1, the systemic defect: "não perguntei" was read as "o player recusou". Every file row of
   * `/series/3` painted `Falhou: player_unavailable` for 26–75 ms on load (160 of 160), and a
   * read that failed or hung left 87 rows wrong for good. Absence of an answer is not a refusal.
   */
  it('is not failed when the file is on disk and nobody asked the player yet', () => {
    const state = derive({ episode: episode({ hasFile: true }), playback: null });
    expect(state).toEqual({ kind: 'unanswered' });
    // Spec 58: the neutral row offers verification retry + delete, never play/success.
    expect(actionsFor(state)).toEqual(['retry', 'delete']);
    expect(actionsFor(state)).not.toContain('play');
  });

  it('is not failed when the read itself failed — the answer never arrived', () => {
    // A rejected read reaches the card exactly like an unanswered one: `null`, never a refusal.
    const state = derive({ episode: episode({ hasFile: true }), playback: null });
    expect(state.kind).not.toBe('failed');
  });

  it('is failed only on an explicit negative answer, with the reason the backend gave', () => {
    const state = derive({
      episode: episode({ hasFile: true }),
      playback: playing({ mode: 'none', enabled: false, reason: 'player_refused' }),
    });
    expect(state).toEqual({
      kind: 'failed',
      reason: 'player_refused',
      retryable: false,
      hasFile: true,
    });
  });

  it('is failed with a reason when the queue row gave up', () => {
    const state = derive({
      episode: episode({
        download: queued({ state: 'failed', phase: 'failed', prepareError: 'player_unavailable' }),
      }),
    });
    expect(state).toEqual({
      kind: 'failed',
      reason: 'player_unavailable',
      retryable: true,
      hasFile: false,
    });
  });

  it('falls back to the download error the api carried', () => {
    const state = derive({
      episode: episode({
        download: queued({ state: 'failed', phase: 'failed', lastError: 'import_failed' }),
      }),
    });
    expect(state).toEqual({
      kind: 'failed',
      reason: 'import_failed',
      retryable: true,
      hasFile: false,
    });
  });

  it('still names a reason when the api sent none', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'failed', phase: 'failed' }) }),
    });
    expect(state).toEqual({
      kind: 'failed',
      reason: 'download_failed',
      retryable: true,
      hasFile: false,
    });
  });

  it('reads a failure from an api that predates the derived phase', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'failed', phase: undefined }) }),
    });
    expect(state.kind).toBe('failed');
  });

  it('offers the info and the retry on a download that gave up (T85)', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'failed', phase: 'failed' }) }),
    });
    // The play control has nothing to open, so its slot carries the explanation; the download
    // control turned into `Tentar de novo` — which is the `POST …/watch` that can fix it.
    expect(state).toMatchObject({ kind: 'failed', retryable: true });
    expect(actionsFor(state)).toEqual(['info', 'retry']);
  });

  /**
   * Regression S8.1: a refused file used to be a dead end — the thumb showed, but the only two
   * verbs were info and a retry that could not remove the file. The trash is now derived from the
   * episode's real `hasFile`, and a row with no file keeps its old two verbs.
   */
  it('a refused file offers the trash and never a download; a queue failure keeps only info and retry', () => {
    // ANTES: the same card used to end here with ['info', 'retry'] and no trash at all.
    const withFile = derive({
      episode: episode({ hasFile: true }),
      playback: playing({ mode: 'none', enabled: false, reason: 'player_refused' }),
    });
    expect(withFile).toEqual({
      kind: 'failed',
      reason: 'player_refused',
      retryable: false,
      hasFile: true,
    });
    expect(actionsFor(withFile)).toContain('delete');
    expect(actionsFor(withFile)).toContain('info');
    expect(actionsFor(withFile)).not.toContain('download');

    // DEPOIS: a failed queue row carries no file and must not grow a trash.
    const withoutFile = derive({
      episode: episode({ download: queued({ state: 'failed', phase: 'failed' }) }),
      playback: null,
    });
    expect(withoutFile).toMatchObject({ kind: 'failed', hasFile: false, retryable: true });
    expect(actionsFor(withoutFile)).toEqual(['info', 'retry']);
    expect(actionsFor(withoutFile)).not.toContain('delete');
    expect(actionsFor(withoutFile)).not.toContain('download');
  });
});

describe('preparing — queued and not yet accepted by the player', () => {
  it('is preparing while the player has not accepted the torrent', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'queued', phase: 'preparing' }) }),
    });
    expect(state).toEqual({ kind: 'preparing', playable: false });
  });

  it('keeps the api note under the preparing row', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'queued', phase: 'preparing' }) }),
      note: 'Preparando o player…',
    });
    expect(state).toEqual({ kind: 'preparing', note: 'Preparando o player…', playable: false });
  });

  it('is preparing for a row the api only reports as queued', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'queued', phase: undefined }) }),
    });
    expect(state).toEqual({ kind: 'preparing', playable: false });
  });

  it('is preparing for a published torrent that is still being added', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'published', phase: undefined }) }),
    });
    expect(state.kind).toBe('preparing');
  });

  it('offers the cancel action while it prepares', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'queued', phase: 'preparing' }) }),
    });
    expect(actionsFor(state)).toEqual(['cancel']);
  });
});

describe('downloading — bytes moving, or the file being placed', () => {
  it('is downloading with the percent the queue stream sampled', () => {
    const state = derive({
      episode: episode({ download: queued() }),
      downloadPercent: 42,
      transfer: { kind: 'moving', percent: 42 },
    });
    expect(state).toEqual({
      kind: 'downloading',
      percent: 42,
      cancelable: true,
      playable: false,
      transfer: { kind: 'moving', percent: 42 },
    });
  });

  it('rounds the sample to whole percent', () => {
    const state = derive({
      episode: episode({ download: queued() }),
      downloadPercent: 42.6,
      transfer: { kind: 'moving', percent: 43 },
    });
    expect(state).toEqual({
      kind: 'downloading',
      percent: 43,
      cancelable: true,
      playable: false,
      transfer: { kind: 'moving', percent: 43 },
    });
  });

  it('starts the bar at zero and claims nothing when there is no sample yet', () => {
    // A row the client has not answered for is `undetermined`: the card must say so, not "Baixando".
    expect(derive({ episode: episode({ download: queued() }) })).toEqual({
      kind: 'downloading',
      percent: 0,
      cancelable: true,
      playable: false,
      transfer: { kind: 'undetermined', percent: null },
    });
  });

  it('clamps a sample that arrives out of range', () => {
    const at = (downloadPercent: number): number => {
      const state = derive({ episode: episode({ download: queued() }), downloadPercent });
      return state.kind === 'downloading' ? state.percent : -1;
    };
    expect(at(140)).toBe(100);
    expect(at(-5)).toBe(0);
    expect(at(Number.NaN)).toBe(0);
  });

  it('is downloading from an api that predates the derived phase', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'downloading', phase: undefined }) }),
    });
    expect(state.kind).toBe('downloading');
  });

  it('shows a full bar nobody can cancel while the file is being placed', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'importing', phase: 'importing' }) }),
      downloadPercent: 30,
    });
    expect(state).toEqual({
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      playable: false,
      transfer: { kind: 'arrived', percent: 100 },
    });
  });

  it('keeps play and cancel while bytes are moving, and only play when it cannot be cancelled', () => {
    // `mode:"live"` is the six fileless rows measured on the live TV: the player streams the torrent
    // while the translation imports, and the cancel stays reachable (T64).
    expect(
      actionsFor(
        derive({ episode: episode({ download: queued() }), playback: playing({ mode: 'live' }) }),
      ),
    ).toEqual(['play', 'cancel']);
    expect(
      actionsFor(
        derive({
          episode: episode({ download: queued({ state: 'importing', phase: 'importing' }) }),
          playback: playing({ mode: 'live' }),
        }),
      ),
    ).toEqual(['play']);
  });

  /**
   * The fileless row's answer decides whether it can be watched. `file` describes a file on disk, so
   * an answer read before a deletion must not paint play — the ghost of §1 — while the cancel the
   * queue really allows must stay.
   */
  it('offers only the cancel when the answer for a fileless row is not live', () => {
    const state = derive({ episode: episode({ download: queued() }), playback: playing() });
    expect(state).toMatchObject({ kind: 'downloading', playable: false });
    expect(actionsFor(state)).toEqual(['cancel']);
  });

  it('offers no control at all while it places a file nobody can stream or cancel', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'importing', phase: 'importing' }) }),
    });
    expect(actionsFor(state)).toEqual([]);
  });
});

describe('missing — aired, unqueued, nothing on disk', () => {
  it('is missing for an aired episode with nothing in flight', () => {
    expect(derive()).toEqual({ kind: 'missing' });
  });

  it('is missing after a settled download row that outlived its file', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'imported', phase: 'imported' }) }),
    });
    expect(state).toEqual({ kind: 'missing' });
  });

  it('is missing after the viewer cancelled the download', () => {
    const state = derive({
      episode: episode({ download: queued({ state: 'cancelled', phase: 'cancelled' }) }),
    });
    expect(state).toEqual({ kind: 'missing' });
  });

  /**
   * Defect 2 of §1: seven rows of the live screen had no `Baixar`, no `Assistir` and no `Excluir`
   * — four independent booleans that happened to all be false. `missing` has exactly one action,
   * and it is the one that makes the row leave that state.
   */
  it('always yields the download action', () => {
    expect(actionsFor(derive())).toEqual(['download']);
  });
});

describe('unavailable — aired, and nothing to fetch it from', () => {
  it('is unavailable when the indexers answered no release', () => {
    const state = derive({ playback: playing({ mode: 'none', reason: 'no_release' }) });
    expect(state).toEqual({ kind: 'unavailable', reason: 'no_release' });
  });

  it('is unavailable for a synthetic row the tracker does not hold', () => {
    const state = derive({ episode: episode({ id: null }) });
    expect(state).toEqual({ kind: 'unavailable', reason: 'no_release' });
  });

  it('offers no action, only the reason', () => {
    expect(actionsFor(derive({ episode: episode({ id: null }) }))).toEqual([]);
  });
});

describe('removing — the card the removal owns (T70)', () => {
  it('is removing while the delete is in flight', () => {
    const state = derive({ removal: { active: true, busy: true } });
    expect(state).toEqual({ kind: 'removing', undoOpen: false, busy: true });
  });

  it('is removing with the undo window open', () => {
    const state = derive({ removal: { active: true, undoOpen: true } });
    expect(state).toEqual({ kind: 'removing', undoOpen: true, busy: false });
  });

  it('owns the card even while the file is still playable', () => {
    const state = derive({
      episode: episode({ hasFile: true }),
      playback: playing(),
      removal: { active: true, undoOpen: true },
    });
    expect(state.kind).toBe('removing');
  });
});

describe('the union itself', () => {
  /** One derivation per kind: the table is only complete if every member can be reached. */
  const sample: Record<string, EpisodeCardState> = {
    upcoming: derive({ episode: episode({ aired: false, airDate: FUTURE }) }),
    unavailable: derive({ episode: episode({ id: null }) }),
    missing: derive(),
    /** T83 §1: a file nobody asked the player about yet. */
    unanswered: derive({ episode: episode({ hasFile: true }), playback: null }),
    preparing: derive({
      episode: episode({ download: queued({ state: 'queued', phase: 'preparing' }) }),
    }),
    downloading: derive({ episode: episode({ download: queued() }) }),
    downloaded: derive({ episode: episode({ hasFile: true }), playback: playing() }),
    removing: derive({ removal: { active: true, undoOpen: true } }),
    failed: derive({
      episode: episode({ download: queued({ state: 'failed', phase: 'failed' }) }),
    }),
  };

  it('reaches every kind of the union, and only those', () => {
    expect(Object.keys(sample).sort()).toEqual([...EPISODE_CARD_KINDS].sort());
  });

  it('guards a state by its kind', () => {
    for (const state of Object.values(sample)) {
      expect(isEpisodeCardState(state)).toBe(true);
      expect(isEpisodeCardKind(state.kind)).toBe(true);
    }
  });

  it('rejects what is not a state', () => {
    expect(isEpisodeCardState(null)).toBe(false);
    expect(isEpisodeCardState(undefined)).toBe(false);
    expect(isEpisodeCardState({})).toBe(false);
    expect(isEpisodeCardState({ kind: 'playing' })).toBe(false);
    expect(isEpisodeCardState('missing')).toBe(false);
    expect(isEpisodeCardKind('playing')).toBe(false);
    expect(isEpisodeCardKind(7)).toBe(false);
  });
});
