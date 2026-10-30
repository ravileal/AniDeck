import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';

/**
 * Root module. Feature modules (metadata, indexers, queue, importer) are added by the
 * P1/P2/P4 tasks; this skeleton only exposes the health route the gate and the sandbox
 * healthcheck depend on.
 */
@Module({
  controllers: [HealthController],
})
export class AppModule {}
