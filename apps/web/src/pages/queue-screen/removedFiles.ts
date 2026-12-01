import type { QueueItemDTO } from '../../api/types';

/**
 * The removal state the api already reports (`docs/contracts.md`, "Removal markers"): deleting a
 * library file stamps that episode on `removedEpisodes` of the `imported` row that placed it and
 * leaves the state alone, so the row would otherwise keep reading as a complete import. This module
 * owns the words for it, derived from the wire field and nothing else — no React, no fetch.
 */

/** The badge tones, spelled as `QueueRowState.tone` does (importing that type would cycle). */
type RowTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** The episodes whose library file is gone; `[]` on every row that still has all of them. */
const removedEpisodesOf = (item: QueueItemDTO): readonly number[] =>
  item.state === 'imported' ? (item.removedEpisodes ?? []) : [];

/** Whether the row is a settled import that lost files — the only case that badges differently. */
export const hasRemovedFiles = (item: QueueItemDTO): boolean => removedEpisodesOf(item).length > 0;

/** PT-BR, saying how many: `1 arquivo excluído`, `2 arquivos excluídos`. */
const removedFilesLabel = (item: QueueItemDTO): string => {
  const count = removedEpisodesOf(item).length;
  return count === 1 ? '1 arquivo excluído' : `${count} arquivos excluídos`;
};

/** The badge's words: the removal when a file is gone, the api's own label otherwise. */
export const rowLabel = (item: QueueItemDTO, fallback: string): string =>
  hasRemovedFiles(item) ? removedFilesLabel(item) : fallback;

/** A settled import that lost its file is attention, not an error: `warning`, never `danger`. */
export const rowTone = (item: QueueItemDTO, fallback: RowTone): RowTone =>
  hasRemovedFiles(item) ? 'warning' : fallback;
