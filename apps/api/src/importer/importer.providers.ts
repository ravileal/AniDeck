import type { Provider } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { IMPORT_PORT } from '../queue/importer.port.js';
import { ImportBlocklist } from './importer.blocklist.js';
import { ImportFiles } from './importer.files.js';
import { DownloadLocator } from './importer.location.js';
import { ImportPublisher } from './importer.publish.js';
import { ImportRecorder } from './importer.recorder.js';
import { ImporterService } from './importer.service.js';
import { ImportSource } from './importer.source.js';
import { ImporterCore } from './index.js';

/**
 * `ImporterCore` owns the library root and the import mode (T6.1) and is not a Nest service: it is
 * a plain object built from config, and it must stay testable without a container. The factory is
 * the only place that turns the config row into it.
 */
export const importerCoreProvider: Provider = {
  provide: ImporterCore,
  useFactory: (config: AppConfig) =>
    new ImporterCore({ libraryRoot: config.libraryPath, mode: config.importMode }),
  inject: [APP_CONFIG],
};

/**
 * The importer's providers (T6.2): the port and one module per question it asks — the item's rows,
 * the files on disk, the location, the rows/event/refusal it writes, and the plan/place core. Kept
 * together here so `AppModule` wires the port with one entry instead of six.
 */
export const IMPORTER_PROVIDERS: Provider[] = [
  ImportSource,
  ImportFiles,
  DownloadLocator,
  ImportPublisher,
  ImportBlocklist,
  ImportRecorder,
  importerCoreProvider,
  { provide: IMPORT_PORT, useClass: ImporterService },
];
