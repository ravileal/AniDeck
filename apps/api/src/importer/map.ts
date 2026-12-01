/**
 * Torrent file list -> episode plan: the public surface.
 *
 * The shapes live in `map.types.ts`, the sample rules in `map.samples.ts` and the planner itself in
 * `map.plan.ts`. This module stays the one import site (`planImport`, `ImportPlan`, `isVideoFile`,
 * `VIDEO_EXTENSIONS`, `SAMPLE_MIN_BYTES`) so the importer, the library scan and the specs keep a
 * stable path.
 */

export * from './map.types.js';
export { SAMPLE_MIN_BYTES, VIDEO_EXTENSIONS, isVideoFile, samplePathsOf } from './map.samples.js';
export { planImport } from './map.plan.js';
