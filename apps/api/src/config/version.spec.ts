import { afterEach, describe, expect, it } from 'vitest';
import { FALLBACK_VERSION, readApiVersion } from './version.js';

describe('readApiVersion', () => {
  const original = process.env.APP_VERSION;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.APP_VERSION;
    } else {
      process.env.APP_VERSION = original;
    }
  });

  it('prefers APP_VERSION from the environment (baked into the image at build time)', () => {
    process.env.APP_VERSION = 'v1.11.0';
    expect(readApiVersion()).toBe('v1.11.0');
  });

  it('falls back to package.json when APP_VERSION is not set', () => {
    delete process.env.APP_VERSION;
    const version = readApiVersion();
    // Source layout resolves apps/api/package.json; the value is a non-empty string.
    expect(typeof version).toBe('string');
    expect(version.length).toBeGreaterThan(0);
  });

  it('ignores an empty APP_VERSION and falls back to package.json', () => {
    process.env.APP_VERSION = '   ';
    const version = readApiVersion();
    expect(version).not.toBe('   ');
    expect(version.length).toBeGreaterThan(0);
  });
});
