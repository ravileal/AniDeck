import { describe, expect, it } from 'vitest';
import type { EpisodeFilePlayback } from '../db/types.js';
import {
  playbackIdentityMatches,
  settleFilePlayback,
  verdictFromPlayback,
  type PlayerFileIdentity,
  type PlayerFileVerdict,
} from './player.failures.js';

/**
 * Spec 60: the identity comparison must survive the storage round-trip of a persisted `mtimeMs`.
 *
 * Measured in production on 22/12/2026: the value stored in `episode_files.playback_mtime` lost
 * the last float64 bit through the libsql round-trip — exactly ±0.000244140625 ms (1 ULP at the
 * 2^40 magnitude of an epoch-ms timestamp) — and strict `===` read that as a changed file,
 * demoting `ready` rows to `unverified` on the series screen. The pairs below are the real
 * stored/disk values of the affected rows (Tokyo Revengers S04E03/E10).
 */
const DISK_MTIME_MS = 1796403139285.38;
const STORED_ONE_ULP_BELOW = 1796403139285.3796;
const STORED_ONE_ULP_ABOVE = 1796403139285.3801;
/** 1 ULP of float64 at the 2^40 magnitude: the deviation the storage round-trip was measured at. */
const ONE_ULP_AT_2_POW_40 = 2 ** -12;

const FILE_PATH = '/library/anime/Tokyo Revengers - S04E03 [1080p].mkv';
const FILE_SIZE = 1_234_567_890;

const identityOf = (overrides: Partial<PlayerFileIdentity> = {}): PlayerFileIdentity => ({
  path: FILE_PATH,
  size: FILE_SIZE,
  mtimeMs: DISK_MTIME_MS,
  ...overrides,
});

const readyPlayback = (overrides: Partial<EpisodeFilePlayback> = {}): EpisodeFilePlayback => ({
  state: 'ready',
  reason: null,
  path: FILE_PATH,
  size: FILE_SIZE,
  mtimeMs: DISK_MTIME_MS,
  ...overrides,
});

describe('playback identity — the measured 1-ULP storage round-trip (spec 60)', () => {
  it('pins the measured deviation: the affected rows sit exactly 1 ULP from the disk value', () => {
    expect(STORED_ONE_ULP_ABOVE - DISK_MTIME_MS).toBe(ONE_ULP_AT_2_POW_40);
    expect(DISK_MTIME_MS - STORED_ONE_ULP_BELOW).toBe(ONE_ULP_AT_2_POW_40);
  });

  it('accepts a persisted ready verdict whose stored mtimeMs is 1 ULP below the disk value', () => {
    const verdict = verdictFromPlayback(
      readyPlayback({ mtimeMs: STORED_ONE_ULP_BELOW }),
      identityOf({ mtimeMs: DISK_MTIME_MS }),
    );
    expect(verdict).toEqual({ ok: true, reason: null });
  });

  it('accepts a persisted ready verdict whose stored mtimeMs is 1 ULP above the disk value', () => {
    const verdict = verdictFromPlayback(
      readyPlayback({ mtimeMs: STORED_ONE_ULP_ABOVE }),
      identityOf({ mtimeMs: DISK_MTIME_MS }),
    );
    expect(verdict).toEqual({ ok: true, reason: null });
  });

  it('still accepts the exact identity', () => {
    expect(verdictFromPlayback(readyPlayback(), identityOf())).toEqual({ ok: true, reason: null });
  });

  it('rejects a real replacement: same path and size, mtime 2 s later', () => {
    expect(
      verdictFromPlayback(readyPlayback(), identityOf({ mtimeMs: DISK_MTIME_MS + 2000 })),
    ).toBeNull();
  });

  it('rejects a different size even with the same mtime', () => {
    expect(verdictFromPlayback(readyPlayback(), identityOf({ size: FILE_SIZE + 1 }))).toBeNull();
  });

  it('rejects a different path even with the same size and mtime', () => {
    expect(
      verdictFromPlayback(readyPlayback(), identityOf({ path: '/library/anime/other.mkv' })),
    ).toBeNull();
  });

  it('answers unverified (null) for a missing or empty playback record', () => {
    expect(verdictFromPlayback(null, identityOf())).toBeNull();
    expect(verdictFromPlayback(undefined, identityOf())).toBeNull();
  });

  it('keeps the tolerance inside the single decision point, playbackIdentityMatches', () => {
    expect(
      playbackIdentityMatches(readyPlayback({ mtimeMs: STORED_ONE_ULP_ABOVE }), identityOf()),
    ).toBe(true);
    expect(
      playbackIdentityMatches(readyPlayback(), identityOf({ mtimeMs: DISK_MTIME_MS + 2000 })),
    ).toBe(false);
  });
});

describe('verdictFromPlayback — the state mapping is unchanged (spec 58)', () => {
  it('maps a ready verdict to ok with no reason', () => {
    expect(verdictFromPlayback(readyPlayback(), identityOf())).toEqual({ ok: true, reason: null });
  });

  it('maps every named player_unavailable reason to the same verdict reason', () => {
    const unavailable = (reason: EpisodeFilePlayback['reason']): EpisodeFilePlayback =>
      readyPlayback({ state: 'player_unavailable', reason });

    expect(verdictFromPlayback(unavailable('player_refused'), identityOf())).toEqual({
      ok: false,
      reason: 'player_refused',
    });
    expect(verdictFromPlayback(unavailable('file_missing'), identityOf())).toEqual({
      ok: false,
      reason: 'file_missing',
    });
    expect(verdictFromPlayback(unavailable('player_unreachable'), identityOf())).toEqual({
      ok: false,
      reason: 'player_unreachable',
    });
  });

  it('maps an unexpected reason to player_unreachable, never to itself', () => {
    const verdict = verdictFromPlayback(
      readyPlayback({
        state: 'player_unavailable',
        reason: 'not_a_reason' as EpisodeFilePlayback['reason'],
      }),
      identityOf(),
    );
    expect(verdict).toEqual({ ok: false, reason: 'player_unreachable' });
  });
});

describe('settleFilePlayback — anti-regression across the round-trip identity (spec 60 item 4)', () => {
  it('keeps a persisted ready across a transient player_unreachable when the stored mtime is fractional and the fresh identity is integral', () => {
    // ANTES: the row is `ready` against the fractional mtime the storage round-trip left behind.
    const previous = readyPlayback(); // mtimeMs 1796403139285.38, pre-fix row
    const fresh = identityOf({ mtimeMs: Math.round(DISK_MTIME_MS) }); // integral, as fileIdentityOf records now
    const transient: PlayerFileVerdict = { ok: false, reason: 'player_unreachable' };
    expect(previous.state).toBe('ready');

    // DURANTE: the settle keeps the ready row; it never demotes it to player_unavailable.
    const settled = settleFilePlayback(previous, fresh, transient);
    expect(settled).toEqual(previous);
    expect(settled?.state).toBe('ready');
    expect(settled?.state).not.toBe('player_unavailable');

    // DEPOIS: the kept row still speaks for the fresh identity.
    expect(verdictFromPlayback(settled, fresh)).toEqual({ ok: true, reason: null });
  });

  it('still replaces ready with a refusal: the anti-regression rule never covers a fact about the file', () => {
    const settled = settleFilePlayback(readyPlayback(), identityOf(), {
      ok: false,
      reason: 'player_refused',
    });
    expect(settled).toEqual({
      state: 'player_unavailable',
      reason: 'player_refused',
      path: FILE_PATH,
      size: FILE_SIZE,
      mtimeMs: DISK_MTIME_MS,
    });
  });

  it('starts from the new probe when the file changed, invalidating the old ready', () => {
    // ANTES: the old ready speaks for the old identity only.
    const replacement = identityOf({ mtimeMs: DISK_MTIME_MS + 2000 });
    expect(verdictFromPlayback(readyPlayback(), replacement)).toBeNull();

    // DURANTE/DEPOIS: the settle records the new identity and the new verdict reads back ok.
    const settled = settleFilePlayback(readyPlayback(), replacement, { ok: true, reason: null });
    expect(settled?.state).toBe('ready');
    expect(settled?.mtimeMs).toBe(DISK_MTIME_MS + 2000);
    expect(verdictFromPlayback(settled, replacement)).toEqual({ ok: true, reason: null });
  });

  it('does not keep ready across a transient failure when the identity really changed', () => {
    const previous = readyPlayback();
    const replacement = identityOf({ mtimeMs: DISK_MTIME_MS + 2000 });

    const settled = settleFilePlayback(previous, replacement, {
      ok: false,
      reason: 'player_unreachable',
    });

    expect(settled).not.toEqual(previous);
    expect(settled?.state).toBe('player_unavailable');
    expect(settled?.reason).toBe('player_unreachable');
    expect(settled?.mtimeMs).toBe(DISK_MTIME_MS + 2000);
  });

  it('clears the verdict on file_missing and on a null identity or verdict', () => {
    expect(
      settleFilePlayback(readyPlayback(), identityOf(), { ok: false, reason: 'file_missing' }),
    ).toBeNull();
    expect(settleFilePlayback(readyPlayback(), null, { ok: true, reason: null })).toBeNull();
    expect(settleFilePlayback(readyPlayback(), identityOf(), null)).toBeNull();
  });
});
