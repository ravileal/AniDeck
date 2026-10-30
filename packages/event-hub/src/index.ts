/**
 * Event-hub barrel. The Nest module, publisher and HMAC-verified subscriber controller
 * land in T4.1 (phase P4). The topic names below are the contract from plan §5.
 */
export const EVENT_HUB_PACKAGE = '@ravileal/anime-tracker-event-hub';

/** Topics the app publishes or consumes (plan §5, on top of the hub's existing set). */
export type AppTopic =
  | 'download.queued'
  | 'download.completed'
  | 'episode.grabbed'
  | 'media.added'
  | 'media.imported'
  | 'file.removed'
  | 'series.removed';
