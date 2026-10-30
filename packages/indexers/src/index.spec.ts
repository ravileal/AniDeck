import { describe, expect, it } from 'vitest';
import { INDEXERS_PACKAGE } from './index.js';

describe('indexers package', () => {
  it('is wired under its workspace name', () => {
    expect(INDEXERS_PACKAGE).toBe('@ravileal/anime-tracker-indexers');
  });
});
