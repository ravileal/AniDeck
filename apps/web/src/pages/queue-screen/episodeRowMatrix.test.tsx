import { cleanup, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@ravileal/ui';
import {
  episodeFixture as episode,
  queueRowFixture as queueRow,
  seriesFixture as series,
  torrentSampleFixture as sample,
} from '../../../test/seriesFixtures';
import type {
  EpisodeDTO,
  EpisodeStatus,
  QueuePhase,
  QueueState,
  TorrentProgressDTO,
} from '../../api/types';
import { buildProgressFor, buildTransferFor } from '../series-screen/rows';
import { EpisodeActionsCell } from './EpisodeActionsCell';
import { EpisodeLeadControl } from './EpisodeLeadControl';
import { EpisodeStatusCell } from './EpisodeStatusCell';

/** The player flag is the api's: here every row it asks about is playable. */
vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: () => Promise.resolve({ enabled: true }) };
});

/**
 * The episode row's whole truth, as a matrix.
 *
 * The defect this pins: a queue row the client was really downloading (`state: 'published'`,
 * `phase: 'downloading'`) rendered "Fila de download" and no arc, because the row decided from the
 * pipeline's `state` instead of the phase the api already serves. Every line here is one
 * combination of `state`, `phase` and the client's sample, and each asserts **what the viewer sees**
 * — visible text and controls by accessible name, never an internal class.
 *
 * The cells are the row: the leading download control (the arc's carrier), the status badge and the
 * action verbs. The transfer verdict and the share are derived exactly as the page derives them
 * (`buildTransferFor` → `buildProgressFor`), so a regression in that join fails here too.
 *
 * A new `QueueState`/`QueuePhase` that nobody classified shows up as a missing line, not as a
 * silently wrong row: the matrix is exhaustive over the states the app can serve.
 */

const SERIES = series({ id: 7, season: 1 });

interface CaseInput {
  status: EpisodeStatus;
  state: QueueState;
  /** `undefined` is the api that predates T71; `'bogus'` is a phase this client does not know. */
  phase: QueuePhase | undefined;
  progress?: TorrentProgressDTO | null;
  hasFile?: boolean;
  prepareError?: string | null;
  lastError?: string | null;
}

const episodeOf = (input: CaseInput): EpisodeDTO =>
  episode({
    number: 2,
    status: input.status,
    hasFile: input.hasFile ?? false,
    aired: true,
    download: {
      queueItemId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      state: input.state,
      infoHash: 'ABCDEF0123456789',
      phase: (input.phase ?? 'queued') as QueuePhase,
      prepareError: input.prepareError ?? null,
      lastError: input.lastError ?? null,
      jumpedAt: null,
    },
  });

const queueRowOf = (input: CaseInput) =>
  queueRow({
    state: input.state,
    phase: input.phase as QueuePhase,
    prepareError: input.prepareError ?? null,
    lastError: input.lastError ?? null,
  });

const handlers = {
  onDetails: vi.fn(),
  onGrab: vi.fn(),
  onOptions: vi.fn(),
  onMonitor: vi.fn(),
  onWatched: vi.fn(),
  onDeleteFile: vi.fn(),
  onArmDelete: vi.fn(),
  onCancel: vi.fn(),
  onRetry: vi.fn(),
  onRetryPrepare: vi.fn(),
  onJumpQueue: vi.fn(),
  onRemoveFromQueue: vi.fn(),
};

/** Renders the three cells of one row and hands back its `<tr>`, scoped for `within`. */
const renderRow = (input: CaseInput) => {
  const row = episodeOf(input);
  const samples = new Map<string, TorrentProgressDTO>(
    input.progress === null || input.progress === undefined
      ? []
      : [['abcdef0123456789', input.progress]],
  );
  const queue = queueRowOf(input);
  const transfer = buildTransferFor(SERIES, [row], [queue], samples, true).get('1:2') ?? null;
  const percent = buildProgressFor(SERIES, [row], [queue], samples, true).get('1:2') ?? null;

  const { container } = render(
    <ToastProvider>
      <table>
        <tbody>
          <tr>
            <td>
              <EpisodeLeadControl
                episode={row}
                code="E02"
                transfer={transfer}
                percent={percent}
                disabled={false}
                onOpen={handlers.onOptions}
                onRemoveFromQueue={handlers.onRemoveFromQueue}
              />
            </td>
            <td>
              <EpisodeStatusCell
                episode={row}
                code="E02"
                finished={false}
                transfer={transfer}
                onDetails={handlers.onDetails}
              />
            </td>
            <td>
              <EpisodeActionsCell
                episode={row}
                code="E02"
                finished={false}
                seriesTitle="Yagate Kimi ni Naru"
                disabled={false}
                busy={false}
                transfer={transfer}
                onGrab={handlers.onGrab}
                onCancel={handlers.onCancel}
                onRetry={handlers.onRetry}
                onDeleteFile={handlers.onDeleteFile}
                onArmDelete={handlers.onArmDelete}
                onMonitor={handlers.onMonitor}
                onWatched={handlers.onWatched}
                onRetryPrepare={handlers.onRetryPrepare}
                onJumpQueue={handlers.onJumpQueue}
                onRemoveFromQueue={handlers.onRemoveFromQueue}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </ToastProvider>,
  );

  const tr = container.querySelector('tr');
  if (tr === null) throw new Error('the matrix did not render a row');
  return within(tr);
};

/** The download control that carries an arc, found by the accessible name the share gives it. */
const arcOf = (row: ReturnType<typeof renderRow>, share: number): HTMLElement => {
  const button = row.getByRole('button', { name: `Opções de download de E02, ${share}% baixado` });
  return button;
};

/** No arc anywhere in the row: no accessible name speaks a share and no plain glyph vanished. */
const expectNoArc = (row: ReturnType<typeof renderRow>): void => {
  expect(row.queryByRole('button', { name: /% baixado/ })).toBeNull();
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('episode row matrix — state × phase × client progress', () => {
  it('published + phase downloading + 4%: arc with exactly "4%", no queue tag, normal verbs', async () => {
    const row = renderRow({
      status: 'downloading',
      state: 'published',
      phase: 'downloading',
      progress: sample({ percent: 4, status: 4, rateDownload: 50_000, leftBytes: 1_000 }),
    });

    const arc = arcOf(row, 4);
    // The legend is the number and nothing else — no "Baixando", no second word.
    expect(arc.textContent).toBe('4%');
    expect(arc.style.getPropertyValue('--episode-progress')).toBe('4');

    expect(await row.findByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Cancelar o download de E02' })).toBeTruthy();
    expect(row.queryByText('Fila de download')).toBeNull();
    expect(row.queryByRole('button', { name: 'Remover da fila de E02' })).toBeNull();
    expect(row.queryByRole('button', { name: 'Furar fila de E02' })).toBeNull();
  });

  it('published + phase queued with no client progress: the queue tag and the queue verbs', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'published',
      phase: 'queued',
      progress: null,
    });

    expect(row.getByText('Fila de download')).toBeTruthy();
    expect(row.getByRole('button', { name: 'Remover da fila de E02' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Furar fila de E02' })).toBeTruthy();
    // Nothing to play and nothing to paint: the episode is waiting for a slot, not transferring.
    expect(row.queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expectNoArc(row);
  });

  it('downloading at 0%: the arc exists at zero and the row is not a queue wait', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'downloading',
      phase: 'downloading',
      progress: sample({ percent: 0, status: 4, rateDownload: 0, leftBytes: 1_000 }),
    });

    const arc = arcOf(row, 0);
    expect(arc.textContent).toBe('0%');
    expect(arc.style.getPropertyValue('--episode-progress')).toBe('0');
    expect(row.queryByText('Fila de download')).toBeNull();
    expect(row.queryByRole('button', { name: 'Furar fila de E02' })).toBeNull();
  });

  it('moving at 4%: the arc is marked moving, so its dot orbits the track', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'downloading',
      phase: 'downloading',
      progress: sample({ percent: 4, status: 4, rateDownload: 50_000, leftBytes: 10_000 }),
    });

    const arc = arcOf(row, 4);
    // The arc is still the meter; the attribute only says the client proves bytes are arriving.
    expect(arc.style.getPropertyValue('--episode-progress')).toBe('4');
    expect(arc.getAttribute('data-moving')).toBe('true');
  });

  it('stalled at 4% (the client reports no rate): the same arc, with no moving mark', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'downloading',
      phase: 'downloading',
      progress: sample({ percent: 4, status: 4, rateDownload: 0, leftBytes: 10_000 }),
    });

    const arc = arcOf(row, 4);
    expect(arc.style.getPropertyValue('--episode-progress')).toBe('4');
    // The dot is painted from the arc's presence alone; the mark for motion is what is missing.
    expect(arc.hasAttribute('data-moving')).toBe(false);
  });

  it('downloading at 100%: the transfer arrived and the arc is gone', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'downloading',
      phase: 'downloading',
      progress: sample({ percent: 100, status: 4, leftBytes: 0, downloadedBytes: 1_500 }),
    });

    expect(row.getByText('Download concluído · aguardando importação')).toBeTruthy();
    expectNoArc(row);
    expect(row.queryByText('Fila de download')).toBeNull();
    // The plain picker comes back: no share to draw over a finished torrent.
    expect(row.getByRole('button', { name: 'Opções de download de E02' })).toBeTruthy();
  });

  it('failed with a reason: "Falhou", retry and the info control, never an arc or a queue tag', () => {
    const row = renderRow({
      status: 'failed',
      state: 'failed',
      phase: 'failed',
      lastError: 'torrent_missing',
      progress: null,
    });

    expect(row.getByText('Falhou')).toBeTruthy();
    expect(row.getByRole('button', { name: 'Tentar novamente E02' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Por que E02 falhou' })).toBeTruthy();
    expectNoArc(row);
    expect(row.queryByText('Fila de download')).toBeNull();
    expect(row.queryByRole('button', { name: 'Assistir E02' })).toBeNull();
  });

  it('imported: the normal player, no arc and no queue tag', async () => {
    const row = renderRow({
      status: 'imported',
      state: 'imported',
      phase: 'imported',
      hasFile: true,
      progress: sample({ percent: 100, leftBytes: 0 }),
    });

    expect(row.getByText('Baixado')).toBeTruthy();
    expect(await row.findByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Opções de download de E02' })).toBeTruthy();
    expectNoArc(row);
    expect(row.queryByText('Fila de download')).toBeNull();
  });
});

describe('episode row matrix — absent or unknown phase never invents an arc or a wait', () => {
  it('published with no phase and no sample: no tag and no arc', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'published',
      phase: undefined,
      progress: null,
    });

    // `published` alone is not a place in the client queue: the tag needs proof of a wait.
    expect(row.queryByText('Fila de download')).toBeNull();
    expectNoArc(row);
    expect(row.getByRole('button', { name: 'Opções de download de E02' })).toBeTruthy();
  });

  it('published with an unknown phase and a proven sample keeps the client truth', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'published',
      phase: 'paused-by-a-newer-api' as QueuePhase,
      progress: sample({ percent: 7, status: 4, rateDownload: 2_000, leftBytes: 1_000 }),
    });

    const arc = arcOf(row, 7);
    expect(arc.textContent).toBe('7%');
    expect(row.queryByText('Fila de download')).toBeNull();
  });

  it('downloading with no phase and no sample: no arc, no tag, no crash', () => {
    const row = renderRow({
      status: 'downloading',
      state: 'downloading',
      phase: undefined,
      progress: null,
    });

    expectNoArc(row);
    expect(row.queryByText('Fila de download')).toBeNull();
  });

  it('failed with an unknown phase: still "Falhou", never an arc', () => {
    const row = renderRow({
      status: 'failed',
      state: 'failed',
      phase: 'paused-by-a-newer-api' as QueuePhase,
      lastError: 'torrent_missing',
      progress: null,
    });

    expect(row.getByText('Falhou')).toBeTruthy();
    expectNoArc(row);
    expect(row.queryByText('Fila de download')).toBeNull();
  });

  it('imported with no phase: the player, never an arc', async () => {
    const row = renderRow({
      status: 'imported',
      state: 'imported',
      phase: undefined,
      hasFile: true,
      progress: sample({ percent: 100, leftBytes: 0 }),
    });

    expect(await row.findByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expectNoArc(row);
    expect(row.queryByText('Fila de download')).toBeNull();
  });
});
