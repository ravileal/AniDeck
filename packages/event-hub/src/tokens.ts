/** DI tokens shared by the module and its consumers (task T4.1). */

/** Resolved `EventHubOptions` object. */
export const EVENT_HUB_OPTIONS = Symbol('ANIME_TRACKER_EVENT_HUB_OPTIONS');

/** The `EventHubClient` instance wrapping the hub HTTP API. */
export const EVENT_HUB_CLIENT = Symbol('ANIME_TRACKER_EVENT_HUB_CLIENT');

/** `EventPublisherPort` token — inject this when the publisher should be replaceable in tests. */
export const EVENT_PUBLISHER = Symbol('ANIME_TRACKER_EVENT_PUBLISHER');
