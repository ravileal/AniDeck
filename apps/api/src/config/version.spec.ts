import { describe, expect, it } from 'vitest';
import { normalizeVersion, readApiVersion, resolveApiVersion } from './version.js';

describe('normalizeVersion', () => {
  it('accepts plain semver and strips the release-tag leading v', () => {
    expect(normalizeVersion('1.12.4')).toBe('1.12.4');
    expect(normalizeVersion(' v1.12.4 ')).toBe('1.12.4');
    expect(normalizeVersion('v1.12.0-beta.2')).toBe('1.12.0-beta.2');
    expect(normalizeVersion('1.12.0+sha.abcdef')).toBe('1.12.0+sha.abcdef');
  });

  it('rejects blank, sha-only and malformed values', () => {
    expect(normalizeVersion('   ')).toBeNull();
    expect(normalizeVersion('latest')).toBeNull();
    expect(normalizeVersion('abc1234')).toBeNull();
    expect(normalizeVersion('1.2')).toBeNull();
    expect(normalizeVersion('v1.12.4 extra')).toBeNull();
  });
});

describe('readApiVersion', () => {
  it('prefers APP_VERSION from the environment and normalizes it', () => {
    expect(readApiVersion({ APP_VERSION: 'v1.11.0' })).toBe('1.11.0');
    expect(readApiVersion({ APP_VERSION: '1.11.0' })).toBe('1.11.0');
  });

  it('falls back to package.json when APP_VERSION is absent or blank', () => {
    for (const env of [{}, { APP_VERSION: '' }, { APP_VERSION: '   ' }]) {
      const version = readApiVersion(env);
      expect(version).toMatch(/^\d+\.\d+\.\d+/);
      expect(resolveApiVersion(env).source).toBe('package.json');
    }
  });

  it('reports a problem for a non-semver APP_VERSION instead of silently keeping it', () => {
    const resolution = resolveApiVersion({ APP_VERSION: 'latest' });
    expect(resolution.problem).toMatch(/APP_VERSION must be a semantic version/);
    expect(resolution.version).not.toBe('latest');
    expect(resolution.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
