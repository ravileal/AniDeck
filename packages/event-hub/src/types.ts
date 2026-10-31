/**
 * Public types of the event-hub Nest module (task T4.1).
 *
 * The topics below are the contract from plan §5, on top of the hub's existing set. Payloads are
 * snake_case on the wire (docs/contracts.md §Hub event payloads); these types only describe the
 * envelope the module moves around, never the payload shape.
 */

/** Topics the app publishes or consumes (plan §5). */
export type AppTopic =
  | 'download.queued'
  | 'download.completed'
  | 'episode.grabbed'
  | 'media.added'
  | 'media.imported'
  | 'file.removed'
  | 'series.removed'
  | 'download.files-selected';

/** Envelope the hub attaches to a delivery (`X-Event-Hub-*` headers, plan §5). */
export interface DeliveryMeta {
  /** `X-Event-Hub-Event` — the hub's event row id. */
  eventId: number;
  /** `X-Event-Hub-Attempt` — 1-based delivery attempt; the hub retries on non-2xx. */
  attempt: number;
  /** Topic this delivery belongs to (known by the controller, the hub sends no topic header). */
  topic: AppTopic;
}

/** Options accepted by `EventPublisher.publish`; the hub deduplicates on this key. */
export interface PublishOptions {
  /** `download_id` for queue events, `series:<id>:added` / `import:<download_id>` otherwise. */
  idempotencyKey: string;
}

/** Result of one publish attempt. `eventId` is null when the hub could not be reached. */
export interface PublishResult {
  /** `AcceptedEvent.id`; null on an outage (the caller decides whether to retry later). */
  eventId: number | null;
  /** HTTP status: 202 fresh, 200 duplicate, 0 for a network failure. */
  status: number;
}

/**
 * DI port for producers (`EventPublisher` in production, `NoopEventPublisher` or a fake in tests).
 * The publisher is registered under `EVENT_PUBLISHER` *and* its own class token.
 */
export interface EventPublisherPort {
  publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult>;
}

/** What a `SubscriberController.handle` may return; anything not an object becomes `{ok:true}`. */
export type SubscriberResult = Record<string, unknown> | void;
