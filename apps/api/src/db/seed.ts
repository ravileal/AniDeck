import { pathToFileURL } from 'node:url';
import { openDatabase } from './index.js';
import type { DatabaseContext } from './index.js';
import type { NewSeries } from './types.js';

/**
 * Dev seed (plan §8 asks for one alongside the migrations). It only fills an empty database, so it
 * is safe to run twice; it never overwrites user data.
 */

const DEMO_SERIES: NewSeries = {
  anilistId: 104103,
  malId: 40056,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: ['Bloom Into You', 'Yagate Kimi ni Naru'],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: './data/animes/Yagate Kimi ni Naru',
  coverImage: null,
};

export interface SeedResult {
  seeded: boolean;
  seriesId: number | null;
  episodeCount: number;
}

/** Inserts the demo series + its 13 episodes when the database is empty. */
export const seedDemoData = async (context: DatabaseContext): Promise<SeedResult> => {
  const existing = await context.series.count();
  if (existing > 0) return { seeded: false, seriesId: null, episodeCount: 0 };

  const series = await context.series.create(DEMO_SERIES);
  const episodes = await context.episodes.createMany(
    series.id,
    Array.from({ length: 13 }, (_, index) => ({ season: 1, number: index + 1 })),
  );

  return { seeded: true, seriesId: series.id, episodeCount: episodes.length };
};

/** Opens `DB_PATH`, migrates, seeds, and closes — the body of `pnpm nx run api:seed`. */
export const runSeed = async (): Promise<SeedResult> => {
  const context = await openDatabase({ migrate: true });
  try {
    return await seedDemoData(context);
  } finally {
    await context.close();
  }
};

export const isDirectInvocation = (): boolean => {
  const entry = process.argv[1];
  return typeof entry === 'string' && import.meta.url === pathToFileURL(entry).href;
};

if (isDirectInvocation()) {
  const result = await runSeed();
  process.stdout.write(`seed: ${JSON.stringify(result)}\n`);
}
