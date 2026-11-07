/**
 * Hub activity port (T28.5).
 *
 * The watchdog used to own its own clock (`setInterval` inside the api). The clock now belongs to
 * the event-hub: an `activity` publishes a tick every 60 s on `torrent.watchdog.tick`, a `webhook`
 * subscriber delivers that tick to the api, and the api pauses the activity when nothing is in
 * flight and resumes it when a download is queued. This port is the only thing the api does to that
 * activity — a state change, never a schedule edit, so the cadence stays in the topology file where
 * every other clock of the stack already lives.
 *
 * `setActive` answers `true` only when the hub accepted the new state. A hub problem is not an
 * exception here: a grab that already enqueued a row must not fail because the clock could not be
 * resumed, so the caller logs and lets the next event retry.
 */

/** DI token; inject with `@Inject(HUB_ACTIVITY_PORT)`. */
export const HUB_ACTIVITY_PORT = 'ANIME_TRACKER_HUB_ACTIVITY_PORT';

export interface HubActivityPort {
  /** `true` = resumed (active), `false` = paused. Never throws. */
  setActive(slug: string, active: boolean): Promise<boolean>;
}
