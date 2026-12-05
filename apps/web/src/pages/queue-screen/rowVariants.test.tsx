import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeStatus } from '../../api/types';
import {
  downloadRef,
  episodeFactory as episode,
  episodeRow,
  moving,
  queued,
  unknownPhase,
} from '../../test/episodeRowHarness';

/**
 * Boundaries the row has to survive: a share at 0, 1, 99, 100 and just past it, shares the api
 * cannot mean (`null`, `undefined`, `NaN`, negative), a phase this client predates and a `status`
 * the screen has no line for.
 *
 * Every case asserts both halves: what the row paints (the number, the words) and what it must not
 * paint (a second sentence beside the arc, a queue tag it cannot prove, an empty status chip).
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(cleanup);

const renderRow = (element: ReturnType<typeof episodeRow>['element']) => {
  const { container } = render(element);
  const row = container.querySelector('tr');
  if (row === null) throw new Error('the row did not render');
  return within(row);
};

/** The download control whose border carries `share`, and the number inside it. */
const arc = (row: ReturnType<typeof renderRow>, share: number): HTMLElement =>
  row.getByRole('button', { name: `Opções de download de E02, ${share}% baixado` });

describe('a proven share, at and around the paint limits', () => {
  const cases: ReadonlyArray<{ percent: number; share: number }> = [
    { percent: 0, share: 0 },
    { percent: 1, share: 1 },
    { percent: 99, share: 99 },
    { percent: 100, share: 100 },
    { percent: 100.4, share: 100 },
    { percent: -3, share: 0 },
    { percent: 140, share: 100 },
  ];

  for (const { percent, share } of cases) {
    it(`percent ${percent} paints exactly "${share}%" and no word beside it`, () => {
      const row = renderRow(
        episodeRow({
          episode: episode({ status: 'downloading', download: downloadRef() }),
          transfer: moving(percent),
          percent,
        }).element,
      );

      const button = arc(row, share);
      expect(button.textContent).toBe(`${share}%`);
      expect(button.style.getPropertyValue('--episode-progress')).toBe(String(share));
      expect(button.getAttribute('data-download-progress')).toBe(String(share));
      expect(row.queryByText('Baixando')).toBeNull();
      expect(row.queryByText(/faltam/)).toBeNull();
    });
  }

  const unusable: ReadonlyArray<{ name: string; value: number | null }> = [
    { name: 'null', value: null },
    { name: 'undefined', value: undefined as unknown as number },
    { name: 'NaN', value: Number.NaN },
  ];

  for (const { name, value } of unusable) {
    it(`percent ${name} draws the plain glyph: no arc, no invented zero`, () => {
      const row = renderRow(
        episodeRow({
          episode: episode({ status: 'downloading', download: downloadRef() }),
          transfer: moving(value),
          percent: value,
        }).element,
      );

      const button = row.getByRole('button', { name: 'Opções de download de E02' });
      expect(button.hasAttribute('data-download-progress')).toBe(false);
      expect(button.style.getPropertyValue('--episode-progress')).toBe('');
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).not.toBeNull();
      expect(row.queryByText(/%/)).toBeNull();
    });
  }
});

describe('a phase the client does not know', () => {
  it('is not "Preparando" and not a preparation failure: the client sample still talks', () => {
    const row = renderRow(
      episodeRow({
        episode: episode({
          status: 'downloading',
          download: downloadRef({ phase: unknownPhase }),
        }),
        transfer: moving(42),
        percent: 42,
      }).element,
    );

    expect(arc(row, 42)).toBeTruthy();
    expect(row.queryByText('Preparando o download')).toBeNull();
    expect(row.queryByText('Player não aceitou')).toBeNull();
    expect(row.queryByText('Falha no preparo')).toBeNull();
    expect(row.queryByText('Fila de download')).toBeNull();
  });

  it('an unknown phase on a `published` row with no sample is not a queue wait', () => {
    const row = renderRow(
      episodeRow({
        episode: episode({
          status: 'downloading',
          download: downloadRef({ phase: unknownPhase }),
        }),
        transfer: queued(),
      }).element,
    );

    // The verdict is what says "waiting", never the phase: a phase this client cannot read is silent.
    expect(row.getByText('Fila de download')).toBeTruthy();
    expect(row.queryByText('Preparando o download')).toBeNull();
  });
});

describe('a status the screen has no line for', () => {
  const unknown = 'archived-by-a-newer-api' as EpisodeStatus;

  it('renders the row without crashing and without claiming a state it does not know', () => {
    expect(() =>
      renderRow(episodeRow({ episode: episode({ status: unknown, aired: true }) }).element),
    ).not.toThrow();
  });

  it('draws no empty status chip and no state verb', () => {
    const row = renderRow(
      episodeRow({ episode: episode({ status: unknown, aired: true }) }).element,
    );
    const status = document.querySelector('[data-cell="status"]');

    expect(status?.querySelector('.ui-badge')).toBeNull();
    for (const label of [
      'Baixado',
      'Baixando',
      'Falhou',
      'Pronto para baixar',
      'Lançamento futuro',
      'Não monitorado',
    ]) {
      expect(row.queryByText(label)).toBeNull();
    }
    expect(screen.queryByRole('button', { name: /^Baixar E02$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancelar o download/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tentar novamente E02' })).toBeNull();
    // The episode's own controls are not the state's: they keep working.
    expect(screen.getByRole('button', { name: 'Não monitorar E02' })).toBeTruthy();
  });
});
