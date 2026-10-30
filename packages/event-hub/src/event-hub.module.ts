import { Module } from '@nestjs/common';
import type { DynamicModule, FactoryProvider, Provider } from '@nestjs/common';
import { EventHubClient } from '@ravileal/event-hub';
import { DeliveryVerifier } from './delivery-verifier.js';
import { APP_CONFIG_TOKEN, resolveEventHubOptions } from './options.js';
import type { EventHubConfigSource, EventHubModuleConfig, EventHubOptions } from './options.js';
import { EventPublisher } from './publisher.js';
import { EVENT_HUB_CLIENT, EVENT_HUB_OPTIONS, EVENT_PUBLISHER } from './tokens.js';

/**
 * Nest module over `@ravileal/event-hub@1.3.1` (task T4.1): publishing with idempotency keys and
 * HMAC-verified subscriber controllers.
 *
 * ```ts
 * imports: [EventHubModule.forRoot({})] // config from APP_CONFIG, then HUB_URL/HUB_SUBSCRIBER_SECRET
 * ```
 *
 * The module is global: feature modules get `EventPublisher` / `EVENT_PUBLISHER` /
 * `DeliveryVerifier` without re-importing it. `rawBodyOptions` (from `raw-body.ts`) still has to be
 * passed to `NestFactory.create` by the app bootstrap, otherwise the subscriber base cannot verify
 * signatures.
 */
@Module({})
export class EventHubModule {
  static forRoot(config: EventHubModuleConfig = {}): DynamicModule {
    const optionsProvider: FactoryProvider<EventHubOptions> = {
      provide: EVENT_HUB_OPTIONS,
      // APP_CONFIG exists once T1.3 is on the branch; optional so the module also works before it.
      inject: [{ token: APP_CONFIG_TOKEN, optional: true }],
      useFactory: (appConfig?: EventHubConfigSource): EventHubOptions =>
        resolveEventHubOptions(config, appConfig, process.env),
    };

    const clientProvider: FactoryProvider<EventHubClient> = {
      provide: EVENT_HUB_CLIENT,
      inject: [EVENT_HUB_OPTIONS],
      useFactory: (options: EventHubOptions): EventHubClient =>
        config.client ??
        new EventHubClient({
          baseUrl: options.hubUrl,
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        }),
    };

    const providers: Provider[] = [
      optionsProvider,
      clientProvider,
      DeliveryVerifier,
      EventPublisher,
      { provide: EVENT_PUBLISHER, useExisting: EventPublisher },
    ];

    return {
      module: EventHubModule,
      global: true,
      providers,
      exports: [EventPublisher, DeliveryVerifier, EVENT_PUBLISHER],
    };
  }
}
