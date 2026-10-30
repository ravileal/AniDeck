import { describe, expect, it } from 'vitest';
import { EVENT_HUB_PACKAGE } from './index.js';

describe('event-hub package', () => {
  it('is wired under its workspace name', () => {
    expect(EVENT_HUB_PACKAGE).toBe('@ravileal/anime-tracker-event-hub');
  });
});
