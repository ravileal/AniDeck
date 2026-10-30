/**
 * Event-hub integration barrel (task T4.1).
 *
 * The Nest module, publisher, HMAC verifier and subscriber base for
 * `@ravileal/event-hub@1.3.1`. Topic names are the contract from plan §5.
 */
export const EVENT_HUB_PACKAGE = '@ravileal/anime-tracker-event-hub';

export { DeliveryVerifier } from './delivery-verifier.js';
export { EventHubModule } from './event-hub.module.js';
export { NoopEventPublisher } from './noop-publisher.js';
export type { NoopPublishCall } from './noop-publisher.js';
export { APP_CONFIG_TOKEN, DEFAULT_HUB_URL, resolveEventHubOptions } from './options.js';
export type { EventHubConfigSource, EventHubModuleConfig, EventHubOptions } from './options.js';
export { EventPublisher } from './publisher.js';
export { RawBodyMiddleware, rawBodyOptions, readRawBody } from './raw-body.js';
export type { SubscriberRequest } from './raw-body.js';
export { verifyDelivery } from './signature.js';
export type { RawBody } from './signature.js';
export { SubscriberController } from './subscriber.controller.js';
export { EVENT_HUB_CLIENT, EVENT_HUB_OPTIONS, EVENT_PUBLISHER } from './tokens.js';
export type {
  AppTopic,
  DeliveryMeta,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
  SubscriberResult,
} from './types.js';
