/**
 * Importer barrel and facade.
 *
 * `ImporterCore` is the only object the queue/event layer needs: it owns the library root and the
 * import mode, turns a file list into a plan and places that plan. Everything below it stays pure
 * (`map.ts`, `naming.ts`) or is a thin fs layer (`copy.ts`) so both parts can be tested alone.
 */

import { placeFile } from './copy.js';
import type { ImportMode, ImportResult, PlaceOptions } from './copy.js';
import { planImport } from './map.js';
import type { ImportPlan, PlanImportInput } from './map.js';

export * from './copy.js';
export * from './map.js';
export * from './naming.js';

export interface ImporterCoreOptions {
  /** `LIBRARY_PATH` — the target root, e.g. `/animes`. */
  readonly libraryRoot: string;
  /** `IMPORT_MODE`, default `copy` because the library is NTFS and has no hardlinks. */
  readonly mode?: ImportMode;
}

/** Input accepted by the facade: the frozen T6.1 shape minus the root it already knows. */
export type ImporterInput = Omit<PlanImportInput, 'libraryRoot'> & {
  readonly libraryRoot?: string;
};

export class ImporterCore {
  readonly libraryRoot: string;
  readonly mode: ImportMode;

  constructor(options: ImporterCoreOptions) {
    this.libraryRoot = options.libraryRoot;
    this.mode = options.mode ?? 'copy';
  }

  /** Build a plan against the configured library root (an explicit override still wins). */
  plan(input: ImporterInput): ImportPlan {
    return planImport({
      ...input,
      libraryRoot: input.libraryRoot ?? this.libraryRoot,
    });
  }

  /** Place an already-built plan; `options.mode` overrides the configured mode for one call. */
  place(plan: ImportPlan, options: Partial<PlaceOptions> = {}): Promise<ImportResult> {
    return placeFile(plan, { mode: options.mode ?? this.mode });
  }

  /** Convenience for the event layer: plan and place in one call. */
  async import(input: ImporterInput, options: Partial<PlaceOptions> = {}): Promise<ImportResult> {
    return this.place(this.plan(input), options);
  }
}
