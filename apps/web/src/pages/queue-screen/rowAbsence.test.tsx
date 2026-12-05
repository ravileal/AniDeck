import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadRef,
  episodeFactory as episode,
  episodeRow,
  moving,
  queued,
} from '../../test/episodeRowHarness';

/**
 * The row's silences, variant by variant.
 *
 * A label that appears on the wrong variant is the expensive defect: "Fila de download" over a
 * torrent the client is running, a word beside the arc that already says the number, a play button on
 * a row whose bytes are not here yet, an info control on a row that did not fail. Each case renders
 * one variant and asserts the absence with `queryBy*` plus a scan of the row's whole text, so a
 * second sentence cannot hide behind a nested span.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

const textOf = (node: Element | null): string => node?.textContent ?? '';

const renderRow = (element: ReturnType<typeof episodeRow>['element']) => {
  const { container } = render(element);
  const row = container.querySelector('tr');
  if (row === null) throw new Error('the row did not render');
  return { row, view: within(row) };
};

/** The whole row, as the user reads it: no token may appear anywhere in it. */
const expectRowHasNo = (node: Element | null, forbidden: readonly string[]): void => {
  const text = textOf(node);
  for (const token of forbidden) expect(text).not.toContain(token);
};

describe('waiting in the client queue', () => {
  it('says "Fila de download", offers only the queue verbs and the picker is gone', () => {
    const { row, view } = renderRow(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef({ phase: 'queued' }) }),
        transfer: queued(),
      }).element,
    );

    expect(view.getByText('Fila de download')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Remover da fila de E02' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Furar fila de E02' })).toBeTruthy();

    // Everything a waiting row cannot offer or claim.
    expect(view.queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(view.queryByRole('button', { name: /Opções de download de E02/ })).toBeNull();
    expect(view.queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
    expect(row.querySelector('[data-download-progress]')).toBeNull();
    expectRowHasNo(row, ['%', 'Baixando', 'Estimativa', 'faltam']);
  });
});

describe('a proven transfer', () => {
  it('prints the number inside the control and no word beside it anywhere on the row', () => {
    const { row, view } = renderRow(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef() }),
        transfer: moving(42),
        percent: 42,
      }).element,
    );

    expect(
      view.getByRole('button', { name: 'Opções de download de E02, 42% baixado' }),
    ).toBeTruthy();
    // The status cell draws no badge at all: its share is already in the button.
    expect(document.querySelector('[data-cell="status"] .ui-badge')).toBeNull();
    expectRowHasNo(row, ['Baixando', 'Fila de download', 'faltam', 'Não está baixando']);
  });
});

describe('a row with no download', () => {
  it('ready: a promise, no play and no failure info', () => {
    const { view } = renderRow(episodeRow({ episode: episode({ status: 'ready' }) }).element);

    expect(view.getByText('Pronto para baixar')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Baixar E02' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
    expect(view.queryByRole('button', { name: /% baixado/ })).toBeNull();
  });

  it('a future row is a date, never a download and never a failure', () => {
    const { view } = renderRow(
      episodeRow({
        episode: episode({ status: 'upcoming', aired: false, airDate: '2027-01-08T00:00:00.000Z' }),
      }).element,
    );

    expect(view.getByText('Lançamento futuro')).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Baixar E02' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
  });

  it('imported: the player exists, the failure info does not', async () => {
    const { view } = renderRow(
      episodeRow({
        episode: episode({
          status: 'imported',
          hasFile: true,
          playback: { state: 'ready', reason: null },
        }),
      }).element,
    );

    expect(view.getByText('Baixado')).toBeTruthy();
    expect(await view.findByRole('button', { name: 'Assistir E02' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
    expect(view.queryByRole('button', { name: /% baixado/ })).toBeNull();
    expect(view.queryByText('Fila de download')).toBeNull();
  });
});

describe('a failed row', () => {
  it('offers retry and the info control, and nothing that pretends it is moving', () => {
    const { row, view } = renderRow(
      episodeRow({
        episode: episode({
          status: 'failed',
          download: downloadRef({
            state: 'failed',
            phase: 'failed',
            lastError: 'no_healthy_peers',
          }),
        }),
      }).element,
    );

    expect(view.getByText('Falhou')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Por que E02 falhou' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Tentar novamente E02' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Assistir E02' })).toBeNull();
    expectRowHasNo(row, ['Fila de download', '%', 'Baixando']);
  });
});

describe('the info control exists only where a failure does', () => {
  const variants = [
    { name: 'ready', episode: episode({ status: 'ready' }) },
    { name: 'upcoming', episode: episode({ status: 'upcoming', aired: false }) },
    { name: 'imported', episode: episode({ status: 'imported', hasFile: true }) },
    { name: 'untracked', episode: episode({ status: 'untracked' }) },
  ];

  for (const variant of variants) {
    it(`${variant.name}: no "Por que … falhou"`, () => {
      render(episodeRow({ episode: variant.episode }).element);
      expect(screen.queryByRole('button', { name: 'Por que E02 falhou' })).toBeNull();
    });
  }
});
