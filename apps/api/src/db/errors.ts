/** Errors raised by the persistence layer; HTTP mapping is a later phase's job. */

/** `series.anilist_id` is unique — `POST /api/v1/series` turns this into 409 `already_tracked`. */
export class DuplicateAnilistIdError extends Error {
  readonly anilistId: number;

  constructor(anilistId: number) {
    super(`series with anilist_id ${anilistId} already exists`);
    this.name = 'DuplicateAnilistIdError';
    this.anilistId = anilistId;
  }
}

/** Raised before any write when a state outside the plan's enum reaches the queue repository. */
export class InvalidQueueStateError extends Error {
  readonly state: unknown;

  constructor(state: unknown) {
    super(`invalid queue state: ${String(state)}`);
    this.name = 'InvalidQueueStateError';
    this.state = state;
  }
}
