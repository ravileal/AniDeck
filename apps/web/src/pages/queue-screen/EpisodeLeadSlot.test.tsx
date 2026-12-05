import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { deriveEpisodeActionsState } from './episodeActions';
import { EpisodeLeadSlot } from './EpisodeLeadSlot';

/**
 * The failure dialog inside the row (T85, card order §3): it explains, and the row does the retry.
 *
 * These specs render the real slot and drive it like the page does. The dialog must show the api's
 * reason, take the focus on its close and never become a second retry; the row's own
 * `Tentar novamente` is the only attempt, and a fresh read that still failed updates the open
 * dialog with the new reason.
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

function SlotHarness({ initial }: { initial: EpisodeDTO }): ReactElement {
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
    armed: false,
    transfer: null,
  });
  return <EpisodeLeadSlot state={state} />;
}

const renderSlot = (initial: EpisodeDTO): void => {
  render(
    <ToastProvider>
      <SlotHarness initial={initial} />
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

describe('the failure dialog inside the row', () => {
  it('explains the reason, focuses the close and has no retry of its own', async () => {
    renderSlot(episode());

    const dialog = openModal();
    expect(within(dialog).getByText(/Nenhum par saudável/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    const close = within(dialog).getByRole('button', { name: 'Fechar' });
    await waitFor(() => expect(document.activeElement).toBe(close));

    fireEvent.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The dialog wrote nothing: the row's own retry is the only attempt.
    expect(screen.getByRole('button', { name: 'Por que S01E04 falhou' })).toBeTruthy();
  });

  it('updates the open dialog with the fresh api reason, never the one it opened with', async () => {
    renderSlot(episode());

    const dialog = openModal();
    expect(within(dialog).getByText(/Nenhum par saudável/)).toBeTruthy();

    act(() => {
      land?.(episode({ download: failedDownload('permission_denied') }));
    });

    const updated = await screen.findByRole('dialog', { name: 'Falha em S01E04' });
    expect(
      within(updated).getByText(
        'O tracker não tem permissão para escrever no diretório de download.',
      ),
    ).toBeTruthy();
    expect(updated.textContent).not.toContain('Nenhum par saudável');
    expect(document.querySelector('[data-failure-modal]')?.getAttribute('data-failure-code')).toBe(
      'permission_denied',
    );
    expect(within(updated).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(document.querySelector('.ui-toast')).toBeNull();
  });

  it('leaves the row to its ordinary preparation when a fresh read recovered it', async () => {
    renderSlot(episode());

    openModal();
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
