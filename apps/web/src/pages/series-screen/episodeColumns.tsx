/**
 * The episode table's columns live in `episodeColumnsTable.tsx`; this module stays the public name
 * so `SeriesPage` and the column specs keep the import they always had.
 */

export { buildEpisodeColumns } from './episodeColumnsTable';
export type { EpisodeActionHandlers } from './episodeColumnsTable';
