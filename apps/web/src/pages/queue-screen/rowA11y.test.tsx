import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO, QueueItemDTO, ReleaseDTO } from '../../api/types';
import { QueueRow } from '../components/QueueRow';
import { EpisodeOptionsModal } from '../components/EpisodeOptionsModal';
import { SwapBanner } from './SwapBanner';
import {
  downloadRef,
  episodeFactory as episode,
  episodeRow,
  queued,
} from '../../test/episodeRowHarness';

/**
 * What assistive technology reads: the role and name of every control, the disabled contract, the
 * dialog's first focus, the live regions and the order a Tab walks the row in.
 *
 * Also pinned here: two controls may never share one accessible name. `/queue` shipped a banner `×`
 * called "Dispensar" beside a row button called "Dispensar S03E09"; a screen reader announced two
 * different actions with the same word, and a voice command had no way to choose.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

vi.mock('../../api/releases', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/releases')>();
  return {
    ...actual,
    fetchEpisodeOptions: vi.fn().mockResolvedValue({
      releases: [
        {
          id: 1,
          seriesId: 7,
          indexer: 'nyaa',
          title: '[SubsPlease] Yagate - 02 (1080p)',
          guid: 'https://nyaa.si/view/1',
          infoHash: null,
          size: 1_000,
          seeders: 5,
          category: 'Anime',
          parsed: {
            resolution: '1080p',
            source: 'WEB',
            codec: 'h265',
            audio: ['jpn'],
            group: 'SubsPlease',
            season: 1,
            episodes: [2],
            isSeasonPack: false,
            isBatch: false,
            version: 1,
            subs: 'ptbr',
            confidence: 1,
          },
          score: 90,
          verdict: 'accepted',
          rejectedReason: null,
          reasons: [],
          file: null,
          fileSize: null,
          publishedAt: null,
          fetchedAt: '2026-11-27T00:00:00.000Z',
        } satisfies ReleaseDTO,
      ],
      searched: false,
    }),
  };
});

vi.mock('../../api/queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/queue')>();
  return {
    ...actual,
    grabRelease: vi.fn().mockResolvedValue({ id: 'aaaaaaaa-1111-2222-3333-444444444444' }),
  };
});

afterEach(cleanup);

const failed = (): EpisodeDTO =>
  episode({
    status: 'failed',
    download: downloadRef({ state: 'failed', phase: 'failed', lastError: 'no_healthy_peers' }),
  });

const buttons = (root: ParentNode): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>('button'));

describe('role and accessible name', () => {
  it('every control on a failed row is a button with a name of its own', () => {
    const { container } = render(episodeRow({ episode: failed() }).element);

    const names = buttons(container).map((button) => button.getAttribute('aria-label') ?? '');
    expect(names).toEqual([
      'Opções de download de E02',
      'Detalhes do download de E02',
      'Por que E02 falhou',
      'Tentar novamente E02',
      'Marcar E02 como assistido',
      'Não monitorar E02',
    ]);
    for (const name of names) expect(name.trim()).not.toBe('');
    expect(
      screen.getByRole('button', { name: 'Por que E02 falhou' }).getAttribute('aria-label'),
    ).toBe('Por que E02 falhou');
  });

  it('the status badge is a control only when there is a download to detail', () => {
    const { container } = render(episodeRow({ episode: failed() }).element);
    expect(
      within(container).getByRole('button', { name: 'Detalhes do download de E02' }),
    ).toBeTruthy();

    cleanup();
    const { container: plain } = render(
      episodeRow({ episode: episode({ status: 'ready' }) }).element,
    );
    expect(within(plain).queryByRole('button', { name: /Detalhes do download/ })).toBeNull();
  });
});

describe('disabled and aria-disabled tell the same story', () => {
  it('lock is native `disabled`; where the kit mirrors it in `aria-disabled`, the mirror agrees', () => {
    const { container } = render(episodeRow({ episode: failed(), busyKey: '1:9' }).element);

    const retry = screen.getByRole('button', { name: 'Tentar novamente E02' });
    const monitor = screen.getByRole('button', { name: 'Não monitorar E02' });
    expect(retry).toHaveProperty('disabled', true);
    expect(monitor).toHaveProperty('disabled', true);

    // `aria-disabled` is a mirror, never a substitute: nothing enabled may claim it, and nothing
    // that claims it may still be pressable.
    for (const control of buttons(container)) {
      if (control.getAttribute('aria-disabled') === 'true') {
        expect(control).toHaveProperty('disabled', true);
      }
    }
  });

  it('the plain download button uses the native attribute and does not fake aria-disabled', () => {
    const { container } = render(
      episodeRow({ episode: episode({ status: 'ready' }), busyKey: '1:9' }).element,
    );
    const download = container.querySelector<HTMLButtonElement>('.episode-download');

    expect(download?.disabled).toBe(true);
    expect(download?.hasAttribute('aria-disabled')).toBe(false);
  });
});

describe('the dialog takes the focus and gives it back', () => {
  it('lands on the close: closing is the only action the dialog has', async () => {
    render(episodeRow({ episode: failed() }).element);
    fireEvent.click(screen.getByRole('button', { name: 'Por que E02 falhou' }));

    const dialog = await screen.findByRole('dialog', { name: 'Falha em E02' });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Fechar' })),
    );
    expect(within(dialog).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  });
});

describe('live regions', () => {
  it('the status cell is a polite live region that survives the change it announces', () => {
    const { rerender } = render(episodeRow({ episode: episode({ status: 'ready' }) }).element);
    const region = document.querySelector('[data-cell="status"] [aria-live="polite"]');
    expect(region).not.toBeNull();
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.textContent).toContain('Pronto para baixar');

    rerender(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef({ phase: 'queued' }) }),
        transfer: queued(),
      }).element,
    );

    // Same node, new text: a region that remounts never announces anything.
    expect(document.querySelector('[data-cell="status"] [aria-live="polite"]')).toBe(region);
    expect(region?.textContent).toContain('Fila de download');
    expect(region?.textContent).not.toContain('Pronto para baixar');
  });

  it('a toast is announced too', async () => {
    render(
      <ToastProvider>
        <EpisodeOptionsModal
          open
          seriesId={7}
          season={1}
          episode={2}
          label="E02"
          onClose={() => undefined}
          onGrabbed={() => undefined}
        />
      </ToastProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Baixar \[SubsPlease\]/ }));

    const toast = await waitFor(() => {
      const node = document.querySelector('.ui-toast');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(toast.closest('[aria-live]')).not.toBeNull();
    expect(toast.textContent).toContain('Download na fila');
  });
});

describe('the tab order inside the row', () => {
  it('reads the player first, then the picker, then the three episode controls', async () => {
    const { container } = render(
      episodeRow({
        episode: episode({
          status: 'imported',
          hasFile: true,
          playback: { state: 'ready', reason: null },
        }),
      }).element,
    );
    await screen.findByRole('button', { name: 'Assistir E02' });

    const order = buttons(container).map((button) => button.getAttribute('aria-label'));
    expect(order).toEqual([
      'Opções de download de E02',
      'Detalhes do download de E02',
      'Assistir E02',
      'Marcar E02 como assistido',
      'Não monitorar E02',
      'Excluir o arquivo de E02 de Yagate Kimi ni Naru',
    ]);
  });
});

describe('the swap banner beside a failed row', () => {
  const item = (): QueueItemDTO => ({
    id: '11111111-2222-3333-4444-555555555555',
    seriesId: 7,
    releaseId: 42,
    season: 4,
    episodes: [8],
    state: 'failed',
    attempts: 1,
    lastError: 'no_healthy_peers',
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T01:00:00.000Z',
    series: { id: 7, title: 'Yagate Kimi ni Naru' },
    source: null,
    timeline: [],
    files: [],
    removedEpisodes: [],
    translation: null,
    prepareError: null,
    downloadRemovedAt: null,
    pausedAt: null,
    queuePriority: 0,
    jumpedAt: null,
    chainId: '11111111-2222-3333-4444-555555555555',
    swap: null,
    phase: 'failed',
  });

  it('the banner closes and the row dismisses, under two different names', () => {
    const onBannerDismiss = vi.fn();
    const onRowDismiss = vi.fn();
    render(
      <>
        <SwapBanner
          text="1 download trocou de torrent nas últimas 24 h"
          onDismiss={onBannerDismiss}
          onHistory={vi.fn()}
        />
        <QueueRow item={item()} onRetry={vi.fn()} onCancel={vi.fn()} onDismiss={onRowDismiss} />
      </>,
    );

    expect(screen.getByRole('button', { name: 'Dispensar S04E08' })).toBeTruthy();
    const close = screen.getByRole('button', { name: 'Fechar aviso' });
    // No control answers to the bare word the row button used to share.
    expect(screen.queryByRole('button', { name: 'Dispensar' })).toBeNull();

    fireEvent.click(close);
    expect(onBannerDismiss).toHaveBeenCalledTimes(1);
    expect(onRowDismiss).not.toHaveBeenCalled();
  });
});
