import { cleanup, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO, QueuePhase } from '../../api/types';
import {
  absent,
  downloadRef,
  episodeFactory as episode,
  episodeRow,
  undetermined,
} from '../../test/episodeRowHarness';

/**
 * Payloads that are technically legal but say less than the screen wants: an api that predates a
 * field, a phase the client never learned, a hub that could not answer, a date nobody has.
 *
 * The rule under test is the row's honesty: when it cannot know something it says the honest half
 * ("Sem confirmação…", "Não está baixando…", "Lançamento sem data") and never borrows a neighbouring
 * state's word — no "Preparando" without a phase, no "Pronto" for a file it did not see.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

const renderRow = (
  target: EpisodeDTO,
  transfer: Parameters<typeof episodeRow>[0]['transfer'] = null,
) => {
  const { container } = render(episodeRow({ episode: target, transfer }).element);
  const row = container.querySelector('tr');
  if (row === null) throw new Error('the row did not render');
  return { row, view: within(row) };
};

describe('a download the api describes less than today', () => {
  it('no download at all: the state word stands, nothing pretends a torrent exists', () => {
    const { view } = renderRow(episode({ status: 'ready', download: null }));

    expect(view.getByText('Pronto para baixar')).toBeTruthy();
    expect(view.queryByRole('button', { name: /Detalhes do download/ })).toBeNull();
    expect(view.queryByText(/Fila de download|Preparando|Player não aceitou/)).toBeNull();
  });

  it('the phase is absent (api predating T71): no preparation word is invented', () => {
    const target = episode({
      status: 'downloading',
      download: { ...downloadRef(), phase: undefined as unknown as QueuePhase },
    });
    const { view } = renderRow(target);

    expect(view.queryByText('Preparando o download')).toBeNull();
    expect(view.queryByText('Player não aceitou')).toBeNull();
  });

  it('a preparation error with no `failed` phase is still not the player’s failure', () => {
    const target = episode({
      status: 'failed',
      download: downloadRef({ phase: 'cancelled', prepareError: 'player_refused' }),
    });
    const { view } = renderRow(target);

    expect(view.getByText('Falhou')).toBeTruthy();
    expect(view.queryByText('Player não aceitou')).toBeNull();
    // The row failed for a download reason, so the info control explains the download, not the player.
    expect(view.getByRole('button', { name: 'Por que E02 falhou' })).toBeTruthy();
  });

  it('an episode stored without `playback` still plays a file it has', async () => {
    const target = episode({
      status: 'imported',
      hasFile: true,
      playback: undefined,
    });
    const { view } = renderRow(target);

    expect(view.getByText('Baixado')).toBeTruthy();
    expect(await view.findByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
  });
});

describe('an unexpected state', () => {
  it('a torrent the client does not hold is said, never "Baixando"', () => {
    const target = episode({
      status: 'downloading',
      download: downloadRef({ phase: 'downloading' }),
    });
    const { view } = renderRow(target, absent());

    expect(view.getByText('Não está baixando · o torrent não está no cliente')).toBeTruthy();
    expect(view.queryByText('Baixando')).toBeNull();
    expect(view.queryByRole('button', { name: /% baixado/ })).toBeNull();
  });

  it('a hub that could not answer says it could not, instead of guessing', () => {
    const target = episode({
      status: 'downloading',
      download: downloadRef({ phase: 'downloading' }),
    });
    const { view } = renderRow(target, undetermined());

    expect(view.getByText('Sem confirmação do cliente de download')).toBeTruthy();
    expect(view.queryByText('Baixando')).toBeNull();
    expect(view.queryByText('Fila de download')).toBeNull();
  });

  it('no sample and no phase is no arc and no invented share', () => {
    const target = episode({
      status: 'downloading',
      download: { ...downloadRef(), phase: undefined as unknown as QueuePhase },
    });
    const { row, view } = renderRow(target);

    // No page passes a downloading row without a verdict; a spec that does is asking "with nothing
    // to read, what does the row claim?" — the api's own status word, and never a number.
    expect(row.querySelector('[data-download-progress]')).toBeNull();
    expect(view.queryByText(/%/)).toBeNull();
    expect(view.getByText('Baixando')).toBeTruthy();
  });
});

describe('a date nobody has', () => {
  it('a future row without a date says "sem data", not "Lançamento futuro"', () => {
    const { view } = renderRow(episode({ status: 'upcoming', aired: false, airDate: null }));

    expect(view.getByText('Lançamento sem data')).toBeTruthy();
    expect(view.queryByText('Lançamento futuro')).toBeNull();
    expect(view.queryByRole('button', { name: 'Baixar E02' })).toBeNull();
  });
});
