import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScoringPreviewRow } from '../../api/scoring';
import { PREVIEW_COLUMNS, ScoringLoading } from './previewColumns';

/**
 * The one preview table and the one loading placeholder both rules screens mount.
 *
 * The page tests prove each screen renders them; this one proves the shared module still speaks the
 * contract they rely on — three columns, the score on the right, a link only when the indexer gave
 * a url, the pack file line, and reasons capped at three.
 */

const row = (overrides: Partial<ScoringPreviewRow> = {}): ScoringPreviewRow => ({
  id: 1,
  title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
  score: 45,
  seeders: 12,
  url: 'https://nyaa.si/view/2104695',
  isPack: false,
  file: null,
  reasons: ['subs:ptbr', 'resolution:1080p', 'title_match:Yagate', 'extra'],
  ...overrides,
});

/** The cell a column would paint for a row, rendered on its own. */
const cellOf = (key: string, value: ScoringPreviewRow) => {
  const column = PREVIEW_COLUMNS.find((entry) => entry.key === key);
  if (column === undefined || column.render === undefined) throw new Error(`no column ${key}`);
  return render(<>{column.render(value, 0)}</>);
};

afterEach(() => {
  cleanup();
});

describe('shared scoring preview', () => {
  it('names the three columns of the preview table, score first on the right', () => {
    expect(PREVIEW_COLUMNS.map((column) => column.header)).toEqual(['Título', 'Pontos', 'Motivos']);
    expect(PREVIEW_COLUMNS.find((column) => column.key === 'score')?.align).toBe('right');
  });

  it('links the title only when the indexer gave a url, and names the pack file under it', () => {
    cellOf('title', row());
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://nyaa.si/view/2104695');
    expect(screen.getByRole('link').getAttribute('target')).toBe('_blank');
    cleanup();

    cellOf('title', row({ url: null, isPack: true, file: 'ep01.mkv' }));
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('ep01.mkv')).toBeTruthy();
  });

  it('caps the reasons at three and paints the skeleton as one status', () => {
    cellOf('reasons', row());
    expect(screen.getByText('subs:ptbr · resolution:1080p · title_match:Yagate')).toBeTruthy();

    cleanup();
    render(<ScoringLoading />);
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe(
      'Carregando regras de pontuação',
    );
  });
});
