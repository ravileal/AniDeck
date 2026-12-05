import { describe, expect, it, vi } from 'vitest';
import { PROGRESS_FLOOR_SECONDS, reportProgress } from './progressReport';

/**
 * The client half of the progress floor (lane `player-progress`, A5): the player asks for a report
 * on pause and on pagehide, so a three-second peek used to write a position the viewer never
 * reached. The api now refuses to store it; the writer also refuses to send it, so a short session
 * costs no request and the two rules cannot drift on the 10 s boundary.
 */

const target = { episodeId: 19, token: 'sekret', origin: 'http://tracker.local:8481' };

const response = (ok = true): Response => ({ ok }) as unknown as Response;

describe('reportProgress — the 10 s floor', () => {
  it('sends nothing for a position at or below the floor', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(response()));

    for (const position of [0, 5, PROGRESS_FLOOR_SECONDS]) {
      expect(await reportProgress(target, { position, duration: 1440 }, { fetchImpl })).toBe(false);
    }

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('posts the first position past the floor, including a seek', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(response()));
    const report = { position: PROGRESS_FLOOR_SECONDS + 1, duration: 1440 };

    expect(await reportProgress(target, report, { fetchImpl })).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://tracker.local:8481/api/v1/episodes/19/progress',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ positionSeconds: 11, durationSeconds: 1440 }),
      }),
    );

    // A seek is the position that matters, not the wall clock: 600 s is sent the same way.
    await reportProgress(target, { position: 600, duration: 1440 }, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('rejects a non-finite report before it reaches the floor check', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(response()));

    expect(
      await reportProgress(target, { position: Number.NaN, duration: 1440 }, { fetchImpl }),
    ).toBe(false);
    expect(
      await reportProgress(
        target,
        { position: 600, duration: Number.POSITIVE_INFINITY },
        { fetchImpl },
      ),
    ).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
