/**
 * Public surface of the 20-row rules preview (T11.2, T14.2, T15.2, T17.2, T18.6).
 *
 * The row building, the pack-file helpers and the page resolution live in focused modules; this
 * barrel keeps the single import path the scoring services and their specs already use.
 */
export {
  evidenceOf,
  previewCandidates,
  previewLevelOne,
  rawReleaseFromRow,
} from './scoring.preview.rows.js';
export type { PreviewContext, RescoredRow } from './scoring.preview.rows.js';
export {
  fileNamesEpisode,
  packFileForEpisode,
  packFileSizeFor,
  releaseUrl,
} from './scoring.preview.pack.js';
export { buildPreview } from './scoring.preview.core.js';
export { readPreviewPages, resolvePreviewEpisode } from './scoring.preview.pages.js';
export type {
  PageReader,
  PreviewEpisodeInput,
  PreviewPageInput,
  PreviewPageReading,
  PreviewPageStats,
} from './scoring.preview.pages.js';
