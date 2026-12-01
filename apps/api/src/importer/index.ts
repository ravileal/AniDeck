/**
 * Importer barrel and facade: `ImporterCore` owns the library root, the import mode and the
 * optional media view, and everything below it stays pure or a thin fs layer.
 */

import { placeFile, type ImportMode, type ImportResult, type PlaceOptions } from './copy.js';
import { planImport, type ImportPlan, type PlanImportInput } from './map.js';
import { applyMediaView } from './media-link.js';

export * from './copy.js';
export * from './map.js';
export * from './media-link.js';
export * from './naming.js';

/** The core's slice of the env table, named after the variables it reads. */
export interface ImporterCoreOptions {
  /** `LIBRARY_PATH` — the target root, e.g. `/animes`. */
  readonly libraryPath: string;
  /** `IMPORT_MODE`, default `copy` because the library is NTFS and has no hardlinks. */
  readonly importMode?: ImportMode;
  /** `MEDIA_LINKS_DIR` — the canonical `SxxExx` view; absent disables it. */
  readonly mediaLinksDir?: string;
}

/** Input accepted by the facade: the frozen T6.1 shape minus the root it already knows. */
export type ImporterInput = Omit<PlanImportInput, 'libraryRoot'> & {
  readonly libraryRoot?: string;
};

export class ImporterCore {
  readonly libraryRoot: string;
  readonly mode: ImportMode;

  constructor(private readonly options: ImporterCoreOptions) {
    this.libraryRoot = options.libraryPath;
    this.mode = options.importMode ?? 'copy';
  }

  /** Build a plan against the configured library root (an explicit override still wins). */
  plan(input: ImporterInput): ImportPlan {
    return planImport({ ...input, libraryRoot: input.libraryRoot ?? this.libraryRoot });
  }

  /** Place a plan, then mirror it into the media view when one is configured. */
  async place(plan: ImportPlan, options: Partial<PlaceOptions> = {}): Promise<ImportResult> {
    const result = await placeFile(plan, { mode: options.mode ?? this.mode });
    return applyMediaView(plan, result, this.options.mediaLinksDir);
  }

  /** Convenience for the event layer: plan and place in one call. */
  async import(input: ImporterInput, options: Partial<PlaceOptions> = {}): Promise<ImportResult> {
    return this.place(this.plan(input), options);
  }
}
