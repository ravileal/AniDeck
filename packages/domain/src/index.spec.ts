import { describe, expect, it } from 'vitest';
import { DOMAIN_PACKAGE } from './index.js';

describe('domain package', () => {
  it('is wired under its workspace name', () => {
    expect(DOMAIN_PACKAGE).toBe('@ravileal/anime-tracker-domain');
  });
});
