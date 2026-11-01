#!/bin/sh
":" //; exec node "$0" "$@"
/*
 * Live smoke probe for the AniList metadata client (task T2.1).
 *
 *   bash scripts/probe-anilist.sh "Yagate Kimi ni Naru"
 *   ./scripts/probe-anilist.sh              # defaults to the title above
 *
 * This is the ONLY place in the repository that contacts AniList; the unit tests replay
 * `fixtures/anilist/*.json` instead. It builds `apps/api`, runs the real client against the real
 * API, and prints what AniList actually answered: response size, the full mapped metadata as JSON,
 * and assertions the plan cares about (TV format, 13 episodes for Yagate Kimi ni Naru). It also
 * proves the 30-minute cache from the outside: repeating the search must not add an HTTP request.
 *
 * Polyglot for the same reason as scripts/gate.sh: acceptance calls it through `bash`, the body
 * needs `await import()` against the ESM dist, and the root package is CommonJS (no `type: module`)
 * so Node can execute a `.sh` file. Line 2 makes sh exec node on this same file.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const repoRoot = path.resolve(__dirname, '..');
process.chdir(repoRoot);

const DEFAULT_TITLE = 'Yagate Kimi ni Naru';
const TITLE = (process.argv[2] || DEFAULT_TITLE).trim();

/** Facts recorded in fixtures/anilist/README.md for the default title; only asserted for it. */
const EXPECTED = { episodesTotal: 13, format: 'TV', anilistId: 101573 };

function fail(message) {
  console.log(`PROBE: FAIL ${message}`);
  process.exit(1);
}

const build = spawnSync(
  'pnpm',
  ['-s', 'exec', 'tsc', '-p', 'apps/api/tsconfig.json', '--rootDir', '../..'],
  {
    stdio: 'inherit',
  },
);
if (build.status !== 0) fail('build (tsc -p apps/api/tsconfig.json --rootDir ../..)');
console.log('build: ok (apps/api/dist up to date)');
console.log(`endpoint: https://graphql.anilist.co`);
console.log(`query: ${JSON.stringify(TITLE)}`);

(async () => {
  const mod = await import(
    pathToFileURL(path.join(repoRoot, 'apps/api/dist/apps/api/src/metadata/index.js')).href
  );
  const { AniListClient, AniListError } = mod;

  if (TITLE === '') fail('empty title');

  const client = new AniListClient();
  const started = Date.now();
  const results = await client.search(TITLE, 10);
  const elapsed = Date.now() - started;
  const afterSearch = client.stats;

  console.log(
    `search: HTTP ${afterSearch.lastStatus}, ${afterSearch.lastBytes} bytes, ` +
      `${results.length} result(s) in ${elapsed} ms`,
  );

  const normalized = TITLE.toLowerCase();
  const entry =
    results.find(
      (candidate) =>
        candidate.format === 'TV' && candidate.titleRomaji.toLowerCase() === normalized,
    ) ?? results[0];

  if (entry === undefined) fail(`no result for ${JSON.stringify(TITLE)}`);

  console.log(`id: ${entry.anilistId} (mal: ${entry.malId === null ? 'null' : entry.malId})`);
  console.log(`romaji: ${entry.titleRomaji}`);
  console.log(`episodes: ${entry.episodesTotal}`);
  console.log(`first: ${JSON.stringify(entry)}`);

  const failures = [];
  if (entry.format !== EXPECTED.format) {
    failures.push(`format ${String(entry.format)} !== ${EXPECTED.format}`);
  }
  if (entry.episodesTotal !== EXPECTED.episodesTotal) {
    failures.push(
      `episodesTotal ${String(entry.episodesTotal)} !== ${EXPECTED.episodesTotal}`,
    );
  }
  if (entry.anilistId !== EXPECTED.anilistId) {
    failures.push(`anilistId ${entry.anilistId} !== ${EXPECTED.anilistId}`);
  }
  for (const message of failures) console.log(`assert: FAIL ${message}`);
  if (failures.length > 0) fail(failures[0]);
  console.log(
    `assert: ${EXPECTED.format} with ${EXPECTED.episodesTotal} episodes and id ` +
      `${EXPECTED.anilistId} -> PASS`,
  );

  // By-id lookup of the same media: the path POST /api/v1/series uses.
  const byId = await client.getById(entry.anilistId);
  const afterById = client.stats;
  console.log(
    `byId(${entry.anilistId}): HTTP ${afterById.lastStatus}, ${afterById.lastBytes} bytes, ` +
      `romaji=${JSON.stringify(byId === null ? null : byId.titleRomaji)}, ` +
      `episodes=${byId === null ? 'null' : byId.episodesTotal}`,
  );
  if (byId === null || byId.anilistId !== entry.anilistId) {
    fail(`getById(${entry.anilistId}) did not round-trip`);
  }

  // Cache proof, observed from outside the client: the repeat must not hit the network.
  const beforeRepeat = client.stats.requests;
  const repeated = await client.search(TITLE, 10);
  const afterRepeat = client.stats.requests;
  const cacheHit = afterRepeat === beforeRepeat && repeated.length === results.length;
  console.log(
    `cache: repeat search issued ${afterRepeat - beforeRepeat} request(s); ` +
      `client cache stats ${JSON.stringify(client.cacheStats)} -> ${cacheHit ? 'PASS' : 'FAIL'}`,
  );
  if (!cacheHit) fail('repeat search hit the network instead of the cache');

  console.log('PROBE: PASS');
})().catch((error) => {
  const typed = error !== null && typeof error === 'object' && 'kind' in error;
  const detail = error instanceof Error ? error.message : String(error);
  fail(
    `${typed ? `${error.name} (${String(error.kind)})` : 'unexpected error'}: ${detail}`,
  );
});
