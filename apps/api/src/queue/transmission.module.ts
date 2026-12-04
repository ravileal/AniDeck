import { Global, Module } from '@nestjs/common';
import { TransmissionClient } from './transmission.client.js';
import { TRANSMISSION_PORT } from './transmission.port.js';

/**
 * The download client, as one module so every feature reaches the same instance (T96).
 *
 * The port used to be provided straight in `AppModule`, which is enough for a controller there and
 * invisible to `SeriesModule`: a feature module cannot inject a token its importer never exported,
 * and an `optional` injection then resolves to `null` — the delete would silently report
 * `transmission_not_configured` while a perfectly good client was running.
 *
 * Global for the same reason `AppConfigModule` is: the client is infrastructure, not a feature of
 * the queue. The queue, the watchdog and the series delete all talk to the one Transmission the
 * stack was configured with, and making each feature import a module for a single adapter is how two
 * clients (and two session-id caches) appear where there should be one.
 */
@Global()
@Module({
  providers: [{ provide: TRANSMISSION_PORT, useClass: TransmissionClient }],
  exports: [TRANSMISSION_PORT],
})
export class TransmissionModule {}
