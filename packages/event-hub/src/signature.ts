import { verifyDeliverySignature } from '@ravileal/event-hub';

/** Raw request bytes: a `Buffer` from Nest's `rawBody` option, or the exact string received. */
export type RawBody = string | Uint8Array;

/**
 * Verifies a delivery signature (task T4.1) with the hub client's timing-safe implementation.
 *
 * An empty secret means verification is disabled: the hub is running without a subscriber secret,
 * so every delivery is accepted (`true`) — this mirrors docs/contracts.md ("empty = verification
 * disabled"). A configured secret with no raw body can never verify and returns `false`.
 */
export function verifyDelivery(
  secret: string,
  rawBody: RawBody | null | undefined,
  signature: string | null | undefined,
): boolean {
  if (secret.length === 0) return true;
  if (rawBody === null || rawBody === undefined) return false;
  return verifyDeliverySignature(secret, rawBody, signature);
}
