import { describe, expect, it } from 'vitest';
import { seriesFixture } from '../../../test/seriesFixtures';
import { flagPatch, withSeriesFlag } from './seriesFlags';

/**
 * The body and the local paint of a header switch (T9.14).
 *
 * The `PATCH` must carry exactly the field the user flipped: sending both flags would rewrite the
 * other switch with a value the press never mentioned.
 */
describe('series flags', () => {
  it('patches one field at a time', () => {
    expect(flagPatch('monitored', false)).toEqual({ monitored: false });
    expect(flagPatch('autoDownload', true)).toEqual({ autoDownload: true });
    expect(Object.keys(flagPatch('monitored', true))).toHaveLength(1);
  });

  it('paints one field and keeps the rest of the series', () => {
    const series = seriesFixture();
    const next = withSeriesFlag(series, 'autoDownload', false);
    expect(next.autoDownload).toBe(false);
    expect(next.monitored).toBe(true);
    expect(next.titleRomaji).toBe(series.titleRomaji);
    // The rollback reads the same way, with the value the screen started from.
    expect(withSeriesFlag(next, 'autoDownload', true).autoDownload).toBe(true);
  });

  it('never mutates the series it was given', () => {
    const series = seriesFixture({ monitored: true });
    withSeriesFlag(series, 'monitored', false);
    expect(series.monitored).toBe(true);
  });
});
