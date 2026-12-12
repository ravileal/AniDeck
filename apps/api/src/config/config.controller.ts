import { Controller, Get, Inject } from '@nestjs/common';
import { APP_CONFIG } from './config.module.js';
import type { AppConfig, ImportMode } from './config.js';

/**
 * The non-secret subset of the config that the web UI needs to render itself.
 *
 * Never add `hubSubscriberSecret` or any credential here: the response is public JSON on the same
 * origin as the app, and the contract (docs/contracts.md, `GET /config`) lists exactly these keys.
 */
export interface ConfigResponse {
  libraryPath: string;
  downloadsPath: string;
  hubUrl: string;
  importMode: ImportMode;
  version: string;
  indexers: string[];
}

@Controller('config')
export class ConfigController {
  private readonly config: AppConfig;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.config = config;
  }

  @Get()
  getConfig(): ConfigResponse {
    return {
      libraryPath: this.config.libraryPath,
      downloadsPath: this.config.downloadsPath,
      hubUrl: this.config.hubUrl,
      importMode: this.config.importMode,
      version: this.config.version,
      indexers: [...this.config.indexers],
    };
  }
}
