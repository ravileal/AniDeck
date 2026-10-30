import type { EventHubClient } from '@ravileal/event-hub';

/**
 * Configuration of the event-hub module (task T4.1).
 *
 * Resolution order for every value (first non-empty wins):
 *   1. the object passed to `EventHubModule.forRoot(config)`;
 *   2. the app's typed `APP_CONFIG` provider (`hubUrl`, `hubSubscriberSecret`), when T1.3 is present;
 *   3. the environment (`HUB_URL` / `HUB_SUBSCRIBER_SECRET`);
 *   4. the default from docs/contracts.md §Runtime configuration.
 *
 * Step 2 and 3 are what let later feature branches import the module before/after the api's config
 * module lands, without changing this package.
 */

/** The subset of the api's `AppConfig` this module reads. Structural, so no cross-package import. */
export interface EventHubConfigSource {
  readonly hubUrl?: string;
  readonly hubSubscriberSecret?: string;
}

/** Argument accepted by `EventHubModule.forRoot`. */
export interface EventHubModuleConfig {
  /** Hub base URL; defaults to `HUB_URL`, then `http://127.0.0.1:8095`. */
  hubUrl?: string;
  /** HMAC secret for inbound deliveries; empty disables verification. */
  subscriberSecret?: string;
  /** When true a failed publish throws instead of returning `eventId: null`. Default false. */
  strict?: boolean;
  /** Injectable fetch (tests, custom agents); defaults to the client's global fetch. */
  fetch?: typeof fetch;
  /** Pre-built client (tests); when set, `hubUrl`/`fetch` are ignored. */
  client?: EventHubClient;
}

/** Fully resolved options; both the publisher and the verifier read this object. */
export interface EventHubOptions {
  readonly hubUrl: string;
  readonly subscriberSecret: string;
  readonly strict: boolean;
  readonly fetch?: typeof fetch;
}

export const DEFAULT_HUB_URL = 'http://127.0.0.1:8095';

/**
 * The api's DI token for its frozen config object. Duplicated on purpose: importing
 * `apps/api` from a library would invert the dependency, and Nest matches string tokens by value.
 */
export const APP_CONFIG_TOKEN = 'ANIME_TRACKER_APP_CONFIG';

const firstNonEmpty = (...values: readonly (string | undefined)[]): string | undefined => {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed !== undefined && trimmed.length > 0) return trimmed;
  }
  return undefined;
};

const parseStrict = (value: string | undefined): boolean => {
  const normalised = value?.trim().toLowerCase();
  return normalised === '1' || normalised === 'true' || normalised === 'yes';
};

/** Resolves the three config sources into the frozen object the providers consume. */
export function resolveEventHubOptions(
  config: EventHubModuleConfig = {},
  appConfig?: EventHubConfigSource,
  env: Readonly<Record<string, string | undefined>> = {},
): EventHubOptions {
  const hubUrl = firstNonEmpty(config.hubUrl, appConfig?.hubUrl, env['HUB_URL']) ?? DEFAULT_HUB_URL;
  const subscriberSecret =
    firstNonEmpty(
      config.subscriberSecret,
      appConfig?.hubSubscriberSecret,
      env['HUB_SUBSCRIBER_SECRET'],
    ) ?? '';

  return Object.freeze({
    hubUrl: hubUrl.replace(/\/+$/, ''),
    subscriberSecret,
    strict: config.strict ?? parseStrict(env['HUB_STRICT']),
    ...(config.fetch === undefined ? {} : { fetch: config.fetch }),
  });
}
