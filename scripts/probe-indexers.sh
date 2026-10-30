#!/bin/sh
":" //; exec node "$0" "$@"
/*
 * Live smoke probe for the indexer adapters (Nyaa / TokyoTosho).
 *
 *   bash scripts/probe-indexers.sh "Yagate Kimi ni Naru"
 *   ./scripts/probe-indexers.sh            # defaults to the title above
 *
 * Builds `packages/indexers` (tsc) and runs the real adapters against the real feeds, printing the
 * item count per indexer plus the count recorded in `fixtures/rss/README.md`, so a drifting feed is
 * visible instead of silently "adjusting" the baseline. Exit code is 0 only when every indexer
 * answered and met the >= 50 items the plan expects for a popular title.
 *
 * Polyglot for the same reason as scripts/gate.sh: acceptance calls it through `bash`, the body
 * needs `await import()` against the ESM dist, and the root package is CommonJS (no `type: module`)
 * so Node can execute a `.sh` file. Line 2 makes sh exec node on this same file; Node sees the line
 * as a string expression plus a comment.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const repoRoot = path.resolve(__dirname, '..');
process.chdir(repoRoot);

const DEFAULT_TITLE = 'Yagate Kimi ni Naru';
const TITLE = (process.argv[2] || DEFAULT_TITLE).trim();
const MIN_ITEMS = 50;

/** Item counts of the untruncated captures, from fixtures/rss/README.md (2026-10-30). */
const RECORDED = { nyaa_1_2: 75, nyaa_1_3: 75, tokyotosho: 73 };

function fail(message) {
  console.log(`PROBE: FAIL ${message}`);
  process.exit(1);
}

function short(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > 92 ? `${flat.slice(0, 92)}…` : flat;
}

const build = spawnSync('pnpm', ['-s', 'exec', 'tsc', '-p', 'packages/indexers/tsconfig.json'], {
  stdio: 'inherit',
});
if (build.status !== 0) fail('build (tsc -p packages/indexers/tsconfig.json)');
console.log(`build: ok (dist/ up to date)`);
console.log(`title: ${JSON.stringify(TITLE)}`);

(async () => {
  const mod = await import(
    pathToFileURL(path.join(repoRoot, 'packages/indexers/dist/index.js')).href
  );
  const { getIndexers, IndexerUnavailableError } = mod;

  if (TITLE === '') fail('empty title');

  const [nyaa, tokyotosho] = getIndexers(['nyaa', 'tokyotosho']);
  const counts = {};
  const failures = [];

  async function run(label, adapter, query) {
    const started = Date.now();
    try {
      const releases = await adapter.search(query);
      const elapsed = Date.now() - started;
      counts[label] = releases.length;
      const withHash = releases.filter((release) => release.infoHash !== null).length;
      const withSeeders = releases.filter((release) => typeof release.seeders === 'number').length;
      const withTorrent = releases.filter((release) => release.torrentUrl !== null).length;
      console.log(
        `${label}: ${releases.length} items in ${elapsed} ms ` +
          `(infohash=${withHash} seeders=${withSeeders} torrentUrl=${withTorrent})`,
      );
      const first = releases[0];
      if (first !== undefined) {
        console.log(
          `  first: ${short(first.title)} | size=${first.size} seeders=${first.seeders} ` +
            `hash=${first.infoHash} torch=${first.torrentUrl}`,
        );
      }
      return releases;
    } catch (error) {
      const typed = error instanceof IndexerUnavailableError;
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`${label}: ${typed ? 'IndexerUnavailableError' : 'unexpected error'} ${detail}`);
      console.log(`${label}: FAILED ${detail}`);
      return null;
    }
  }

  // Nyaa: one request per category (the RSS endpoint refuses a comma-joined `c`), then the merge.
  const perCategory = [];
  for (const category of ['1_3', '1_2']) {
    const releases = await run(`nyaa[${category}]`, nyaa, { title: TITLE, categories: [category] });
    if (releases !== null) perCategory.push(releases.length);
  }
  const merged = await run(`nyaa (merged 1_3+1_2)`, nyaa, {
    title: TITLE,
    categories: ['1_3', '1_2'],
  });
  if (merged !== null) {
    const dropped = perCategory.reduce((sum, n) => sum + n, 0) - merged.length;
    console.log(`  merge: ${dropped} duplicate guid(s) dropped across categories`);
  }

  await run('tokyotosho', tokyotosho, { title: TITLE, categories: [] });

  console.log('');
  console.log(
    `recorded on 2026-10-30 (untruncated feed, fixtures/rss/README.md): ` +
      `nyaa 1_3=${RECORDED.nyaa_1_3} nyaa 1_2=${RECORDED.nyaa_1_2} tokyotosho=${RECORDED.tokyotosho}`,
  );
  if (counts['nyaa[1_3]'] !== undefined) {
    console.log(`  nyaa 1_3 delta: ${counts['nyaa[1_3]'] - RECORDED.nyaa_1_3}`);
  }
  if (counts['nyaa[1_2]'] !== undefined) {
    console.log(`  nyaa 1_2 delta: ${counts['nyaa[1_2]'] - RECORDED.nyaa_1_2}`);
  }
  if (counts['tokyotosho'] !== undefined) {
    console.log(`  tokyotosho delta: ${counts['tokyotosho'] - RECORDED.tokyotosho}`);
  }

  for (const label of ['nyaa (merged 1_3+1_2)', 'tokyotosho']) {
    const count = counts[label];
    if (count === undefined) continue;
    const verdict = count >= MIN_ITEMS ? 'PASS' : 'FAIL';
    console.log(`assert: ${label} >= ${MIN_ITEMS} items -> ${verdict} (${count})`);
    if (verdict === 'FAIL') failures.push(`${label} returned only ${count} items (< ${MIN_ITEMS})`);
  }

  if (failures.length > 0) {
    console.log('');
    for (const failure of failures) console.log(`  - ${failure}`);
    fail(failures[0]);
  }
  console.log('PROBE: PASS');
})().catch((error) => fail(error instanceof Error ? error.message : String(error)));
