import { readFileSync } from 'node:fs';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO, QueueItemDTO, SeriesDetailDTO } from '../../api/types';
import { buildProgressFor, buildTransferFor } from '../series-screen/rows';
import { rowKey } from '../series-screen/rows';
import { episodeRow } from '../../test/episodeRowHarness';

/**
 * The recorded contract: the api's own answer for one series and its queue, played through the page's
 * real mapping and rendered as rows.
 *
 * The two payloads are verbatim captures (`src/test/fixtures/`, provenance in its README): thirteen
 * episodes of Tokyo Revengers season 4 and the three failed queue rows that cover episodes 6–8. The
 * join is the screen's (`buildTransferFor`/`buildProgressFor`), so a change in how the page reads the
 * DTO shows up here as a row that no longer matches the data the api sent.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

const fixture = <T,>(name: string): T =>
  JSON.parse(readFileSync(`${process.cwd()}/src/test/fixtures/${name}`, 'utf8')) as T;

const EPISODES = fixture<EpisodeDTO[]>('episodes.json');
const QUEUE = fixture<QueueItemDTO[]>('queue.json');

/** The capture's own series: id and season are what the join keys on. */
const SERIES = { id: 2, season: 4, titleRomaji: 'Tokyo Revengers: Santen Sensou-hen' };
const SERIES_DTO = SERIES as unknown as SeriesDetailDTO;
const TITLE = 'Tokyo Revengers: Santen Sensou-hen';

const renderEpisode = (number: number): ReturnType<typeof within> => {
  const episode = EPISODES.find((entry) => entry.number === number);
  if (episode === undefined) throw new Error(`the capture has no episode ${number}`);
  const transferMap = buildTransferFor(SERIES_DTO, EPISODES, QUEUE, new Map(), true);
  const percentMap = buildProgressFor(SERIES_DTO, EPISODES, QUEUE, new Map(), true);
  const { container } = render(
    episodeRow({
      episode,
      transfer: transferMap.get(rowKey(episode)) ?? null,
      percent: percentMap.get(rowKey(episode)) ?? null,
      seriesTitle: TITLE,
    }).element,
  );
  const row = container.querySelector('tr');
  if (row === null) throw new Error('the row did not render');
  return within(row);
};

describe('the capture played through the page mapping', () => {
  it('is the recorded payload, not a reshaped copy', () => {
    expect(EPISODES).toHaveLength(13);
    expect(EPISODES.map((entry) => entry.number)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    expect(QUEUE.map((entry) => entry.episodes[0])).toEqual([8, 7, 6]);
    // Nothing in this capture is in flight: the join has no transfer verdict to give, and the rows
    // must not paint a share from the state alone.
    expect(buildTransferFor(SERIES_DTO, EPISODES, QUEUE, new Map(), true).size).toBe(0);
  });

  it('E01 — an imported file with a player, and no queue tag despite a queued covering row', async () => {
    const row = renderEpisode(1);

    expect(row.getByText('Baixado')).toBeTruthy();
    expect(await row.findByRole('button', { name: 'Assistir E01' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Opções de download de E01' })).toBeTruthy();
    expect(row.queryByText('Fila de download')).toBeNull();
    expect(row.queryByRole('button', { name: /% baixado/ })).toBeNull();
  });

  it('E06–E08 — the three failed queue rows become three failed episode rows', () => {
    for (const number of [6, 7, 8]) {
      const row = renderEpisode(number);
      const code = `E0${number}`;
      expect(row.getByText('Falhou')).toBeTruthy();
      expect(row.getByRole('button', { name: `Por que ${code} falhou` })).toBeTruthy();
      expect(row.getByRole('button', { name: `Tentar novamente ${code}` })).toBeTruthy();
      expect(row.queryByRole('button', { name: `Assistir ${code}` })).toBeNull();
      cleanup();
    }
  });

  it('E09 — aired and ready is a download to make', () => {
    const row = renderEpisode(9);

    expect(row.getByText('Pronto para baixar')).toBeTruthy();
    expect(row.getByRole('button', { name: 'Baixar E09' })).toBeTruthy();
  });

  it('E10–E13 — not aired yet: the calendar’s word with its date, no download', () => {
    for (const number of [10, 11, 12, 13]) {
      const row = renderEpisode(number);
      expect(row.getByText('Lançamento futuro')).toBeTruthy();
      expect(row.queryByRole('button', { name: `Baixar E${number}` })).toBeNull();
      cleanup();
    }
  });

  it('no row of the capture invents a share: the queue carries no client sample', () => {
    for (const entry of EPISODES) {
      const row = renderEpisode(entry.number);
      expect(row.queryByRole('button', { name: /% baixado/ })).toBeNull();
      expect(row.queryByText(/Preparando o download/)).toBeNull();
      cleanup();
    }
    // The three failed rows are the only ones the queue covers; the rest have no download at all.
    expect(QUEUE.every((entry) => entry.state === 'failed')).toBe(true);
  });

  it('the screen never quotes a field name from the payload', () => {
    const row = renderEpisode(6);
    const text = row.getByText('Falhou').closest('tr')?.textContent ?? '';

    for (const field of ['info_hash', 'infoHash', 'phase', 'published', 'no_healthy_peers']) {
      expect(text).not.toContain(field);
    }
    // The failure reason is the api's token; the row explains it in PT-BR through the modal instead.
    expect(screen.queryByText('no_healthy_peers')).toBeNull();
  });
});
