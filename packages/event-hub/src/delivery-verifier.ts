import { Inject, Injectable, Logger } from '@nestjs/common';
import { EVENT_HUB_OPTIONS } from './tokens.js';
import type { EventHubOptions } from './options.js';
import { verifyDelivery } from './signature.js';
import type { RawBody } from './signature.js';

/**
 * Verifies inbound delivery signatures (task T4.1).
 *
 * The secret is read once from the module options; an empty secret disables verification and logs a
 * single warning when the provider is instantiated at boot — exactly the "empty = disabled" rule in
 * docs/contracts.md. Every delivery then passes, so a sandbox without a secret still works.
 */
@Injectable()
export class DeliveryVerifier {
  private readonly logger = new Logger(DeliveryVerifier.name);

  constructor(@Inject(EVENT_HUB_OPTIONS) private readonly options: EventHubOptions) {
    if (!this.enabled) {
      this.logger.warn(
        'HUB_SUBSCRIBER_SECRET is empty: delivery signature verification is disabled',
      );
    }
  }

  /** True when a secret is configured and signatures are enforced. */
  get enabled(): boolean {
    return this.options.subscriberSecret.length > 0;
  }

  verify(rawBody: RawBody | null | undefined, signature: string | null | undefined): boolean {
    return verifyDelivery(this.options.subscriberSecret, rawBody, signature);
  }
}
