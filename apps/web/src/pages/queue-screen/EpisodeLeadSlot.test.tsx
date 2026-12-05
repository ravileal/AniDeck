import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { deriveEpisodeActionsState } from './episodeActions';
import { EpisodeLeadSlot } from './EpisodeLeadSlot';

/**
 * The wiring the user missed (T85): the modal's `Tentar novamente` **is** the row's retry.
 *
 * These specs render the real slot and drive it like the page does — the retry is the row's handler,
 * the dialog closes on the press, and when the fresh read still says `failed` the dialog returns
 * carrying the new api reason. A press must not become two requests, and neither attempt leaves a
 * toast behind: the row's handler owns whatever feedback the api failure earns.
 */

vi.mock('../../api/playback', () => ({
  getPlayback: vi.fn().mockResolvedValue({ enabled: false, reason: null }),
}));

const failedDownload = (lastError: string | null): NonNullable<EpisodeDTO['download']> => ({
  queueItemId: 'queue-1',
  state: 'failed',
  infoHash: null,
  phase: 'failed',
  prepareError: null,
  lastError,
  jumpedAt: null,
});

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 21,
  seriesId: 3,
  season: 1,
  number: 4,
  title: null,
  airDate: '2026-06-03T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  status: 'failed',
  aired: true,
  download: failedDownload('no_healthy_peers'),
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  playback: { state: 'no_file', reason: null },
  ...overrides,
});

/** The page's arrangement: the DTO is the read, and a new read is a new object. */
let land: ((next: EpisodeDTO) => void) | null = null;

function SlotHarness({
  initial,
  onRetry,
}: {
  initial: EpisodeDTO;
  onRetry: (row: EpisodeDTO) => void;
}): ReactElement {
  const [current, setCurrent] = useState(initial);
  land = setCurrent;
  const state = deriveEpisodeActionsState({
    episode: current,
    code: 'S01E04',
    seriesTitle: 'Yagate Kimi ni Naru',
    finished: false,
    disabled: false,
    busy: false,
    removing: false,
    removed: false,
    armed: false,
    transfer: null,
  });
  return <EpisodeLeadSlot state={state} onRetry={onRetry} />;
}

const renderSlot = (initial: EpisodeDTO, onRetry: (row: EpisodeDTO) => void): void => {
  render(
    <ToastProvider>
      <SlotHarness initial={initial} onRetry={onRetry} />
    </ToastProvider>,
  );
};

const openModal = (): HTMLElement => {
  fireEvent.click(screen.getByRole('button', { name: 'Por que S01E04 falhou' }));
  return screen.getByRole('dialog', { name: 'Falha em S01E04' });
};

afterEach(() => {
  cleanup();
  land = null;
});

describe('the failure modal inside the row', () => {
  it('runs the row retry once, closes at once and does not leave a toast', () => {
    const retries: EpisodeDTO[] = [];
    const first = episode();
    renderSlot(first, (row) => retries.push(row));

    const dialog = openModal();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tentar novamente' }));

    expect(retries).toHaveLength(1);
    expect(retries[0]).toBe(first);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.ui-toast')).toBeNull();
  });

  it('reopens on the fresh read with the new api reason, never the one it closed with', async () => {
    const retries: EpisodeDTO[] = [];
    renderSlot(episode(), (row) => retries.push(row));

    const dialog = openModal();
    expect(within(dialog).getByText(/Nenhum par saudável/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tentar novamente' }));

    act(() => {
      land?.(episode({ download: failedDownload('permission_denied') }));
    });

    const reopened = await screen.findByRole('dialog', { name: 'Falha em S01E04' });
    expect(
      within(reopened).getByText(
        'O tracker não tem permissão para escrever no diretório de download.',
      ),
    ).toBeTruthy();
    expect(reopened.textContent).not.toContain('Nenhum par saudável');
    expect(document.querySelector('[data-failure-modal]')?.getAttribute('data-failure-code')).toBe(
      'permission_denied',
    );
    expect(retries).toHaveLength(1);
    expect(document.querySelector('.ui-toast')).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(reopened).getByRole('button', { name: 'Tentar novamente' }),
      ),
    );
  });

  it('leaves the row to its ordinary preparation when the retry recovered it', async () => {
    renderSlot(episode(), () => undefined);

    const dialog = openModal();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tentar novamente' }));

    act(() => {
      land?.(
        episode({
          status: 'downloading',
          download: {
            ...failedDownload(null),
            state: 'downloading',
            phase: 'preparing',
          },
        }),
      );
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Por que S01E04 falhou' })).toBeNull();
  });
});
