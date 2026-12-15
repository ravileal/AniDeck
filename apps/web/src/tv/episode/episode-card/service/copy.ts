/**
 * The one sentence the card and the series screen speak while the player is being prepared (T87).
 *
 * It lives here, beside the slice of the action service that paints the wait, so the orb, the play
 * label and the watch hook all read the same words — a screen must not be able to drift a "…" into
 * one of them while the others keep the original.
 */
export const PREPARING_PLAYER_COPY = 'Preparando o player…';
