import { describe, expect, it } from 'vitest';
import { airDateLabel, failureCopy, FALLBACK_FAILURE_COPY, upcomingNote } from './copy';

/**
 * The card's copy, as data (T83 §2/§4).
 *
 * Two defects the reviewer measured, and both are about *words* reaching the sofa:
 *
 * 1. A future episode printed `Em breve` with no date, twice in the same accessible name.
 * 2. A failure printed its internal code — the viewer read `Falhou: player_unavailable`.
 *
 * Every sentence here is asserted as a sentence; the code itself stays in `data-*`/logs, so no test
 * below may pass a code through verbatim.
 */

describe('failureCopy — the viewer never reads a code', () => {
  it('translates every reason the api can send into a Portuguese sentence', () => {
    const reasons = [
      'player_unavailable',
      'player_unreachable',
      'player_refused',
      'file_missing',
      'no_file',
      'no_release',
      'release_blocked',
      'grab_failed',
      'indexers_unavailable',
      'download_failed',
      'magnet_unavailable',
      'import_failed',
    ];
    for (const reason of reasons) {
      const copy = failureCopy(reason);
      expect(copy.length).toBeGreaterThan(0);
      // No snake_case token survives into what the viewer reads.
      expect(copy).not.toMatch(/[a-z]+_[a-z]+/);
      expect(copy).not.toContain(reason);
      expect(copy).toMatch(/[.!]$/);
    }
  });

  it('gives a generic sentence for a reason it does not know', () => {
    expect(failureCopy('something_new')).toBe(FALLBACK_FAILURE_COPY);
    expect(failureCopy(null)).toBe(FALLBACK_FAILURE_COPY);
    expect(failureCopy('   ')).toBe(FALLBACK_FAILURE_COPY);
  });

  it('says what each family of failure really was', () => {
    // A player that did not answer is not the same failure as a file that is gone.
    expect(failureCopy('player_unavailable')).toMatch(/player/i);
    expect(failureCopy('file_missing')).toMatch(/arquivo/i);
    expect(failureCopy('no_release')).toMatch(/lançamento/i);
    // One sentence per family, so two different reasons never read the same.
    const sentences = new Set(
      ['player_unavailable', 'file_missing', 'no_release', 'download_failed'].map(failureCopy),
    );
    expect(sentences.size).toBe(4);
  });
});

describe('the air date of an episode that has not aired', () => {
  it("prints the day and the month, in the screen's own calendar", () => {
    // Local noon: the label is the device's day, not UTC's.
    expect(airDateLabel(new Date(2026, 10, 27, 12, 0, 0).toISOString())).toBe('27/11');
    expect(airDateLabel(new Date(2027, 0, 3, 12, 0, 0).toISOString())).toBe('03/01');
  });

  it('has no label for a date it cannot read', () => {
    expect(airDateLabel(null)).toBeNull();
    expect(airDateLabel('')).toBeNull();
    expect(airDateLabel('not a date')).toBeNull();
  });

  it('says Em breve once, followed by the date', () => {
    const date = new Date(2026, 10, 27, 12, 0, 0).toISOString();
    expect(upcomingNote(date)).toBe('Em breve · 27/11');
    // A row the api calls unaired without a date keeps the sentence it always printed.
    expect(upcomingNote(null)).toBe('Em breve');
  });
});
