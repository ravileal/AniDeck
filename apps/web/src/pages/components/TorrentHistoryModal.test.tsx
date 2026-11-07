import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queueSwapWhen } from '../../api/queueSwap';
import { TorrentHistoryModal } from './TorrentHistoryModal';
import type { TorrentHistoryTarget } from './TorrentHistoryModal';

/**
 * T28.4 acceptance for the chain modal: the torrents are listed in the order they were consulted,
 * the dropped one carries the reason and the probe facts, the last one is marked as current, an
 * unreadable response offers a retry, and Esc closes without mutating anything.
 */

const TARGET: TorrentHistoryTarget = {
  queueItemId: 'row-1',
  seriesTitle: 'Yagate Kimi ni Naru',
  season: 1,
  episodes: [3],
};

const OLD_TITLE = '[SubsPlease] Yagate Kimi ni Naru - 03 (1080p) [ABCD1234].mkv';
const NEW_TITLE = '[Erai-raws] Yagate Kimi ni Naru - 03 (1080p) [WXYZ9876].mkv';
const OLD_HASH = '0123456789abcdef0123456789abcdef01234567';
const NEW_HASH = 'fedcba9876543210fedcba9876543210fedcba98';

const history = (): Record<string, unknown> => ({
  chainId: 'chain-1',
  items: [
    {
      id: 'torrent-1',
      state: 'swapped',
      infoHash: OLD_HASH,
      title: OLD_TITLE,
      indexer: 'nyaa',
      season: 1,
      episodes: [3],
      swapIndex: 0,
      swapReason: 'no_peers',
      createdAt: '2026-10-31T18:01:00.000Z',
      updatedAt: '2026-10-31T18:10:00.000Z',
      health: {
        verdict: 'no_peers',
        checkedAt: '2026-10-31T18:09:00.000Z',
        peersConnected: 0,
        reason: '0 peers connected, incomplete, idle 812s, tracker announced 3 seeds',
      },
    },
    {
      id: 'torrent-2',
      state: 'downloading',
      infoHash: NEW_HASH,
      title: NEW_TITLE,
      indexer: 'nyaa',
      season: 1,
      episodes: [3],
      swapIndex: 1,
      swapReason: null,
      createdAt: '2026-10-31T18:10:00.000Z',
      updatedAt: '2026-10-31T18:20:00.000Z',
      health: null,
    },
  ],
  swaps: [
    {
      id: 'swap-1',
      at: '2026-10-31T18:10:00.000Z',
      reason: 'no_peers',
      from: { downloadId: 'torrent-1', infoHash: OLD_HASH, title: OLD_TITLE, indexer: 'nyaa' },
      to: { downloadId: 'torrent-2', infoHash: NEW_HASH, title: NEW_TITLE, indexer: 'nyaa' },
      details: { verdict: 'no_peers', peersConnected: 0, ageSeconds: 540 },
    },
  ],
});

interface FakeResponseInit {
  status?: number;
  body?: unknown;
}

const jsonResponse = ({ status = 200, body }: FakeResponseInit = {}): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

const stubApi = (
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TorrentHistoryModal (T28.4)', () => {
  it('lists the chain oldest first with ordinal, reason and probe facts', async () => {
    stubApi(() => jsonResponse({ body: history() }));

    render(<TorrentHistoryModal target={TARGET} onClose={vi.fn()} />);

    const oldTitle = await screen.findByText(OLD_TITLE);
    const newTitle = screen.getByText(NEW_TITLE);

    // Oldest first: the dropped torrent precedes the one downloading now.
    expect(
      oldTitle.compareDocumentPosition(newTitle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();

    // Series header, season/episodes, and no internal chain id.
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(screen.getByText('S01E03')).toBeTruthy();
    expect(screen.queryByText('chain-1')).toBeNull();

    // The dropped torrent carries the reason and the probe numbers.
    expect(screen.getByText('sem peers')).toBeTruthy();
    expect(screen.getByText('0 peers · 9 min parado')).toBeTruthy();
    // Tracker seeds only exist in the probe's own sentence, printed verbatim.
    expect(
      screen.getByText('0 peers connected, incomplete, idle 812s, tracker announced 3 seeds'),
    ).toBeTruthy();

    // Short infohash, indexer and start time.
    expect(screen.getByText(OLD_HASH.slice(0, 8))).toBeTruthy();
    expect(screen.getByText(NEW_HASH.slice(0, 8))).toBeTruthy();
    expect(screen.getByText(`começou ${queueSwapWhen('2026-10-31T18:01:00.000Z')}`)).toBeTruthy();
    expect(screen.getAllByText('Nyaa')).toHaveLength(2);

    // The last torrent of the chain is the current one.
    const current = screen.getByText('atual');
    expect(
      newTitle.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText('Trocado')).toBeTruthy();
    expect(screen.getByText('Baixando')).toBeTruthy();
  });

  it('offers a retry when the history cannot be read', async () => {
    let calls = 0;
    stubApi(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ status: 500, body: { error: 'internal_error', message: 'boom' } })
        : jsonResponse({ body: history() });
    });

    render(<TorrentHistoryModal target={TARGET} onClose={vi.fn()} />);

    expect(await screen.findByText('Não foi possível carregar o histórico')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByText(OLD_TITLE)).toBeTruthy();
    expect(calls).toBe(2);
  });

  it('renders the empty state when the chain has no torrents', async () => {
    stubApi(() => jsonResponse({ body: { chainId: 'chain-1', items: [], swaps: [] } }));

    render(<TorrentHistoryModal target={TARGET} onClose={vi.fn()} />);

    expect(await screen.findByText('Nenhum torrent no histórico')).toBeTruthy();
  });

  it('closes on Esc', async () => {
    stubApi(() => jsonResponse({ body: history() }));
    const onClose = vi.fn();

    render(<TorrentHistoryModal target={TARGET} onClose={onClose} />);
    await screen.findByText(OLD_TITLE);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
