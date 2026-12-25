import { SYSTEM_UNREF_CLOCK } from '../common/unref-clock.js';
import type { UnrefClock } from '../common/unref-clock.js';

/** Injectable clock/timer seam, the same shape as the outbox clock, so tests are deterministic. */
export type TranslationClock = UnrefClock;

export const SYSTEM_TRANSLATION_CLOCK: TranslationClock = SYSTEM_UNREF_CLOCK;
export const TRANSLATION_CLOCK = 'ANIDECK_TRANSLATION_CLOCK';
export const TRANSLATOR_LEASE_NAME = 'translator';
