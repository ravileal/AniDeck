import { describe, expect, it } from 'vitest';
import type { QueueItemDTO, QueuePhase, QueueState } from '../api/types';
import {
  WATCH_POLL_TIMEOUT_MS,
  WATCH_TIMEOUT_MESSAGE,
  watchFailureReason,
  watchPollVerdict,
} from './seriesNavigation';
import { downloadSnapshotFromQueue } from './watchReadiness';

/**
 * `downloadSnapshotFromQueue` is what replaced the 4 s `GET …/download` (T38.1): readiness for one
 * episode read out of the queue rows the api already pushes on `/api/v1/queue/stream`.
 *
 * The assertions are the four ways the translation can be wrong: matching the wrong row, losing the
 * file, mistaking `imported` for a file, and inventing a row that is not there.
 */

/** The phase the api derives from a row's state (`queuePhaseOf`): `published` still waits as `queued`. */
const PHASE_OF: Readonly<Record<QueueState, QueuePhase>> = {
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
};

/** The phase the api derives from a row's state: `published` still waits as `queued`. */
const phaseOf = (state: QueueState | undefined): QueuePhase => PHASE_OF[state ?? 'downloading'];

const row = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
  seriesId: 2,
  releaseId: 41,
  season: 4,
  episodes: [1],
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-11-14T12:00:00.000Z',
  updatedAt: '2026-11-14T12:00:00.000Z',
  series: { id: 2, title: 'Tokyo Revengers' },
  source: null,
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: '0da84a61-6b23-464d-9e56-b84fac0d9b13',
  swap: null,
  phase: phaseOf(overrides.state),
  ...overrides,
  // The api derives the phase from the state; a case that overrides one must move the other too.
});

const target = { seriesId: 2, season: 4, episode: 1 };

describe('downloadSnapshotFromQueue', () => {
  it('matches the season and the episode inside episodes[], not the row id', () => {
    const pack = row({ episodes: [1, 2, 3], state: 'downloading' });
    expect(downloadSnapshotFromQueue([pack], { seriesId: 2, season: 4, episode: 2 })).toMatchObject(
      {
        state: 'downloading',
        hasFile: false,
        lastError: null,
      },
    );

    // A pack for another season covers episodes 1..3 of *that* season.
    expect(downloadSnapshotFromQueue([pack], { seriesId: 2, season: 1, episode: 2 })).toBeNull();
    // An episode the row does not cover is not this row's business.
    expect(downloadSnapshotFromQueue([pack], { seriesId: 2, season: 4, episode: 9 })).toBeNull();
  });

  it('ignores rows of another series and of another season', () => {
    const rows = [
      row({ id: 'other-series', series: { id: 7, title: 'Nana' } }),
      row({ id: 'other-season', season: 1 }),
    ];
    expect(downloadSnapshotFromQueue(rows, target)).toBeNull();
  });

  it('reads a files entry for that episode as hasFile', () => {
    const imported = row({
      state: 'imported',
      files: [
        {
          episode: 1,
          name: 'Tokyo Revengers S04E01.mkv',
          size: 1_400_000_000,
          path: '/animes/a.mkv',
        },
      ],
    });
    expect(downloadSnapshotFromQueue([imported], target)).toMatchObject({
      state: 'imported',
      hasFile: true,
      lastError: null,
    });

    // A pack whose files are other episodes is not this episode's file.
    const siblings = row({
      state: 'importing',
      episodes: [1, 2],
      files: [{ episode: 2, name: 'E02.mkv', size: 1, path: '/animes/e02.mkv' }],
    });
    expect(downloadSnapshotFromQueue([siblings], target)).toMatchObject({
      state: 'importing',
      hasFile: false,
      lastError: null,
    });
  });

  it('keeps hasFile false for an imported row with no files, and the verdict ends the wait (T53)', () => {
    const snapshot = downloadSnapshotFromQueue([row({ state: 'imported', files: [] })], target);
    expect(snapshot).toEqual({
      state: 'imported',
      phase: 'imported',
      hasFile: false,
      lastError: null,
      prepareError: null,
    });
    // T53: the row that imported the episode is settled — with no file there is nothing to open, so
    // the wait must end with a reason instead of spinning until the budget.
    expect(watchPollVerdict(snapshot, 4_000)).toBe('failed');
  });

  it('answers null when no row is there at all: still waiting, never a failure', () => {
    expect(downloadSnapshotFromQueue([], target)).toBeNull();
    expect(watchPollVerdict(null, 4_000)).toBe('wait');
  });

  it('prefers the row that has the file, then one still in flight, over a terminal sibling', () => {
    const cancelled: QueueState = 'cancelled';
    const stale = row({ id: 'old', state: cancelled, lastError: 'cancelled_by_user' });
    const live = row({ id: 'new', state: 'downloading' });

    // Order of the list must not decide the answer: a cancelled retry next to a live one waits.
    expect(downloadSnapshotFromQueue([stale, live], target)).toMatchObject({
      state: 'downloading',
      hasFile: false,
      lastError: null,
    });
    expect(downloadSnapshotFromQueue([live, stale], target)).toMatchObject({
      state: 'downloading',
      hasFile: false,
      lastError: null,
    });

    // A row that already placed the file beats both.
    const done = row({
      id: 'done',
      state: 'imported',
      files: [{ episode: 1, name: 'E01.mkv', size: 1, path: '/animes/e01.mkv' }],
    });
    expect(downloadSnapshotFromQueue([stale, live, done], target)).toMatchObject({
      state: 'imported',
      hasFile: true,
      lastError: null,
    });

    // Nothing else trying: the terminal row is the verdict.
    expect(downloadSnapshotFromQueue([stale], target)).toMatchObject({
      state: 'cancelled',
      hasFile: false,
      lastError: 'cancelled_by_user',
    });
  });

  it('carries the reason the api wrote, and reads a missing field as null (T40 §6)', () => {
    const failed = row({ state: 'failed', lastError: 'import_failed' });
    expect(downloadSnapshotFromQueue([failed], target)).toMatchObject({
      state: 'failed',
      lastError: 'import_failed',
    });
    // The reason is the chosen row's, not any covering row's.
    const swapped = row({ id: 'swapped', state: 'swapped', lastError: 'torrent_swapped:no_peers' });
    const live = row({ id: 'live', state: 'downloading', lastError: 'hub_unavailable' });
    expect(downloadSnapshotFromQueue([swapped, live], target)).toMatchObject({
      state: 'downloading',
      lastError: 'hub_unavailable',
    });

    // An api deployed before the field (or a blank one) answers `null`, never `undefined`.
    const legacy = { ...row({ state: 'failed' }), lastError: undefined } as unknown as QueueItemDTO;
    expect(downloadSnapshotFromQueue([legacy], target)?.lastError).toBeNull();
    expect(
      downloadSnapshotFromQueue([row({ state: 'failed', lastError: '  ' })], target),
    ).toMatchObject({
      state: 'failed',
      hasFile: false,
      lastError: null,
    });
  });

  it('reads a queued row as in flight, never as a finished one (T40 §6)', () => {
    const queued = row({ state: 'queued', lastError: 'hub_unavailable' });
    expect(watchPollVerdict(downloadSnapshotFromQueue([queued], target), 4_000)).toBe('wait');
  });

  it('keeps waiting on a swapped row: the chain moved on, the wait did not end', () => {
    const swapped = row({ state: 'swapped', lastError: 'torrent_swapped:no_peers' });
    expect(watchPollVerdict(downloadSnapshotFromQueue([swapped], target), 4_000)).toBe('wait');
  });
});

/**
 * T71 — the player's preparation leg as the stream reports it.
 *
 * The submission now answers before the player does, so `preparing` is a normal answer and the
 * screen's job is to keep waiting on it — not to print an error, and not to keep the user watching
 * a spinner after the player already took the torrent.
 */
describe('the phase decides when the wait ends (T71)', () => {
  it('waits while the player is still accepting the torrent', () => {
    const preparing = row({ state: 'published', phase: 'preparing' });

    const snapshot = downloadSnapshotFromQueue([preparing], target);
    expect(snapshot).toMatchObject({ state: 'published', phase: 'preparing' });
    expect(watchPollVerdict(snapshot, 4_000)).toBe('wait');
    // Even a long preparation is a wait, not an error: the 2 min budget is the only clock.
    expect(watchPollVerdict(snapshot, WATCH_POLL_TIMEOUT_MS - 1)).toBe('wait');
  });

  it('asks for the playback as soon as the phase turns downloading', () => {
    const ready = row({ state: 'published', phase: 'downloading' });

    expect(watchPollVerdict(downloadSnapshotFromQueue([ready], target), 4_000)).toBe('ready');
  });

  it('ends the wait with the player reason when the preparation failed', () => {
    const refused = row({
      state: 'published',
      phase: 'failed',
      prepareError: 'player_unavailable',
    });
    const snapshot = downloadSnapshotFromQueue([refused], target);

    expect(watchPollVerdict(snapshot, 4_000)).toBe('failed');
    expect(watchFailureReason(snapshot)).toBe('o player não aceitou o torrent');
    // It is the preparation that failed, so it is never reported as the budget running out.
    expect(watchFailureReason(snapshot)).not.toBe(WATCH_TIMEOUT_MESSAGE);
  });
});
