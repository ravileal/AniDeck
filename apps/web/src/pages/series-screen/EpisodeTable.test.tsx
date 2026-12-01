import { cleanup, render, screen, within } from '@testing-library/react';
import type { DataTableColumn } from '@ravileal/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { episodeFixture } from '../../../test/seriesFixtures';
import { EpisodeTable } from './EpisodeTable';

/**
 * The `Episódios` section: the count, the watched line, and the empty season (T9.15, T45).
 *
 * The table renders whatever columns it is handed, so these columns are a stub — the real five are
 * covered by the screen's own spec. What is asserted here is the section around them.
 */
const columns: DataTableColumn<EpisodeDTO>[] = [
  { key: 'number', header: 'Episódio', render: (episode) => `E0${episode.number}` },
];

const episodes = (count: number): EpisodeDTO[] =>
  Array.from({ length: count }, (_unused, index) => episodeFixture({ number: index + 1 }));

afterEach(() => cleanup());

describe('EpisodeTable', () => {
  it('draws one row per episode under the section title', () => {
    render(<EpisodeTable columns={columns} episodes={episodes(3)} watchedLabel={null} />);

    expect(screen.getByText('Episódios')).toBeTruthy();
    expect(screen.getByText('3 episódios')).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Episódios' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
  });

  it('pluralises a single episode and appends the watched progress', () => {
    render(
      <EpisodeTable columns={columns} episodes={episodes(1)} watchedLabel="1 de 1 assistido" />,
    );

    expect(screen.getByText('1 episódio · 1 de 1 assistido')).toBeTruthy();
  });

  it('says why an empty season has no rows instead of drawing a bare header', () => {
    render(<EpisodeTable columns={columns} episodes={[]} watchedLabel={null} />);

    expect(screen.getByText('Nenhum episódio cadastrado')).toBeTruthy();
    expect(screen.getByText('0 episódios')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
