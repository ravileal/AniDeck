import type { ReactElement } from 'react';
import { DataTable, EmptyState, Section } from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import type { EpisodeDTO } from '../../api/types';
import { episodesSubtitle } from './labels';
import { tableRowKey } from './rows';

/**
 * The `Episódios` section (T9.15).
 *
 * It receives the columns and the rows and nothing else: the count in the subtitle is the number of
 * rows on screen — never a sum over seasons — and an empty season says why it is empty instead of
 * drawing a table with a header and no body.
 */
export interface EpisodeTableProps {
  columns: DataTableColumn<EpisodeDTO>[];
  episodes: EpisodeDTO[];
  /** `3 de 13 assistidos`, or `null` when the season has no watched episode (T45). */
  watchedLabel: string | null;
}

export function EpisodeTable({ columns, episodes, watchedLabel }: EpisodeTableProps): ReactElement {
  return (
    <Section title="Episódios" subtitle={episodesSubtitle(episodes.length, watchedLabel)}>
      {episodes.length === 0 ? (
        <EmptyState
          title="Nenhum episódio cadastrado"
          description="O AniList não informou a contagem de episódios para esta série."
        />
      ) : (
        <DataTable ariaLabel="Episódios" columns={columns} rows={episodes} rowKey={tableRowKey} />
      )}
    </Section>
  );
}
