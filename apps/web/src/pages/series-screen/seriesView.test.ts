import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { seriesFixture } from '../../../test/seriesFixtures';
import { seriesPageView } from './seriesView';

/**
 * Which of the four pre-series layouts wins, in the order the screen decides it (T7.3).
 *
 * The order is the behaviour: a first read in flight is a skeleton even while the id is valid, a
 * reload that fails keeps the series already on screen, and a series that is gone is only "not
 * found" once there is no error to explain it.
 */
const failure = new ApiError(500, 'internal_error', 'O servidor falhou');
const series = seriesFixture();

describe('seriesPageView', () => {
  it('rejects an id that is not a positive integer before anything else', () => {
    expect(seriesPageView(false, true, failure, series)).toEqual({ kind: 'invalid' });
  });

  it('shows the skeleton only for the first read', () => {
    expect(seriesPageView(true, true, null, null)).toEqual({ kind: 'loading' });
  });

  it('shows the error only when there is nothing on screen', () => {
    expect(seriesPageView(true, false, failure, null)).toEqual({ kind: 'error', error: failure });
    // A reload that failed while the series is painted keeps the series.
    expect(seriesPageView(true, false, failure, series)).toEqual({ kind: 'ready', series });
  });

  it('is missing when the read landed with no series and no error', () => {
    expect(seriesPageView(true, false, null, null)).toEqual({ kind: 'missing' });
  });

  it('is ready once there is a series to draw', () => {
    expect(seriesPageView(true, true, null, series)).toEqual({ kind: 'ready', series });
  });
});
