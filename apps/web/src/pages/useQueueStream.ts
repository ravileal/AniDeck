import { useQueueStreamConnection } from './queueStreamConnection';
import type { QueueStream } from './queueStreamConnection';

/**
 * The queue screen's stream, as the page calls it.
 *
 * The queue page lets `EventSource` own its reconnect, so this wrapper opens the connection with no
 * retry ladder. The series screen, which has to survive a transport failure while a download is on
 * screen, calls `useQueueStreamConnection` itself with the api's declared backoff.
 */
export function useQueueStream(generation = 0): QueueStream {
  return useQueueStreamConnection(generation);
}

export type { QueueStream } from './queueStreamConnection';
