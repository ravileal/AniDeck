import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EpisodeDTO,
  EpisodeDownloadRefDTO,
  QueueItemDTO,
  SeriesDetailDTO,
  TorrentProgressDTO,
} from '../api/types';
import { PREPARING_MAX_MS } from './components/usePreparingWindow';
import { REMOVAL_NOTICE_MS } from '../components/undo';
import {
  episodeFixture as episode,
  queueRowFixture as queueRow,
  seriesFixture as series,
  torrentSampleFixture as sample,
} from '../../test/seriesFixtures';
import { SeriesPage } from './SeriesPage';

/**
 * The episode row's **transitions**, lamp by lamp: only the passage between two states.
 *
 * The matrix (`queue-screen/episodeRowMatrix.test.tsx`) proves one state at a time; a green matrix
 * says nothing about the step between two of them, and that is exactly how `state=published` +
 * `phase=downloading` printed "Fila de download" with no arc. Every case here mounts the real
 * screen, renders state X, presses the row's own control (or takes the api's frame when the edge has
 * no verb), **holds the answer pending** and asserts what may exist in the middle, then releases it
 * and asserts what enters, what leaves and what may never have appeared in any of the three phases
 * (`docs/ui-testing.md`).
 *
 * Two edges are driven by the api and not by a click: a download finishing (`baixando → importado`)
 * and a torrent dying (`baixando → falhou`). Neither has a user verb — the only verb on those rows
 * leads somewhere else — so the middle phase is the api's own frame plus the row's next read of the
 * season, which is the only thing that paints the file's truth. The read is asked by the row's
 * monitor control: the smallest real press that makes the screen read the season again.
 *
 * The transport is mocked at `fetch` and the queue feed is a fake `EventSource`, so the screen under
 * test is the shipped one, with its own hooks, timers and fixtures.
 */

/* The player library is a recorder here: edge six is about the border, not about decoding video. */
vi.mock('../player/playerMount', () => import('../test/fakePlayer'));

const SERIES_ID = 7;
const QUEUE_ID = 'q-2';
const EPISODE_ID = 202;
const HASH = 'abcdef0123456789';
const TS = '2026-12-05T12:00:00.000Z';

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

type StreamListener = (event: Event) => void;

/** jsdom has no `EventSource`; the spec owns the transport and emits the api's two row frames. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, StreamListener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: StreamListener): void {
    const current = this.listeners.get(name) ?? [];
    this.listeners.set(name, [...current, listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(name: string, data: unknown): void {
    const event = { data: JSON.stringify(data) } as MessageEvent<string>;
    for (const listener of this.listeners.get(name) ?? []) listener(event as unknown as Event);
  }
}

/** A request the test keeps pending: the middle phase exists only because this never resolves. */
interface Gate {
  promise: Promise<void>;
  release: () => void;
}

const gate = (): Gate => {
  let release = (): void => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

interface Stage {
  /** The season read's answer; a transition mutates it the way the api would. */
  detail: SeriesDetailDTO;
  /** The queue feed's rows. */
  queue: QueueItemDTO[];
  /** The client's live samples, keyed by infohash at the end of the list. */
  samples: TorrentProgressDTO[];
  /** Episodes the playback route would answer `enabled:true` for. */
  playable: Set<number>;
}

interface Calls {
  reads: number;
  jump: number;
  retry: number;
  deletes: number;
  patches: number;
}

/** The covering row as the episode payload names it: identity, phase and the two failure notes. */
const downloadRef = (overrides: Partial<EpisodeDownloadRefDTO> = {}): EpisodeDownloadRefDTO => ({
  queueItemId: QUEUE_ID,
  state: 'downloading',
  infoHash: HASH,
  phase: 'downloading',
  prepareError: null,
  lastError: null,
  jumpedAt: null,
  ...overrides,
});

/** The one row every case drives: E02, overridable per edge. */
const detailWith = (row: EpisodeDTO, overrides: Partial<SeriesDetailDTO> = {}): SeriesDetailDTO =>
  series({ episodes: [row], ...overrides });

const rowE02 = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO =>
  episode({ id: EPISODE_ID, number: 2, ...overrides });

const playbackBody = (enabled: boolean): Record<string, unknown> => ({
  enabled,
  mode: enabled ? 'live' : 'none',
  hash: enabled ? HASH : null,
  file_index: enabled ? 0 : null,
  title: 'E02',
  hls_url: enabled ? `http://player.local:8498/hls/${HASH}/0/index.m3u8` : null,
  subtitle: { state: 'none', source: 'none', translated: false, track: null },
  playerUrl: 'http://player.local:8498/',
  playerBaseUrl: 'http://player.local:8498',
  playerToken: '',
  ...(enabled ? {} : { reason: 'no_file' }),
});

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

const afterEachHook = (): void => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
};

afterEach(afterEachHook);

const renderPage = (): void => {
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/series/7']}>
        <Routes>
          <Route path="/series/:id" element={<SeriesPage />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
};

/** The one episode row on screen: the second `row`, after the table's header. */
const rowOf = (table: HTMLElement): HTMLElement => {
  const row = within(table).getAllByRole('row')[1];
  if (row === undefined) throw new Error('the table has no episode row');
  return row;
};

/** The download control that carries an arc, or `null` when the row has no share to paint. */
const ringOf = (row: HTMLElement): HTMLElement | null =>
  row.querySelector<HTMLElement>('.episode-download[data-download-progress]');

const expectRing = (row: HTMLElement, share: number): void => {
  const ring = ringOf(row);
  expect(ring).not.toBeNull();
  if (ring === null) return;
  expect(ring.getAttribute('data-download-progress')).toBe(String(share));
  expect(ring.style.getPropertyValue('--episode-progress')).toBe(String(share));
  // The legend is the number and nothing else (T85).
  expect(ring.textContent).toBe(`${share}%`);
  expect(ring.getAttribute('aria-label')).toBe(`Opções de download de E02, ${share}% baixado`);
};

/** No arc, no share in any accessible name, and no percentage printed anywhere in the row. */
const expectNoRing = (row: HTMLElement): void => {
  expect(row.querySelector('.episode-download[data-download-progress]')).toBeNull();
  expect(within(row).queryByRole('button', { name: /% baixado/ })).toBeNull();
  expect(row.textContent ?? '').not.toMatch(/\d+\s?%/);
};

/** The word the notice must never print: the file does not come back, so nothing may offer it. */
const expectNoUndo = (): void => {
  expect((document.body.textContent ?? '').toLowerCase()).not.toMatch(/desfazer|restaurar/);
  expect(screen.queryByRole('button', { name: /desfazer|restaurar/i })).toBeNull();
};

/** The status cell's own sentence: the badge plus the resume line, and nothing else. */
const statusOf = (row: HTMLElement): HTMLElement | null =>
  row.querySelector<HTMLElement>('[data-episode-status]');

const statusText = (row: HTMLElement): string => (statusOf(row)?.textContent ?? '').trim();

/**
 * What a transition may NOT print: the supporting legends (the badge's word, the queue hint, the
 * awaiting sentence and the count). The middle of an edge shows the verb or the ring, never a
 * sentence about a state the row is leaving.
 */
const expectNoSupportLegends = (row: HTMLElement): void => {
  expect(statusText(row)).toBe('');
  for (const forbidden of [
    /Fila de download/,
    /Baixando/,
    /Baixado/,
    /Falhou/,
    /aguardando/i,
    /Faltam/,
    /^\d+ de \d+$/,
    /Retentativas/,
  ]) {
    expect(within(row).queryByText(forbidden)).toBeNull();
  }
};

const isDisabled = (button: HTMLElement): boolean => (button as HTMLButtonElement).disabled;

interface HandleResult {
  table: HTMLElement;
  stream: FakeEventSource;
  calls: Calls;
  holds: Map<string, Gate>;
}

/** One request the row can make, the answer it gets, and the counter the test asserts on. */
interface Route {
  /** `${METHOD} ${url}` — exact, so a typo'd route fails loudly instead of answering anything. */
  key: string;
  /** Which counter this request bumps; `null` for reads the assertions do not count. */
  count: keyof Calls | null;
  answer: (stage: Stage) => Response;
}

/** Every route the episode row touches: the season read, its playback, and the writes. */
const ROUTES: readonly Route[] = [
  {
    key: `GET /api/v1/series/${SERIES_ID}`,
    count: 'reads',
    answer: (stage) => jsonResponse({ body: stage.detail }),
  },
  {
    key: `GET /api/v1/episodes/${EPISODE_ID}/playback`,
    count: null,
    answer: (stage) => jsonResponse({ body: playbackBody(stage.playable.has(EPISODE_ID)) }),
  },
  {
    key: `PATCH /api/v1/series/${SERIES_ID}/episodes/1/2`,
    count: 'patches',
    answer: (stage) => jsonResponse({ body: stage.detail.episodes[0] ?? rowE02() }),
  },
  {
    key: `DELETE /api/v1/series/${SERIES_ID}/episodes/1/2/file`,
    count: 'deletes',
    answer: () => jsonResponse({ status: 204 }),
  },
  {
    key: 'POST /api/v1/queue/q-2/jump',
    count: 'jump',
    answer: () => jsonResponse({ body: queueRow({ state: 'downloading' }) }),
  },
  {
    key: 'POST /api/v1/queue/q-2/retry',
    count: 'retry',
    answer: () => jsonResponse({ body: queueRow({ state: 'downloading' }) }),
  },
  {
    key: `GET /api/v1/series/${SERIES_ID}/episodes/1/2/download`,
    count: null,
    answer: () => jsonResponse({ status: 404 }),
  },
];

/** The player's reachability probe (`usePlayerLoad.ts`): its origin is the answer's, so a suffix. */
const HEALTH = '/api/health';

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

/**
 * The route a request names. The health probe is matched by suffix because its origin comes from the
 * playback answer; every other request must match an exact `${METHOD} ${url}`.
 */
const routeOf = (method: string, url: string): Route | undefined => {
  const exact = ROUTES.find((route) => route.key === `${method} ${url}`);
  if (exact !== undefined) return exact;
  return url.endsWith(HEALTH)
    ? { key: HEALTH, count: null, answer: () => jsonResponse({ body: { ok: true } }) }
    : undefined;
};

/**
 * Mounts the screen with one season read, one queue frame and the samples, and hands back the table,
 * the live stream and the request counters.
 *
 * A request named in `pending` answers only when the test releases it, which is what makes the
 * middle phase observable. The counter is bumped when the request leaves the screen, not when the
 * api answers: the middle phase is exactly the window in which the answer is still owed.
 */
const openRow = async (stage: Stage, pending = new Map<string, Gate>()): Promise<HandleResult> => {
  const calls: Calls = { reads: 0, jump: 0, retry: 0, deletes: 0, patches: 0 };

  const handle = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = urlOf(input);
    const method = methodOf(init);
    const route = routeOf(method, url);
    if (route === undefined) throw new Error(`unexpected request: ${method} ${url}`);
    if (route.count !== null) calls[route.count] += 1;

    const held = pending.get(route.key);
    if (held !== undefined) {
      pending.delete(route.key);
      await held.promise;
    }
    return route.answer(stage);
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => handle(input, init)),
  );
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);

  renderPage();
  const table = await screen.findByRole('table', { name: 'Episódios' });
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  const stream = FakeEventSource.instances.at(-1);
  if (stream === undefined) throw new Error('the page did not listen to the queue stream');

  await emitQueue(stream, stage.queue, 1);
  if (stage.samples.length > 0) await emitSample(stream, stage.samples, 1);
  return { table, stream, calls, holds: pending };
};

const emitQueue = async (
  stream: FakeEventSource,
  items: QueueItemDTO[],
  revision: number,
): Promise<void> => {
  await act(async () => {
    stream.emit('hub', { state: 'live' });
    stream.emit('queue', {
      revision,
      generatedAt: TS,
      count: items.length,
      items,
    });
  });
};

const emitSample = async (
  stream: FakeEventSource,
  torrents: TorrentProgressDTO[],
  revision: number,
): Promise<void> => {
  await act(async () => {
    stream.emit('hub', { state: 'live' });
    stream.emit('progress', {
      topic: 'download.progress',
      seq: revision,
      receivedAt: TS,
      payload: { source: 'hub', sampledAt: TS, count: torrents.length, torrents },
    });
  });
};

/** Lets pending promises and (fake) timers run inside `act`: the phase changes without a waitFor. */
const flush = async (ms = 0): Promise<void> => {
  await act(async () => {
    // A write's chain is several awaits deep (`DELETE` → proof → season read → paint); each one is a
    // microtask turn, and every turn can commit a render.
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(ms);
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
};

describe('episode row — waiting in the queue becomes a download', () => {
  it('keeps the queue verbs dead from the press until the client proves the jump', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'queued' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'queued', episodes: [2] })],
      samples: [sample({ percent: 0, status: 3, rateDownload: 0, leftBytes: 1_000 })],
      playable: new Set([EPISODE_ID]),
    };
    const jump = gate();
    const { table, stream, calls, holds } = await openRow(
      stage,
      new Map([['POST /api/v1/queue/q-2/jump', jump]]),
    );
    const row = rowOf(table);

    // antes: one upload the tracker is holding, and no share anywhere.
    expect(within(row).getByText('Fila de download')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Remover da fila de E02' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Furar fila de E02' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expectNoRing(row);

    vi.useFakeTimers();
    fireEvent.click(within(row).getByRole('button', { name: 'Furar fila de E02' }));
    await flush();

    // durante: the jump is in flight, so its verb is out of use — a second press writes nothing.
    const jumping = within(row).getByRole('button', { name: 'Furar fila de E02' });
    expect(isDisabled(jumping)).toBe(true);
    fireEvent.click(jumping);
    expect(calls.jump).toBe(1);
    expect(isDisabled(within(row).getByRole('button', { name: 'Remover da fila de E02' }))).toBe(
      true,
    );
    // The arc may not appear before a sample proves bytes, and the row may not claim a file.
    expectNoRing(row);
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    // The middle of the edge shows the jumping control only: no queue word, no support legend.
    expectNoSupportLegends(row);

    // The api wrote `jumpedAt`: the next read is no longer a waiting item, but the tag stays until
    // the client itself says the torrent started (`docs` of `episodeStatus.isWaitingDownload`).
    stage.detail = detailWith(
      rowE02({
        status: 'downloading',
        download: downloadRef({ state: 'downloading', phase: 'queued', jumpedAt: TS }),
      }),
    );
    jump.release();
    await flush();
    expect(within(row).queryByRole('button', { name: 'Furar fila de E02' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Remover da fila de E02' })).toBeNull();
    expect(within(row).getByText('Fila de download')).toBeTruthy();
    expectNoRing(row);

    // depois: the sample arrives at status 4 — the tag goes and the arc carries the share.
    await emitSample(
      stream,
      [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      2,
    );
    await flush();
    expectRing(row, 42);
    expect(within(row).queryByText('Fila de download')).toBeNull();
    expect(within(row).getByRole('button', { name: 'Cancelar o download de E02' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expectNoUndo();
    expect(holds.size).toBe(0);
  });
});

describe('episode row — a download becomes a library file', () => {
  it('holds the ring through the read and drops it only when the file lands', async () => {
    const downloaded = downloadRef({ state: 'downloading', phase: 'downloading' });
    const stage: Stage = {
      detail: detailWith(rowE02({ status: 'downloading', download: downloaded })),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      // The player's own client does not carry this torrent yet: nothing to open while it downloads.
      playable: new Set<number>(),
    };
    const monitor = gate();
    const { table, calls } = await openRow(
      stage,
      new Map([['PATCH /api/v1/series/7/episodes/1/2', monitor]]),
    );
    const row = rowOf(table);

    // antes: the share is the download control's, and the row offers no file verbs.
    expectRing(row, 42);
    expect(within(row).queryByText('Baixado')).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(within(row).queryByRole('button', { name: /^Excluir o arquivo de E02/ })).toBeNull();
    expect(within(row).queryByText('Pronto para baixar')).toBeNull();

    // The file landed on the api; the screen has not read it yet. The press below is that read.
    stage.detail = detailWith(
      rowE02({
        status: 'imported',
        hasFile: true,
        download: downloadRef({ state: 'imported', phase: 'imported' }),
      }),
    );
    stage.queue = [queueRow({ state: 'imported', phase: 'imported', episodes: [2] })];
    stage.playable.add(EPISODE_ID);

    vi.useFakeTimers();
    fireEvent.click(within(row).getByRole('button', { name: 'Não monitorar E02' }));
    await flush();

    // durante: the read is pending, so the row still paints what it knows — the share may not blink,
    // and the status column says nothing while the season is being re-read.
    expect(calls.patches).toBe(1);
    expect(calls.reads).toBe(1);
    expectRing(row, 42);
    expectNoSupportLegends(row);
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();

    // depois: the read carries the file; the arc and the number leave and the player enters.
    monitor.release();
    await flush();
    expect(calls.reads).toBe(2);
    expectNoRing(row);
    expect(within(row).getByText('Baixado')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: /^Excluir o arquivo de E02/ })).toBeTruthy();
    expect(within(row).queryByText('Fila de download')).toBeNull();
    expectNoUndo();
  });
});

describe('episode row — a download fails', () => {
  it('paints no share when the torrent dies, then swaps play for the reason and download for retry', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const read = gate();
    const { table, stream, calls } = await openRow(
      stage,
      new Map([['PATCH /api/v1/series/7/episodes/1/2', read]]),
    );
    const row = rowOf(table);

    // antes: a proven transfer, and no failure anywhere yet.
    expectRing(row, 42);
    expect(within(row).queryByText('Falhou')).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Tentar novamente E02' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();

    // The client's verdict: the torrent is dead. The season read is what carries the failure's
    // reason, and the row has no verb of its own to ask for it, so the monitor press asks.
    stage.detail = detailWith(
      rowE02({
        status: 'failed',
        download: downloadRef({
          state: 'failed',
          phase: 'failed',
          lastError: 'torrent_missing',
        }),
      }),
    );
    await emitQueue(stream, [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })], 2);

    vi.useFakeTimers();
    fireEvent.click(within(row).getByRole('button', { name: 'Não monitorar E02' }));
    await flush();

    // durante: the transfer is settled — no arc, no share, and no percentage invented to fill the gap.
    expect(calls.patches).toBe(1);
    expectNoRing(row);
    expect(row.textContent ?? '').not.toMatch(/\d+\s?%/);
    expectNoSupportLegends(row);
    expect(within(row).queryByRole('button', { name: /^Excluir o arquivo de E02/ })).toBeNull();
    // The row may not promise a retry before it knows what failed.
    expect(within(row).queryByRole('button', { name: 'Tentar novamente E02' })).toBeNull();

    // depois: the read names the failure; play is gone and the reason has a control of its own.
    read.release();
    await flush();
    expect(within(row).getByText('Falhou')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Tentar novamente E02' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Por que E02 falhou' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Cancelar o download de E02' })).toBeNull();
    expect(within(row).queryByText('Fila de download')).toBeNull();
    expectNoRing(row);
    expectNoUndo();
  });
});

describe('episode row — a failure is asked for another attempt', () => {
  it('closes the reason at once, keeps the old row until the api answers, then returns it to the queue', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'failed',
          download: downloadRef({
            state: 'failed',
            phase: 'failed',
            lastError: 'torrent_missing',
          }),
        }),
      ),
      queue: [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })],
      samples: [sample({ percent: 0, status: 0, rateDownload: 0, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const retry = gate();
    const { table, stream, calls } = await openRow(
      stage,
      new Map([['POST /api/v1/queue/q-2/retry', retry]]),
    );
    const row = rowOf(table);

    // antes: the failure owns the row; both controls say the same thing.
    expect(within(row).getByText('Falhou')).toBeTruthy();
    const rowRetry = within(row).getByRole('button', { name: 'Tentar novamente E02' });
    const info = within(row).getByRole('button', { name: 'Por que E02 falhou' });
    expect(isDisabled(rowRetry)).toBe(false);
    expectNoRing(row);
    expect(within(row).queryByText('Fila de download')).toBeNull();

    // The dialog is where the reason is read — and it only explains. The verb that can change the
    // outcome is the row's own `Tentar novamente`, never a second one inside the dialog.
    info.focus();
    fireEvent.click(info);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Falha em E02')).toBeTruthy();
    expect(within(dialog).getByText(/foi removido por fora/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    const close = within(dialog).getByRole('button', { name: 'Fechar' });
    await waitFor(() => expect(document.activeElement).toBe(close));
    fireEvent.click(close);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(info));

    vi.useFakeTimers();
    fireEvent.click(rowRetry);
    await flush();

    // durante: the row is busy and the status column is mute — the verb is the whole message.
    expect(screen.queryByRole('dialog')).toBeNull();
    const busy = within(row).getByRole('button', { name: 'Tentar novamente E02' });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(isDisabled(busy)).toBe(true);
    expect(calls.retry).toBe(1);
    fireEvent.click(busy);
    expect(calls.retry).toBe(1);
    expectNoSupportLegends(row);
    expectNoRing(row);

    // depois: the retry reached the client, which holds the torrent in its queue again.
    stage.detail = detailWith(
      rowE02({
        status: 'downloading',
        download: downloadRef({ state: 'downloading', phase: 'queued' }),
      }),
    );
    retry.release();
    await flush();
    await emitQueue(
      stream,
      [queueRow({ state: 'downloading', phase: 'queued', episodes: [2] })],
      2,
    );
    await emitSample(
      stream,
      [sample({ percent: 0, status: 3, rateDownload: 0, leftBytes: 900 })],
      2,
    );
    await flush();

    expect(within(row).queryByText('Falhou')).toBeNull();
    expect(within(row).queryByText('Fila de download')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Furar fila de E02' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Remover da fila de E02' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Tentar novamente E02' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expectNoRing(row);
    expectNoUndo();
  });
});

describe('episode row — an imported file is deleted', () => {
  it('says what left, never offers to undo, and comes back ready to download', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'imported',
          hasFile: true,
          download: downloadRef({ state: 'imported', phase: 'imported' }),
        }),
      ),
      queue: [queueRow({ state: 'imported', phase: 'imported', episodes: [2] })],
      samples: [sample({ percent: 100, status: 6, rateDownload: 0, leftBytes: 0 })],
      playable: new Set([EPISODE_ID]),
    };
    const remove = gate();
    const { table, calls } = await openRow(
      stage,
      new Map([['DELETE /api/v1/series/7/episodes/1/2/file', remove]]),
    );
    const row = rowOf(table);

    // antes: the file is there — play, trash, no notice and no undo word anywhere.
    expect(within(row).getByText('Baixado')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(
      within(row).getByRole('button', { name: 'Excluir o arquivo de E02 de Yagate Kimi ni Naru' }),
    ).toBeTruthy();
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expectNoUndo();

    // The two presses are one decision (T64): the first arms, the second writes.
    vi.useFakeTimers();
    const trash = within(row).getByRole('button', {
      name: 'Excluir o arquivo de E02 de Yagate Kimi ni Naru',
    });
    fireEvent.click(trash);
    fireEvent.click(
      within(row).getByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E02 de Yagate Kimi ni Naru',
      }),
    );
    await flush();

    // durante o `DELETE`: the row is marked as writing, and the status column is mute — the ring on
    // the trash is the whole message (the legends come back only when the answer lands).
    expect(calls.deletes).toBe(1);
    expect(within(row).getByRole('button', { name: 'Excluindo o arquivo de E02…' })).toBeTruthy();
    expectNoSupportLegends(row);
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expectNoUndo();

    // The disk is clean and the next read says so; the notice opens with the read that paints it.
    stage.detail = detailWith(rowE02({ status: 'ready', hasFile: false, download: null }));
    stage.queue = [queueRow({ state: 'imported', phase: 'imported', episodes: [2] })];
    stage.playable.delete(EPISODE_ID);
    remove.release();
    await flush();

    // depois: the card is already in its final shape while the notice is still up — ready to
    // download, with the download verb, and no removal mark anywhere on it.
    const notice = document.querySelector<HTMLElement>('[data-removal-toast]');
    expect(notice).not.toBeNull();
    if (notice === null) return;
    expect(notice.textContent).toContain('Arquivo excluído do disco');
    expect(notice.querySelectorAll('button').length).toBe(0);
    expect(within(row).getByText('Pronto para baixar')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(within(row).queryByRole('button', { name: /^Excluir o arquivo de E02/ })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(row.querySelector('[data-removal]')).toBeNull();
    expect(row.querySelector('[data-removing]')).toBeNull();
    expectNoUndo();

    // depois do aviso: it closes by itself, the row is a download to make again, and nothing offers
    // an undo — the file does not come back from the disk (T85).
    await flush(REMOVAL_NOTICE_MS + 50);
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expect(within(row).getByText('Pronto para baixar')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expectNoUndo();
  });
});

describe('episode row — a deleted file leaves no removal mark', () => {
  it('ends ready to download with the download verb and no `removido` anywhere', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'imported',
          hasFile: true,
          download: downloadRef({ state: 'imported', phase: 'imported' }),
        }),
      ),
      queue: [queueRow({ state: 'imported', phase: 'imported', episodes: [2] })],
      samples: [sample({ percent: 100, status: 6, rateDownload: 0, leftBytes: 0 })],
      playable: new Set([EPISODE_ID]),
    };
    const remove = gate();
    const { table } = await openRow(
      stage,
      new Map([['DELETE /api/v1/series/7/episodes/1/2/file', remove]]),
    );
    const row = rowOf(table);

    // antes: the file is on the row, with play and the trash, and no removal mark exists yet.
    expect(within(row).getByText('Baixado')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(row.querySelector('[data-removal], [data-removing]')).toBeNull();

    // durante: the intent is armed and sent — the trash turns its ring and the row says nothing else.
    vi.useFakeTimers();
    fireEvent.click(
      within(row).getByRole('button', { name: 'Excluir o arquivo de E02 de Yagate Kimi ni Naru' }),
    );
    fireEvent.click(
      within(row).getByRole('button', {
        name: 'Confirmar a exclusão do arquivo de E02 de Yagate Kimi ni Naru',
      }),
    );
    await flush();
    expect(row.querySelector('[data-removing="true"]')).not.toBeNull();
    expect(row.querySelector('[data-removal]')).toBeNull();
    expect(within(row).getByRole('button', { name: 'Excluindo o arquivo de E02…' })).toBeTruthy();
    expectNoSupportLegends(row);

    // depois: the read paints the deleted row, and the card is final before the notice even ends.
    stage.detail = detailWith(rowE02({ status: 'ready', hasFile: false, download: null }));
    stage.playable.delete(EPISODE_ID);
    remove.release();
    await flush();

    expect(document.querySelector('[data-removal-toast]')).not.toBeNull();
    expect(within(row).getByText('Pronto para baixar')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(row.querySelector('[data-removal]')).toBeNull();
    expect(row.querySelector('[data-removing]')).toBeNull();
    expect((row.textContent ?? '').toLowerCase()).not.toContain('removido');
    expectNoUndo();

    // And the notice ending changes nothing about the card: it was already the final state.
    await flush(REMOVAL_NOTICE_MS + 50);
    expect(document.querySelector('[data-removal-toast]')).toBeNull();
    expect(within(row).getByText('Pronto para baixar')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(row.querySelector('[data-removal]')).toBeNull();
    expect(row.querySelector('[data-removing]')).toBeNull();
    expectNoUndo();
  });
});

describe('episode row — the player is opened', () => {
  it('turns the play border with no words while the player answers, then goes plain again', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      // The player carries the in-flight torrent: `▶ Assistir` while the file is still arriving.
      playable: new Set([EPISODE_ID]),
    };
    const { table, holds } = await openRow(stage);
    const row = rowOf(table);

    // antes: the play control speaks, the share is untouched, and nothing is preparing.
    const play = within(row).getByRole('button', { name: 'Assistir E02' });
    expect(play.textContent).toContain('Assistir');
    expect(document.querySelector('.episode-preparing')).toBeNull();
    expectRing(row, 42);

    // The modal asks the player again, and that answer is what is pending while the border turns.
    const answer = gate();
    holds.set(`GET /api/v1/episodes/${EPISODE_ID}/playback`, answer);

    vi.useFakeTimers();
    fireEvent.click(play);
    await flush();

    // durante: the border turns and the control prints nothing — no "Preparando…", no words at all.
    const preparing = document.querySelector<HTMLElement>('.episode-preparing');
    expect(preparing).not.toBeNull();
    if (preparing === null) return;
    expect(preparing.getAttribute('data-play-preparing')).toBe('true');
    expect(preparing.getAttribute('aria-label')).toBe('Preparando o player para Assistir E02');
    expect((preparing.textContent ?? '').trim()).toBe('');
    expect(document.body.textContent ?? '').not.toContain('Preparando o player');
    // The download keeps its own share while the player opens.
    expectRing(row, 42);

    // The player answered: the modal can mount, and only the window's ceiling still holds the border.
    answer.release();
    await flush();
    expect(document.querySelector('.episode-preparing')).not.toBeNull();

    // depois: the window closes and the control is the ordinary one again.
    await flush(PREPARING_MAX_MS + 100);
    expect(document.querySelector('.episode-preparing')).toBeNull();
    const plain = within(row).getByRole('button', { name: 'Assistir E02' });
    expect(plain.textContent).toContain('Assistir');
    expect(plain.getAttribute('aria-busy')).toBeNull();
    expectNoUndo();
  });
});

describe('episode row — the queue stream repaints the season', () => {
  it('reads the season once when the client kills a download, and swaps Baixando for Falhou', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const { table, stream, calls } = await openRow(stage);
    const row = rowOf(table);

    // antes: a proven transfer carries the share and the cancel verb, and prints no badge word.
    expect(within(row).getByRole('button', { name: 'Cancelar o download de E02' })).toBeTruthy();
    expect(within(row).queryByText('Baixando')).toBeNull(); // a proven transfer prints no word (T85)
    expect(within(row).queryByText('Falhou')).toBeNull();
    expectRing(row, 42);
    expect(calls.reads).toBe(1);

    // The api learned the torrent is gone; only a new season read can paint the failure and its verbs.
    stage.detail = detailWith(
      rowE02({
        status: 'failed',
        download: downloadRef({
          state: 'failed',
          phase: 'failed',
          lastError: 'torrent_missing',
        }),
      }),
    );
    vi.useFakeTimers();
    await emitQueue(stream, [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })], 2);
    await flush();

    // durante: the frame bought no read yet — the row still shows what the old payload said, while the
    // transfer itself is already settled, so the arc goes without any season read.
    expect(calls.reads).toBe(1);
    expect(within(row).getByText('Baixando')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Cancelar o download de E02' })).toBeTruthy();
    expect(within(row).queryByText('Falhou')).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
    expectNoRing(row);

    // depois: one read when the contract's one-second window closes, never one per frame.
    await flush(1000); // the contract's window is one second
    await flush();
    expect(calls.reads).toBe(2);
    expect(within(row).getByText('Falhou')).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Por que E02 falhou' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Tentar novamente E02' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Cancelar o download de E02' })).toBeNull();
    expect(within(row).queryByText('Baixando')).toBeNull();
    expectNoRing(row);
    expectNoUndo();
  });

  it('ignores a frame that belongs to another series or another season', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const { table, stream, calls } = await openRow(stage);
    const row = rowOf(table);

    // antes: the row of this season is the one on screen.
    expect(within(row).getByRole('button', { name: 'Cancelar o download de E02' })).toBeTruthy();
    expect(within(row).queryByText('Baixando')).toBeNull(); // a proven transfer prints no word (T85)
    expectRing(row, 42);
    expect(calls.reads).toBe(1);

    // A row of series 8 covers E02 of season 1, but not the season this page reads: it may not even
    // schedule a read, let alone paint its failure here.
    vi.useFakeTimers();
    await emitQueue(
      stream,
      [
        queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] }),
        queueRow({
          id: 'q-9',
          seriesId: 8,
          series: { id: 8, title: 'Outra série' },
          season: 1,
          episodes: [2],
          state: 'failed',
          phase: 'failed',
        }),
      ],
      2,
    );
    await flush(1000); // the contract's window is one second
    await flush();
    expect(calls.reads).toBe(1);
    expect(within(row).queryByText('Baixando')).toBeNull(); // the foreign frame must not replace this row
    expectRing(row, 42);

    // The same series, another season: still not the season this page owns.
    await emitQueue(
      stream,
      [
        queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] }),
        queueRow({
          seriesId: 7,
          series: { id: 7, title: 'Yagate Kimi ni Naru' },
          season: 2,
          episodes: [2],
          state: 'failed',
          phase: 'failed',
        }),
      ],
      3,
    );
    await flush(1000); // the contract's window is one second
    await flush();
    expect(calls.reads).toBe(1);
    expect(within(row).queryByText('Baixando')).toBeNull(); // the foreign frame must not replace this row
    expectRing(row, 42);

    // A frame that does name this page's series and season still buys its read: the two foreign
    // frames above were ignored by choice, not because the subscription had gone dead.
    await emitQueue(stream, [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })], 4);
    await flush(1000); // the contract's window is one second
    await flush();
    expect(calls.reads).toBe(2);
    expect(within(row).getByText('Baixando')).toBeTruthy();
  });

  it('absorbs a burst of ten frames into one read per window', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const { stream, calls } = await openRow(stage);

    // Ten frames land ~900 ms apart, so they all belong to the same one-second window: the coalescer
    // owes one read at the window's close, not ten.
    vi.useFakeTimers();
    for (let index = 0; index < 10; index += 1) {
      const lastError = index % 2 === 0 ? 'torrent_missing' : 'no_peers';
      await emitQueue(
        stream,
        [queueRow({ state: 'downloading', phase: 'downloading', lastError, episodes: [2] })],
        index + 2,
      );
      await flush(90);
    }
    expect(calls.reads).toBe(1);
    await flush(200); // the contract's window is one second
    expect(calls.reads).toBe(2);

    // A second burst of ten frames, one every 100 ms: the window has to close again between them, so
    // the burst ends on exactly one more read — at most one read per second, never one per frame.
    // The notes differ from the one the first burst's read adopted as its baseline, so the final
    // frame is still news and the trailing read is owed.
    for (let index = 0; index < 10; index += 1) {
      const lastError = index % 2 === 0 ? 'torrent_missing' : 'no_healthy_peers';
      await emitQueue(
        stream,
        [queueRow({ state: 'downloading', phase: 'downloading', lastError, episodes: [2] })],
        index + 12,
      );
      await flush(100);
    }
    expect(calls.reads).toBe(3);
  });

  it('waits for a row write in flight before it reads the frame', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const monitor = gate();
    const { table, stream, calls } = await openRow(
      stage,
      new Map([['PATCH /api/v1/series/7/episodes/1/2', monitor]]),
    );
    const row = rowOf(table);

    // The user's own write owns the season: nothing may read it behind the pending PATCH.
    vi.useFakeTimers();
    fireEvent.click(within(row).getByRole('button', { name: 'Não monitorar E02' }));
    await flush();
    expect(calls.patches).toBe(1);
    expect(calls.reads).toBe(1);

    stage.detail = detailWith(
      rowE02({
        status: 'failed',
        download: downloadRef({
          state: 'failed',
          phase: 'failed',
          lastError: 'torrent_missing',
        }),
      }),
    );
    await emitQueue(stream, [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })], 2);
    await flush(1000); // the contract's window is one second

    // durante: the frame's read is held behind the write — the monitor control stays busy, and the
    // status column is mute: the verb is the whole message, no `Baixando` competes with it.
    expect(calls.reads).toBe(1);
    expectNoSupportLegends(row);
    expect(isDisabled(within(row).getByRole('button', { name: 'Não monitorar E02' }))).toBe(true);
    expect(within(row).queryByText('Falhou')).toBeNull();

    // depois: the write's own read and the deferred frame read collapse into one — two reads total
    // since mount, never a second one for the frame that was already waiting.
    monitor.release();
    await flush();
    expect(calls.reads).toBe(2);
    expect(within(row).getByText('Falhou')).toBeTruthy();
  });

  it('keeps the status column mute while the season is being re-read, then restores its word', async () => {
    const stage: Stage = {
      detail: detailWith(rowE02({ status: 'ready' })),
      queue: [],
      samples: [],
      playable: new Set<number>(),
    };
    const { table, stream, holds } = await openRow(stage);
    const row = rowOf(table);

    // antes: the row's own word, with no transition running.
    expect(within(row).getByText('Pronto para baixar')).toBeTruthy();
    expect(statusText(row)).toContain('Pronto para baixar');

    // The frame is news, and the read it buys is held: the season is being re-read.
    const read = gate();
    holds.set(`GET /api/v1/series/${SERIES_ID}`, read);
    vi.useFakeTimers();
    await emitQueue(stream, [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })], 2);
    await flush(1000); // the coalescer's one-second window

    // durante: the whole column is mute — no badge word, no count, no queue hint.
    expectNoSupportLegends(row);

    // depois: the read lands and the new state's own word returns.
    stage.detail = detailWith(
      rowE02({
        status: 'failed',
        download: downloadRef({ state: 'failed', phase: 'failed', lastError: 'torrent_missing' }),
      }),
    );
    read.release();
    await flush();
    expect(within(row).getByText('Falhou')).toBeTruthy();
    expect(statusText(row)).toContain('Falhou');
  });

  it('keeps the open download dialog and applies the newest state after it closes', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'failed',
          download: downloadRef({
            state: 'failed',
            phase: 'failed',
            lastError: 'torrent_missing',
          }),
        }),
      ),
      queue: [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })],
      samples: [],
      playable: new Set<number>(),
    };
    const { table, stream, calls } = await openRow(stage);
    const row = rowOf(table);

    // antes: the failure owns the row, and the dialog is the user's open surface on it.
    expect(within(row).getByText('Falhou')).toBeTruthy();
    expect(calls.reads).toBe(1);
    fireEvent.click(within(row).getByRole('button', { name: 'Detalhes do download de E02' }));
    const dialog = await screen.findByRole('dialog');

    // The api moved the row back to the queue. The dialog stays open with what it was showing: a
    // repaint underneath is allowed, but closing the user's surface is not.
    stage.detail = detailWith(
      rowE02({
        status: 'downloading',
        download: downloadRef({ state: 'downloading', phase: 'queued' }),
      }),
    );
    vi.useFakeTimers();
    await emitQueue(
      stream,
      [queueRow({ state: 'downloading', phase: 'queued', episodes: [2] })],
      2,
    );
    await flush(1000); // the contract's window is one second

    // durante: the modal owns the screen, so the frame is deferred and the row still reads the old
    // payload; the dialog must be the very same node, not a remount.
    expect(calls.reads).toBe(1);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(row).getByText('Falhou')).toBeTruthy();

    // depois: closing the modal releases the deferred read, and the row finally reads the queue.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await flush(1000); // the contract's window is one second
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.reads).toBe(2);
    expect(within(row).getByText('Fila de download')).toBeTruthy();
  });

  it('keeps the page as it is and reconnects with the declared backoff', async () => {
    const stage: Stage = {
      detail: detailWith(
        rowE02({
          status: 'downloading',
          download: downloadRef({ state: 'downloading', phase: 'downloading' }),
        }),
      ),
      queue: [queueRow({ state: 'downloading', phase: 'downloading', episodes: [2] })],
      samples: [sample({ percent: 42, status: 4, rateDownload: 2_000, leftBytes: 900 })],
      playable: new Set<number>(),
    };
    const { table, stream, calls } = await openRow(stage);
    const row = rowOf(table);

    vi.useFakeTimers();
    await act(async () => {
      stream.emit('error', {});
    });
    await flush();

    // durante: a dropped stream is not a page error — the table stays, the last payload stays, and no
    // read is invented; the dead source is closed before the client tries again.
    expect(screen.getByRole('table', { name: 'Episódios' })).toBe(table);
    expect(within(row).getByRole('button', { name: 'Cancelar o download de E02' })).toBeTruthy();
    expectRing(row, 42);
    expect(calls.reads).toBe(1);
    expect(stream.closed).toBe(true);
    expect(FakeEventSource.instances.length).toBe(1);

    // The ladder is the api's declared backoff: 1 s, 2 s, 5 s, then 5 s forever.
    await flush(999);
    expect(FakeEventSource.instances.length).toBe(1);
    await flush(1);
    expect(FakeEventSource.instances.length).toBe(2);

    const second = FakeEventSource.instances.at(-1);
    if (second === undefined) throw new Error('the first backoff created no stream');
    await act(async () => {
      second.emit('error', {});
    });
    await flush();
    expect(second.closed).toBe(true);
    await flush(1999);
    expect(FakeEventSource.instances.length).toBe(2);
    await flush(1);
    expect(FakeEventSource.instances.length).toBe(3);

    const third = FakeEventSource.instances.at(-1);
    if (third === undefined) throw new Error('the second backoff created no stream');
    await act(async () => {
      third.emit('error', {});
    });
    await flush();
    expect(third.closed).toBe(true);
    await flush(4999);
    expect(FakeEventSource.instances.length).toBe(3);
    await flush(1);
    expect(FakeEventSource.instances.length).toBe(4);

    const fourth = FakeEventSource.instances.at(-1);
    if (fourth === undefined) throw new Error('the third backoff created no stream');
    await act(async () => {
      fourth.emit('error', {});
    });
    await flush();
    expect(fourth.closed).toBe(true);
    await flush(5000);
    expect(FakeEventSource.instances.length).toBe(5);
    // The ladder caps at 5 s: the fifth stream is fresh, so kill it and prove the wait is still 5 s.
    const fifth = FakeEventSource.instances.at(-1);
    if (fifth === undefined) throw new Error('the capped backoff created no stream');
    await act(async () => {
      fifth.emit('error', {});
    });
    await flush();
    expect(fifth.closed).toBe(true);
    await flush(4999);
    expect(FakeEventSource.instances.length).toBe(5);
    await flush(1);
    expect(FakeEventSource.instances.length).toBe(6);

    // depois da volta: the newest connection carries the row again, and its frame is read.
    stage.detail = detailWith(
      rowE02({
        status: 'failed',
        download: downloadRef({
          state: 'failed',
          phase: 'failed',
          lastError: 'torrent_missing',
        }),
      }),
    );
    const recovered = FakeEventSource.instances.at(-1);
    if (recovered === undefined) throw new Error('the capped backoff created no stream');
    await act(async () => {
      recovered.emit('ready', {});
    });
    await emitQueue(recovered, [queueRow({ state: 'failed', phase: 'failed', episodes: [2] })], 2);
    await flush(1000); // the contract's window is one second
    expect(calls.reads).toBe(2);
    expect(within(row).getByText('Falhou')).toBeTruthy();
  });
});
