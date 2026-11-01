import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../index.js';
import type { DatabaseContext } from '../index.js';
import { SCORING_PROFILE_KEY } from './settings.repository.js';

/**
 * T11.2: the `settings` table is a plain key/value store. Missing keys read as `null`, a repeated
 * `put` overwrites in place, and `delete` is idempotent — the global scoring profile depends on all
 * three (a reset is a delete, not a default row).
 */

let dir: string;
let context: DatabaseContext;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'anime-tracker-settings-'));
  context = await openDatabase({ path: join(dir, 'test.db'), migrate: true });
});

afterEach(async () => {
  await context.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('KnexSettingsRepository', () => {
  it('answers null for a key that was never written', async () => {
    expect(await context.settings.get('missing.key')).toBeNull();
    expect(await context.settings.get(SCORING_PROFILE_KEY)).toBeNull();
  });

  it('round-trips a value and overwrites the same key in place', async () => {
    await context.settings.put('scoring.profile', '{"first":true}');
    expect(await context.settings.get('scoring.profile')).toBe('{"first":true}');

    await context.settings.put('scoring.profile', '{"second":true}');
    expect(await context.settings.get('scoring.profile')).toBe('{"second":true}');

    const rows = await context.knex('settings').where('key', 'scoring.profile');
    expect(rows).toHaveLength(1);
    expect(typeof rows[0]?.updated_at).toBe('string');
  });

  it('deletes a key and stays quiet when the key is already gone', async () => {
    await context.settings.put('scoring.profile', 'value');
    await context.settings.delete('scoring.profile');
    expect(await context.settings.get('scoring.profile')).toBeNull();

    await expect(context.settings.delete('scoring.profile')).resolves.toBeUndefined();
  });

  it('keeps different keys independent', async () => {
    await context.settings.put('a', '1');
    await context.settings.put('b', '2');
    await context.settings.delete('a');

    expect(await context.settings.get('a')).toBeNull();
    expect(await context.settings.get('b')).toBe('2');
  });
});
