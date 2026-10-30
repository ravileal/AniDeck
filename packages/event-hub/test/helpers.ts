import { EventHubClient } from '@ravileal/event-hub';
import { EventPublisher } from '../src/publisher.js';
import { resolveEventHubOptions } from '../src/options.js';
import type { EventHubModuleConfig } from '../src/options.js';

/** `Response` with a JSON body, what the hub client expects to parse. */
export const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** The hub's `AcceptedEvent` body. */
export const acceptedEvent = (id: number, duplicate = false): unknown => ({
  id,
  deliveries_created: duplicate ? 0 : 1,
  duplicado: duplicate,
});

export const createPublisher = (
  fetchImpl: typeof fetch,
  config: EventHubModuleConfig = {},
): EventPublisher => {
  const options = resolveEventHubOptions({ hubUrl: 'http://hub.test', ...config }, undefined, {});
  return new EventPublisher(
    new EventHubClient({ baseUrl: options.hubUrl, fetch: fetchImpl }),
    options,
  );
};

/** The subset of vitest's mock API these helpers need, without importing vitest in a helper file. */
interface FetchMock {
  mock: { calls: Array<[unknown, RequestInit | undefined]> };
}

/** Reads the request init of the n-th fetch call. */
export const requestInit = (fetchImpl: FetchMock, index = 0): RequestInit | undefined =>
  fetchImpl.mock.calls[index]?.[1];

export const requestUrl = (fetchImpl: FetchMock, index = 0): string =>
  String(fetchImpl.mock.calls[index]?.[0]);
