import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { downloadRef, episodeFactory as episode, episodeRow } from '../../test/episodeRowHarness';

/**
 * The same input renders the same row, every time.
 *
 * No fake timers: the row is rendered five times with the real clock and the async player read is
 * awaited, then the markup is compared. An oscillation here — a label that flips, a ring that appears
 * only on the second render — is the kind of defect a single-render assertion cannot see.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

const RENDERS = 5;

const imported = (): EpisodeDTO =>
  episode({ status: 'imported', hasFile: true, playback: { state: 'ready', reason: null } });

const download = (): EpisodeDTO => episode({ status: 'downloading', download: downloadRef() });

/** The row's own markup once every async read has settled. */
const settle = async (): Promise<string> => {
  await screen.findByRole('button', { name: 'Assistir E02' });
  const row = document.querySelector('tr');
  return row?.outerHTML ?? '';
};

describe('rendering is deterministic', () => {
  it('five mounts of a row with a file produce one identical markup', async () => {
    const snapshots: string[] = [];
    for (let index = 0; index < RENDERS; index += 1) {
      render(
        episodeRow({
          episode: imported(),
          transfer: { kind: 'settled', percent: null },
        }).element,
      );
      snapshots.push(await settle());
      cleanup();
    }

    expect(new Set(snapshots).size).toBe(1);
    expect(snapshots[0]).toContain('Assistir E02');
    expect(snapshots[0]).toContain('Opções de download de E02');
  });

  it('five mounts of a moving row keep one arc and one number', () => {
    const snapshots: string[] = [];
    const legends: (string | null | undefined)[] = [];
    const percents: number[] = [];
    for (let index = 0; index < RENDERS; index += 1) {
      render(
        episodeRow({
          episode: download(),
          transfer: { kind: 'moving', percent: 37 },
          percent: 37,
        }).element,
      );
      const row = document.querySelector('tr');
      snapshots.push(row?.outerHTML ?? '');
      legends.push(row?.querySelector('.episode-download-pct')?.textContent);
      percents.push(row?.textContent?.match(/%/g)?.length ?? 0);
      cleanup();
    }

    expect(new Set(snapshots).size).toBe(1);
    expect(snapshots[0]).toContain('data-download-progress="37"');
    // One number on the row: the legend inside the control. (The name/tooltip repeat it for AT.)
    expect(new Set(legends)).toEqual(new Set(['37%']));
    expect(new Set(percents)).toEqual(new Set([1]));
  });

  it('re-rendering the same props twice adds and removes nothing', async () => {
    const { rerender } = render(episodeRow({ episode: imported() }).element);
    await settle();
    const first = document.querySelector('tr')?.outerHTML;

    for (let index = 0; index < 3; index += 1) {
      rerender(episodeRow({ episode: imported() }).element);
      await waitFor(() => expect(document.querySelector('tr')?.outerHTML).toBe(first));
    }
  });
});
