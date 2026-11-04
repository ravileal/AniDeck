import { DESCRIPTION_PARSER_VERSION } from '@ravileal/anime-tracker-indexers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KnexDescriptionRepository } from '../../src/db/repositories/description.repository.js';
import { createTempDatabase } from './helpers.js';
import type { TempDatabase } from './helpers.js';

/**
 * The release-page cache (T14.1): one immutable row per URL, an LRU clock on `used_at` and a cap
 * that never deletes the rows in use. Runs against a real migrated SQLite file, because the whole
 * point of the table is the conflict behaviour of `put`.
 */

const page = (url: string, text = 'Legendas: PT-BR', files: readonly string[] = ['a.ass']) => ({
  url,
  indexer: 'nyaa',
  text,
  files,
  parserVersion: DESCRIPTION_PARSER_VERSION,
});

describe('KnexDescriptionRepository', () => {
  let temp: TempDatabase;
  let repo: KnexDescriptionRepository;

  beforeEach(async () => {
    temp = await createTempDatabase();
    repo = new KnexDescriptionRepository(temp.context.knex);
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  it('answers null for a page that was never read', async () => {
    expect(await repo.get('https://nyaa.si/view/1')).toBeNull();
  });

  it('round-trips the text and the file list', async () => {
    await repo.put(page('https://nyaa.si/view/1', 'Legendas: PT-BR', ['a.ass', 'b.mkv']));
    const stored = await repo.get('https://nyaa.si/view/1');
    expect(stored).toMatchObject({
      url: 'https://nyaa.si/view/1',
      indexer: 'nyaa',
      text: 'Legendas: PT-BR',
      files: ['a.ass', 'b.mkv'],
    });
  });

  it('overwrites a URL instead of duplicating it', async () => {
    await repo.put(page('https://nyaa.si/view/1', 'primeira'));
    await repo.put(page('https://nyaa.si/view/1', 'segunda'));
    expect((await repo.get('https://nyaa.si/view/1'))?.text).toBe('segunda');
    expect(await repo.count()).toBe(1);
  });

  it('keeps the table under the cap, deleting the least recently used rows', async () => {
    await repo.put(page('https://nyaa.si/view/1'));
    await repo.put(page('https://nyaa.si/view/2'));
    await repo.put(page('https://nyaa.si/view/3'));
    // Touch 1 so the LRU order becomes 2 (oldest), 3, 1.
    await temp.context
      .knex('release_descriptions')
      .where('url', 'https://nyaa.si/view/2')
      .update({ used_at: '2000-01-01T00:00:00.000Z' });

    expect(await repo.prune(2)).toBe(1);
    expect(await repo.get('https://nyaa.si/view/2')).toBeNull();
    expect(await repo.get('https://nyaa.si/view/1')).not.toBeNull();
    expect(await repo.get('https://nyaa.si/view/3')).not.toBeNull();
  });

  it('touches a row without changing its content', async () => {
    await repo.put(page('https://nyaa.si/view/1', 'texto'));
    await temp.context
      .knex('release_descriptions')
      .where('url', 'https://nyaa.si/view/1')
      .update({ used_at: '2000-01-01T00:00:00.000Z' });

    await repo.touch('https://nyaa.si/view/1');

    const row = await temp.context
      .knex('release_descriptions')
      .where('url', 'https://nyaa.si/view/1')
      .first();
    expect(row.text).toBe('texto');
    expect(row.used_at).not.toBe('2000-01-01T00:00:00.000Z');
  });

  it('round-trips the parser version', async () => {
    await repo.put(page('https://nyaa.si/view/1'));
    expect((await repo.get('https://nyaa.si/view/1'))?.parserVersion).toBe(
      DESCRIPTION_PARSER_VERSION,
    );

    // A row inserted without one (every T22.2 row) reads back as version 0.
    await temp.context.knex('release_descriptions').insert({
      url: 'https://nyaa.si/view/2',
      indexer: 'nyaa',
      text: 'Legendas: PT-BR',
      files: '[]',
      file_sizes: '{}',
      fetched_at: '2026-11-04T00:00:00.000Z',
      used_at: '2026-11-04T00:00:00.000Z',
    });
    expect((await repo.get('https://nyaa.si/view/2'))?.parserVersion).toBe(0);
  });

  it('survives a corrupt files cell, losing only the file evidence', async () => {
    await repo.put(page('https://nyaa.si/view/1', 'texto'));
    await temp.context
      .knex('release_descriptions')
      .where('url', 'https://nyaa.si/view/1')
      .update({ files: 'not json' });

    expect(await repo.get('https://nyaa.si/view/1')).toMatchObject({ text: 'texto', files: [] });
  });
});
