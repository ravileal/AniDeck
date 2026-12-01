#!/bin/sh
":" //; exec node "$0" "$@"
/*
 * Live smoke probe for the indexer adapters (Nyaa / TokyoTosho).
 *
 *   bash scripts/probe-indexers.sh "Yagate Kimi ni Naru"
 *   ./scripts/probe-indexers.sh            # defaults to the title above
 *   bash scripts/probe-indexers.sh --sample [TITLE]
 *                                          # print 20 real titles (one per line) on stdout so
 *                                          # fixtures/releases/titles.txt can be refreshed
 *
 * Builds `packages/indexers` (tsc) and runs the real adapters against the real feeds, printing the
 * item count per indexer plus the count recorded in `fixtures/rss/README.md`, so a drifting feed is
 * visible instead of silently "adjusting" the baseline. Every printed count is also an assertion
 * (see `FIELD_RULES`): a feed whose `nyaa:` namespace broke still answers the same number of items
 * with the same titles, but with `infohash=0 seeders=0`, and that used to read PASS. Exit code is 0
 * only when every indexer answered, every item carries the fields its feed promises, and the answer
 * still has the >= 50 items the plan expects for a popular title.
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
const ARGS = process.argv.slice(2);
/** `--sample` dumps exactly this many titles to stdout and skips the count assertions. */
const SAMPLE_MODE = ARGS.includes('--sample');
const SAMPLE_SIZE = 20;
const TITLE = (ARGS.find((arg) => !arg.startsWith('--')) || DEFAULT_TITLE).trim();
const MIN_ITEMS = 50;
/** Diagnostics go to stderr in sample mode, so stdout carries only the title list. */
const log = SAMPLE_MODE ? console.error : console.log;

/** Item counts of the untruncated captures, from fixtures/rss/README.md (2026-10-30). */
const RECORDED = { nyaa_1_2: 75, nyaa_1_3: 75, tokyotosho: 73 };

/**
 * Field census each feed must satisfy, asserted on the same run that prints the counts.
 *
 * A feed names the same items the same way whether or not its field elements carry their namespace:
 * when `nyaa:infoHash` arrives bare because the prefix changed, `title`, `guid` and `link` still
 * parse, the count still matches, and the release reaches the pipeline as `infohash=null size=0`.
 * The counts below are therefore assertions, not diagnostics.
 *
 *   `seeders`  — minimum share of items whose seeder count is a number. TokyoTosho's feed has no
 *                seeder element, so its share is 0 and the assertion is only that nothing claims one.
 *   `torrents` — share of items that must carry a torrent URL. Nyaa's feed hands one out with every
 *                item; TokyoTosho's stays `null` by contract (the URL is resolved lazily on grab,
 *                plan §6), so its share is 0 and a non-zero value is the failure.
 */
const FIELD_RULES = {
  'nyaa[1_3]': { seeders: 0.9, torrents: 1 },
  'nyaa[1_2]': { seeders: 0.9, torrents: 1 },
  'nyaa (merged 1_3+1_2)': { seeders: 0.9, torrents: 1 },
  tokyotosho: { seeders: 0, torrents: 0 },
};

function fail(message) {
  log(`PROBE: FAIL ${message}`);
  process.exit(1);
}

function short(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > 92 ? `${flat.slice(0, 92)}…` : flat;
}

/**
 * Turn one feed's printed counts into assertions, appending every failure to `failures`.
 *
 * `infohash` and `torrentUrl` are exact counts: every item the feed hands out must carry them, or —
 * for a feed whose contract says it never does — none may. `seeders` is a share, because a feed may
 * drop the element from an item without the answer becoming useless.
 */
function assertCensus(failures, stats) {
  for (const [label, rule] of Object.entries(FIELD_RULES)) {
    const stat = stats[label];
    if (stat === undefined) continue;

    const expectedTorrents = Math.round(stat.count * rule.torrents);
    const minSeeders = Math.ceil(stat.count * rule.seeders);
    const seedersOk =
      stat.withSeeders >= minSeeders && (rule.seeders > 0 || stat.withSeeders === 0);
    const checks = [
      {
        field: 'infohash',
        ok: stat.withHash === stat.count,
        detail: `${stat.withHash}/${stat.count} items carry an infohash`,
      },
      {
        field: 'seeders',
        ok: seedersOk,
        detail: `${stat.withSeeders}/${stat.count} items carry a seeder count, need ${minSeeders}`,
      },
      {
        field: 'torrentUrl',
        ok: stat.withTorrent === expectedTorrents,
        detail: `${stat.withTorrent}/${stat.count} items carry a torrent URL, need ${expectedTorrents}`,
      },
    ];

    for (const check of checks) {
      const verdict = check.ok ? 'PASS' : 'FAIL';
      log(`assert: ${label} ${check.field} -> ${verdict} (${check.detail})`);
      if (!check.ok) failures.push(`${label}: ${check.detail}`);
    }
  }
}

const build = spawnSync('pnpm', ['-s', 'exec', 'tsc', '-p', 'packages/indexers/tsconfig.json'], {
  stdio: 'inherit',
});
if (build.status !== 0) fail('build (tsc -p packages/indexers/tsconfig.json)');
log(`build: ok (dist/ up to date)`);
log(`title: ${JSON.stringify(TITLE)}`);

(async () => {
  const mod = await import(
    pathToFileURL(path.join(repoRoot, 'packages/indexers/dist/index.js')).href
  );
  const { getIndexers, IndexerUnavailableError } = mod;

  if (TITLE === '') fail('empty title');

  const [nyaa, tokyotosho] = getIndexers(['nyaa', 'tokyotosho']);
  const counts = {};
  const stats = {};
  const failures = [];
  /** Unique titles collected for `--sample`, in feed order (Nyaa first, then TokyoTosho). */
  const sampleTitles = [];

  async function run(label, adapter, query) {
    const started = Date.now();
    try {
      const releases = await adapter.search(query);
      const elapsed = Date.now() - started;
      counts[label] = releases.length;
      if (SAMPLE_MODE) {
        for (const release of releases) {
          if (!sampleTitles.includes(release.title)) sampleTitles.push(release.title);
        }
      }
      const withHash = releases.filter((release) => release.infoHash !== null).length;
      const withSeeders = releases.filter((release) => typeof release.seeders === 'number').length;
      const withTorrent = releases.filter((release) => release.torrentUrl !== null).length;
      stats[label] = { count: releases.length, withHash, withSeeders, withTorrent };
      log(
        `${label}: ${releases.length} items in ${elapsed} ms ` +
          `(infohash=${withHash} seeders=${withSeeders} torrentUrl=${withTorrent})`,
      );
      const first = releases[0];
      if (first !== undefined) {
        log(
          `  first: ${short(first.title)} | size=${first.size} seeders=${first.seeders} ` +
            `hash=${first.infoHash} torch=${first.torrentUrl}`,
        );
      }
      return releases;
    } catch (error) {
      const typed = error instanceof IndexerUnavailableError;
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`${label}: ${typed ? 'IndexerUnavailableError' : 'unexpected error'} ${detail}`);
      log(`${label}: FAILED ${detail}`);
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
    log(`  merge: ${dropped} duplicate guid(s) dropped across categories`);
  }

  await run('tokyotosho', tokyotosho, { title: TITLE, categories: [] });

  if (SAMPLE_MODE) {
    if (failures.length > 0) fail(failures[0]);
    if (sampleTitles.length < SAMPLE_SIZE) {
      fail(`only ${sampleTitles.length} unique titles, need ${SAMPLE_SIZE}`);
    }
    // Titles only, one per line: `--sample > fixtures/releases/titles.txt` refreshes the corpus.
    for (const title of sampleTitles.slice(0, SAMPLE_SIZE)) process.stdout.write(`${title}\n`);
    return;
  }

  log('');

  assertCensus(failures, stats);

  log(
    `recorded on 2026-10-30 (untruncated feed, fixtures/rss/README.md): ` +
      `nyaa 1_3=${RECORDED.nyaa_1_3} nyaa 1_2=${RECORDED.nyaa_1_2} tokyotosho=${RECORDED.tokyotosho}`,
  );
  if (counts['nyaa[1_3]'] !== undefined) {
    log(`  nyaa 1_3 delta: ${counts['nyaa[1_3]'] - RECORDED.nyaa_1_3}`);
  }
  if (counts['nyaa[1_2]'] !== undefined) {
    log(`  nyaa 1_2 delta: ${counts['nyaa[1_2]'] - RECORDED.nyaa_1_2}`);
  }
  if (counts['tokyotosho'] !== undefined) {
    log(`  tokyotosho delta: ${counts['tokyotosho'] - RECORDED.tokyotosho}`);
  }

  for (const label of ['nyaa (merged 1_3+1_2)', 'tokyotosho']) {
    const count = counts[label];
    if (count === undefined) continue;
    const verdict = count >= MIN_ITEMS ? 'PASS' : 'FAIL';
    log(`assert: ${label} >= ${MIN_ITEMS} items -> ${verdict} (${count})`);
    if (verdict === 'FAIL') failures.push(`${label} returned only ${count} items (< ${MIN_ITEMS})`);
  }

  if (failures.length > 0) {
    log('');
    for (const failure of failures) log(`  - ${failure}`);
    fail(failures[0]);
  }
  log('PROBE: PASS');
})().catch((error) => fail(error instanceof Error ? error.message : String(error)));
