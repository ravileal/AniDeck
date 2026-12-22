import { mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlayerFileIdentity } from './player.port.js';
import { fileIdentityOf } from './player.probes.js';

/**
 * Spec 60, the half of the fix that lives in the probe: the identity recorded for a verdict must
 * carry an integral `mtimeMs`, so the value persisted in `episode_files.playback_mtime` round-trips
 * through the storage without losing the last float64 bit (measured deviation: 1 ULP =
 * 0.000244140625 ms at the 2^40 magnitude). The comparison half is pinned in
 * `player.failures.spec.ts`.
 */
describe('fileIdentityOf — the recorded identity (spec 60)', () => {
  let root: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'anideck-identity-')));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const identityOf = (path: string): PlayerFileIdentity => {
    const identity = fileIdentityOf(root, path);
    if (identity === null) throw new Error(`expected a file identity for ${path}`);
    return identity;
  };

  it('records an integral mtimeMs, so the persisted value round-trips without loss', () => {
    const path = join(root, 'E03.mkv');
    writeFileSync(path, 'video');
    // A fractional mtime is the whole point: the storage round-trip only bites on fractions.
    utimesSync(path, 1796403139.0, 1796403139.380123);
    const stats = statSync(path);
    expect(stats.mtimeMs % 1).not.toBe(0); // the fixture really is fractional

    const identity = identityOf(path);
    expect(Number.isInteger(identity.mtimeMs)).toBe(true);
    expect(identity.mtimeMs).toBe(Math.round(stats.mtimeMs));
  });

  it('carries the canonical path and the real size', () => {
    const path = join(root, 'E10.mkv');
    writeFileSync(path, 'video-bytes');

    const identity = identityOf(path);
    expect(identity.path).toBe(realpathSync(path));
    expect(identity.size).toBe(11);
  });

  it('is stable across calls for an unchanged file', () => {
    const path = join(root, 'stable.mkv');
    writeFileSync(path, 'video');

    expect(identityOf(path)).toEqual(identityOf(path));
  });

  it('answers null for a missing file, a directory and a path outside the library', () => {
    expect(fileIdentityOf(root, join(root, 'ghost.mkv'))).toBeNull();
    expect(fileIdentityOf(root, root)).toBeNull();
    expect(fileIdentityOf(root, '/etc/hostname')).toBeNull();
  });
});
