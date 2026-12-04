import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { LibraryScanError, LibraryScanService } from './library-scan.service.js';
import type { LibraryScanResult } from './library-scan.service.js';

/**
 * The boot scan (T91): adopt the library that is already on disk when the api starts.
 *
 * A stack pointed at a folder full of anime used to answer "nothing to play" until an operator ran
 * `POST /api/v1/library/scan` by hand — the files were all there, the database knew none of them.
 * This is the trigger that closes that gap: one `LibraryScanService.scan({ adopt: true })` at boot,
 * through the same use case the route runs, so there is no second implementation to drift.
 *
 * Three properties the boot depends on:
 *
 *   - **It never blocks the process.** `onApplicationBootstrap` fires *before* the HTTP server
 *     starts listening, so the hook only starts the run and returns; `/health` answers while the
 *     scan walks the tree, which is what the compose healthcheck's boot order relies on.
 *   - **It runs once.** `start()` is memoised, so a second call (a test, a future rescan hook)
 *     awaits the run in flight instead of launching another pass; and the scan itself is idempotent
 *     across restarts — the second boot finds every series and link already written.
 *   - **It cannot fail the boot.** A missing `LIBRARY_PATH` (a fresh install), an unreadable folder
 *     or a database error is one warning line; the api keeps serving.
 */
@Injectable()
export class LibraryBootScanService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LibraryBootScanService.name);
  /** The one run of this process; `start` answers it however many times it is called. */
  private run: Promise<LibraryScanResult | null> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(LibraryScanService) private readonly scan: LibraryScanService,
  ) {}

  /** Nest's hook: start, never await. See the class doc for why the boot must not wait. */
  onApplicationBootstrap(): void {
    void this.start();
  }

  /**
   * Starts the boot scan, or answers the run already in flight. The promise never rejects: every
   * failure is logged and reported as `null`, so `void this.start()` in the hook cannot become an
   * unhandled rejection.
   */
  start(): Promise<LibraryScanResult | null> {
    this.run ??= this.scanOnce();
    return this.run;
  }

  private async scanOnce(): Promise<LibraryScanResult | null> {
    if (!this.config.libraryScanOnBoot) {
      this.logger.log('library boot scan disabled by LIBRARY_SCAN_ON_BOOT=0');
      return null;
    }

    const startedAt = Date.now();
    this.logger.log(`library boot scan started on ${this.config.libraryPath}`);
    try {
      // `adopt: true` is what makes a stack pointed at an unknown folder useful: a folder no series
      // answers becomes one, titled after itself when AniList cannot describe it.
      const result = await this.scan.scan({ adopt: true });
      this.report(result, Date.now() - startedAt);
      return result;
    } catch (error) {
      // A missing root is the normal state of a fresh install; anything else is still a warning,
      // never a failed boot.
      const reason = error instanceof LibraryScanError ? error.code : describe(error);
      this.logger.warn(
        `library boot scan did not run (${reason}); the library stays as the database knows it`,
      );
      return null;
    }
  }

  /** The operator's line: the four numbers the run produced, and how long it took. */
  private report(result: LibraryScanResult, elapsedMs: number): void {
    const pending = result.adopted.filter((entry) => entry.metadataPending).length;
    this.logger.log(
      `library boot scan finished in ${elapsedMs} ms: ${result.scanned} file(s) scanned, ` +
        `${result.registered} linked, ${result.skipped} skipped, ${result.ambiguous.length} ambiguous, ` +
        `${result.adopted.length} series adopted` +
        (pending === 0 ? '' : ` (${pending} with metadata pending)`),
    );
  }
}

/** Message of an unknown thrown value, for the boot warning. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
