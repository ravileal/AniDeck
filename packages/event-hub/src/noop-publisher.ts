import type { AppTopic, EventPublisherPort, PublishOptions, PublishResult } from './types.js';

/** One call recorded by {@link NoopEventPublisher}, so tests can assert on the payload. */
export interface NoopPublishCall {
  topic: AppTopic;
  payload: unknown;
  options: PublishOptions;
}

/**
 * Publisher for unit tests of other modules (task T4.1): records every call and returns a
 * configurable accepted result. It never touches the network.
 *
 * ```ts
 * const publisher = new NoopEventPublisher();
 * expect(publisher.calls).toHaveLength(0);
 * ```
 */
export class NoopEventPublisher implements EventPublisherPort {
  readonly calls: NoopPublishCall[] = [];

  private result: PublishResult;

  constructor(result: PublishResult = { eventId: null, status: 202 }) {
    this.result = result;
  }

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    this.calls.push({ topic, payload, options: { ...options } });
    return { ...this.result };
  }

  /** Changes what subsequent calls return (e.g. simulate a hub outage with `{eventId:null,status:0}`). */
  setResult(result: PublishResult): void {
    this.result = result;
  }
}
