import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';

/**
 * The `X-Player-Token` gate of the progress routes (T37 F5, `/tmp/t37-f5-contract.md`
 * §Progresso de episódio).
 *
 * The credential is the player's own `PLAYER_TOKEN` — the same value the api puts in the HLS and
 * thumbnail URLs, sends as `X-Player-Token` when it calls the player, and hands the web inside
 * `PlaybackDTO.playerToken`. Since T38 the player is mounted *in* the tracker, so the report comes
 * from the app's own origin; the header is what makes it the player's word and not any visitor's.
 *
 * The two failures are deliberately distinct, because they mean different things to whoever is
 * wiring the stack:
 *
 * - `503 player_token_unset` — this api has no `PLAYER_TOKEN` configured, so it cannot authenticate
 *   anybody. Reporting it as 401 would send the operator looking for a typo in the player instead of
 *   a missing variable in the compose file.
 * - `401 unauthorized` — the token is configured and the header does not match (or is absent).
 *
 * A configured token is compared verbatim, so an empty header can never match a non-empty token.
 */
export const requirePlayerToken = (
  config: Pick<AppConfig, 'playerToken'>,
  header: string | string[] | undefined,
): void => {
  if (config.playerToken === '') {
    throw new ServiceUnavailableException({ error: 'player_token_unset' });
  }
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string' || raw.trim() !== config.playerToken) {
    throw new UnauthorizedException({ error: 'unauthorized' });
  }
};
