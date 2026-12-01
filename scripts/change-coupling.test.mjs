import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_IGNORES,
  DEFAULTS,
  analyse,
  buildRenameMap,
  canonicalPath,
  filterCommits,
  globMatch,
  parseArgs,
  parseGitLog,
  rankPairs,
} from './change-coupling.mjs';

// ---------------------------------------------------------------------------------------------
// Fixtures: plain commit lists, never git. `git log` order (newest first) is only where a test
// cares about it, and it is stated in the test.
// ---------------------------------------------------------------------------------------------
const options = (overrides = {}) => ({ ...DEFAULTS, ignore: [], ...overrides });

const rename = (from, path) => ({ status: 'R', from, path });

const commit = (sha, subject, ...changes) => ({
  sha,
  subject,
  changes: changes.map((change) =>
    typeof change === 'string' ? { status: 'M', path: change } : change,
  ),
});

const pairs = (result) => result.pairs.map((pair) => pair.pair);

// ---------------------------------------------------------------------------------------------
// Pair maths
// ---------------------------------------------------------------------------------------------
test('pair maths: shared, support and both confidences over a known window', () => {
  const commits = [
    commit('c1', 'feat: one', 'src/a.ts', 'src/b.ts'),
    commit('c2', 'feat: two', 'src/a.ts', 'src/b.ts'),
    commit('c3', 'feat: three', 'src/a.ts', 'src/b.ts'),
    commit('c4', 'feat: a alone', 'src/a.ts'),
    commit('c5', 'docs: nothing', 'docs/plan.md'),
  ];

  const result = analyse(commits, options());
  assert.equal(result.commits, 4, 'the docs-only commit is dropped');
  assert.equal(result.dropped.empty, 1);
  assert.equal(result.pairsMatched, 1);

  const [pair] = result.pairs;
  assert.deepEqual(pair.files, ['src/a.ts', 'src/b.ts']);
  assert.equal(pair.shared, 3);
  assert.equal(pair.commitsA, 4);
  assert.equal(pair.commitsB, 3);
  assert.equal(pair.support, 1, 'every change of the rarer file dragged the other along');
  assert.equal(pair.confidenceAB, 0.75);
  assert.equal(pair.confidenceBA, 1);
  assert.equal(pair.avgFiles, 2);
});

test('weak pairs are excluded by support, not by volume', () => {
  // Both files churn 8 times but only meet 3 times: support 0.375, below the default 0.5.
  const commits = [
    ...Array.from({ length: 3 }, (_, index) =>
      commit(`s${index}`, 'feat: shared', 'src/a.ts', 'src/b.ts'),
    ),
    ...Array.from({ length: 5 }, (_, index) => commit(`a${index}`, 'feat: a alone', 'src/a.ts')),
    ...Array.from({ length: 5 }, (_, index) => commit(`b${index}`, 'feat: b alone', 'src/b.ts')),
  ];
  const result = analyse(commits, options());
  assert.equal(result.pairsEvaluated, 1, 'the pair is counted before the threshold');
  assert.equal(result.pairsMatched, 0);
  assert.ok(3 / 8 < DEFAULTS.minSupport);
});

// ---------------------------------------------------------------------------------------------
// max-files-per-commit
// ---------------------------------------------------------------------------------------------
test('commits over --max-files-per-commit are dropped and counted', () => {
  const commits = [
    commit('c0', 'feat: pair', 'src/a.ts', 'src/b.ts'),
    commit('c1', 'feat: pair', 'src/a.ts', 'src/b.ts'),
    commit('c2', 'feat: pair', 'src/a.ts', 'src/b.ts'),
    commit('c3', 'refactor: pair plus noise', 'src/a.ts', 'src/b.ts', 'src/x.ts', 'src/y.ts'),
  ];

  const wide = analyse(commits, options({ maxFilesPerCommit: 25 }));
  assert.equal(wide.dropped.tooLarge, 0);
  assert.equal(wide.pairs.find((pair) => pair.files.join() === 'src/a.ts,src/b.ts').shared, 4);

  const narrow = analyse(commits, options({ maxFilesPerCommit: 3 }));
  assert.equal(narrow.dropped.tooLarge, 1);
  assert.equal(narrow.commits, 3);
  assert.equal(narrow.pairs.find((pair) => pair.files.join() === 'src/a.ts,src/b.ts').shared, 3);
  assert.ok(!pairs(narrow).some((pair) => pair.includes('src/x.ts')));
});

test('the size filter counts files after the ignore list, not raw churn', () => {
  const commits = [
    commit(
      'c1',
      'feat: pair with docs and a lockfile',
      'src/a.ts',
      'src/b.ts',
      'docs/plan.md',
      'docs/guide.md',
      'pnpm-lock.yaml',
      'README.md',
    ),
  ];
  const result = filterCommits(commits, options({ maxFilesPerCommit: 3 }));
  assert.equal(result.dropped.tooLarge, 0);
  assert.equal(result.kept.length, 1);
  assert.deepEqual(result.kept[0].files, ['src/a.ts', 'src/b.ts']);
  assert.equal(result.filesInHistory, 6, 'the summary still reports the raw history');
});

// ---------------------------------------------------------------------------------------------
// Renames
// ---------------------------------------------------------------------------------------------
test('renames are followed: old and new path are one file, counted once per commit', () => {
  // git log order: newest first.
  const commits = [
    commit('c3', 'feat: after the rename', 'src/new.ts', 'src/b.ts'),
    commit('c2', 'refactor: rename', rename('src/old.ts', 'src/new.ts'), 'src/b.ts'),
    commit('c1', 'feat: before the rename', 'src/old.ts', 'src/b.ts'),
  ];

  const renameMap = buildRenameMap(commits);
  assert.equal(canonicalPath('src/old.ts', renameMap), 'src/new.ts');

  const result = analyse(commits, options());
  assert.equal(result.filesConsidered, 2, 'old.ts did not survive as a second file');
  assert.deepEqual(pairs(result), ['src/b.ts <-> src/new.ts']);
  assert.equal(result.pairs[0].shared, 3);
  assert.equal(result.pairs[0].commitsA, 3, 'the rename commit counts once, not once per side');
});

test('a rename chain resolves to the newest name and a plain add is not a rename', () => {
  const commits = [
    commit('c3', 'chore: rename again', rename('src/b.ts', 'src/c.ts')),
    commit('c2', 'chore: rename', rename('src/a.ts', 'src/b.ts')),
    commit('c1', 'feat: add', 'src/a.ts'),
  ];
  const renameMap = buildRenameMap(commits);
  assert.equal(canonicalPath('src/a.ts', renameMap), 'src/c.ts');
  assert.equal(canonicalPath('src/added.ts', renameMap), 'src/added.ts');
});

test('parseGitLog keeps the old path of a rename and the new one only', () => {
  const raw = [
    'aa'.repeat(20) + '\x00refactor: rename things',
    'R100\tsrc/old.ts\tsrc/new.ts',
    'M\tsrc/new.ts',
    '',
    'bb'.repeat(20) + '\x00feat: add',
    'A\tsrc/other.ts',
    '',
  ].join('\n');

  const commits = parseGitLog(raw);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0].changes, [
    { status: 'R', from: 'src/old.ts', path: 'src/new.ts' },
    { status: 'M', path: 'src/new.ts' },
  ]);
  assert.equal(commits[0].subject, 'refactor: rename things');
});

// ---------------------------------------------------------------------------------------------
// Ignore globs
// ---------------------------------------------------------------------------------------------
test('default ignores drop lockfiles, docs, markdown, baselines, build output and snapshots', () => {
  assert.equal(globMatch('pnpm-lock.yaml', 'pnpm-lock.yaml'), true);
  assert.equal(globMatch('apps/web/src/x.snap', '*.snap'), true);
  assert.equal(globMatch('apps/web/src/__snapshots__/screen.snap', '**/*.snap'), true);
  assert.equal(globMatch('docs/a/b.md', 'docs/**'), true);
  assert.equal(globMatch('apps/x/dist/y.js', 'dist/**'), false, 'root only');
  assert.equal(globMatch('apps/x/dist/y.js', '**/dist/**'), true);
  assert.equal(globMatch('apps/x/src/y.ts', '*.md'), false);

  const commitFiles = [
    'docs/plan.md',
    'README.md',
    'pnpm-lock.yaml',
    'quality-baseline.json',
    'apps/api/src/x/dist/out.js',
    'apps/web/src/__snapshots__/page.snap',
    'apps/api/src/a.ts',
    'apps/api/src/b.ts',
  ];
  const kept = filterCommits([commit('c1', 'feat: everything', ...commitFiles)], options());
  assert.deepEqual(kept.kept[0].files, ['apps/api/src/a.ts', 'apps/api/src/b.ts']);
  assert.ok(DEFAULT_IGNORES.includes('quality-baseline.json'));
});

test('--ignore extends the default list instead of replacing it', () => {
  assert.equal(globMatch('apps/api/src/x.service.ts', 'apps/api/**'), true);
  assert.equal(globMatch('vendored/dep.js', 'vendor/**'), false);

  const commits = [
    commit('c1', 'feat: mixed', 'apps/api/src/a.ts', 'apps/web/src/b.ts', 'pnpm-lock.yaml'),
  ];
  const result = filterCommits(commits, options({ ignore: ['apps/api/**'] }));
  assert.deepEqual(result.kept[0].files, ['apps/web/src/b.ts']);

  const nothingLeft = filterCommits(
    [commit('c2', 'feat: api only', 'apps/api/src/a.ts')],
    options({ ignore: ['apps/api/**'] }),
  );
  assert.equal(nothingLeft.kept.length, 0);
  assert.equal(nothingLeft.dropped.empty, 1);
});

// ---------------------------------------------------------------------------------------------
// min-commits
// ---------------------------------------------------------------------------------------------
test('a pair needs --min-commits changes on both sides', () => {
  const commits = [
    ...Array.from({ length: 3 }, (_, index) =>
      commit(`ab${index}`, 'feat: a and b', 'src/a.ts', 'src/b.ts'),
    ),
    ...Array.from({ length: 2 }, (_, index) =>
      commit(`ac${index}`, 'feat: a and c', 'src/a.ts', 'src/c.ts'),
    ),
  ];

  const strict = analyse(commits, options({ minCommits: 3 }));
  assert.deepEqual(pairs(strict), ['src/a.ts <-> src/b.ts']);
  assert.equal(strict.pairsMatched, 1);

  const loose = analyse(commits, options({ minCommits: 2 }));
  assert.deepEqual(pairs(loose).sort(), ['src/a.ts <-> src/b.ts', 'src/a.ts <-> src/c.ts']);
});

// ---------------------------------------------------------------------------------------------
// Ranking quality
// ---------------------------------------------------------------------------------------------
test('a genuine pair outranks a pair that only meets in giant commits', () => {
  const wide = Array.from({ length: 18 }, (_, index) => `src/filler${index}.ts`);
  const commits = [
    ...Array.from({ length: 4 }, (_, index) =>
      commit(
        `g${index}`,
        'feat: genuine pair',
        'src/genuine-a.ts',
        'src/genuine-b.ts',
        `src/f${index}.ts`,
      ),
    ),
    ...Array.from({ length: 6 }, (_, index) =>
      commit(`n${index}`, 'refactor: giant wave', 'src/noisy-a.ts', 'src/noisy-b.ts', ...wide),
    ),
  ];

  const result = analyse(commits, options({ maxFilesPerCommit: 25 }));
  assert.equal(result.dropped.tooLarge, 0);
  const genuine = result.pairs.find((pair) => pair.files[0] === 'src/genuine-a.ts');
  const noisy = result.pairs.find((pair) => pair.files[0] === 'src/noisy-a.ts');
  assert.ok(genuine && noisy, 'both pairs pass the thresholds');
  assert.equal(genuine.support, 1);
  assert.equal(noisy.support, 1);
  assert.ok(genuine.shared < noisy.shared, 'the noisy pair has more shared commits');
  assert.ok(genuine.avgFiles < noisy.avgFiles);
  assert.equal(result.pairs[0].files[0], 'src/genuine-a.ts', 'small commits win on a support tie');

  const filtered = analyse(commits, options({ maxFilesPerCommit: 10 }));
  assert.equal(filtered.dropped.tooLarge, 6, 'the giant commits are dropped outright');
  assert.deepEqual(pairs(filtered), ['src/genuine-a.ts <-> src/genuine-b.ts']);
});

test('--exclude-message drops commits by subject and reports the count', () => {
  const commits = [
    commit('c1', 'feat: real work', 'src/a.ts', 'src/b.ts'),
    commit('c2', 'feat: real work', 'src/a.ts', 'src/b.ts'),
    commit('c3', 'feat: real work', 'src/a.ts', 'src/b.ts'),
    commit('c4', 'refactor(web): split the screen', 'src/a.ts', 'src/c.ts'),
    commit('c5', 'chore(quality): ratchet the baseline', 'src/a.ts', 'quality-baseline.json'),
  ];
  const result = analyse(commits, options({ excludeMessage: /^(refactor|chore\(quality\))/ }));
  assert.equal(result.dropped.excludedMessage, 2);
  assert.deepEqual(pairs(result), ['src/a.ts <-> src/b.ts']);
  assert.equal(result.pairs[0].shared, 3);
});

test('rankPairs is stable for identical metrics', () => {
  const counts = {
    fileCommits: new Map([
      ['src/a.ts', 3],
      ['src/b.ts', 3],
      ['src/c.ts', 3],
      ['src/d.ts', 3],
    ]),
    pairShared: new Map([
      ['src/c.ts\x00src/d.ts', 3],
      ['src/a.ts\x00src/b.ts', 3],
    ]),
    pairFilesPerCommit: new Map([
      ['src/c.ts\x00src/d.ts', 6],
      ['src/a.ts\x00src/b.ts', 6],
    ]),
  };
  assert.deepEqual(
    rankPairs(counts, options()).map((pair) => pair.pair),
    ['src/a.ts <-> src/b.ts', 'src/c.ts <-> src/d.ts'],
  );
});

// ---------------------------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------------------------
test('parseArgs reads every documented flag and rejects nonsense', () => {
  const { options: parsed, help } = parseArgs([
    '--since=main~50',
    '--until=2026-11-30',
    '--min-support=0.7',
    '--min-confidence=0.9',
    '--min-commits=2',
    '--max-files-per-commit=10',
    '--top=5',
    '--ignore=apps/api/**,vendor/**',
    '--exclude-message=^chore',
    '--json',
  ]);
  assert.equal(help, false);
  assert.equal(parsed.since, 'main~50');
  assert.equal(parsed.until, '2026-11-30');
  assert.equal(parsed.minSupport, 0.7);
  assert.equal(parsed.minConfidence, 0.9);
  assert.equal(parsed.minCommits, 2);
  assert.equal(parsed.maxFilesPerCommit, 10);
  assert.equal(parsed.top, 5);
  assert.deepEqual(parsed.ignore, ['apps/api/**', 'vendor/**']);
  assert.ok(parsed.excludeMessage instanceof RegExp);
  assert.equal(parsed.excludeMessage.source, '^chore');
  assert.equal(parsed.json, true);

  assert.throws(() => parseArgs(['--min-support=2']), /0\.\.1/);
  assert.throws(() => parseArgs(['--min-commits=0']), /integer >= 1/);
  assert.throws(() => parseArgs(['--max-files-per-commit=1']), /integer >= 2/);
  assert.throws(() => parseArgs(['--exclude-message=(']), /valid regex/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
  assert.equal(parseArgs(['--json', '--since', 'HEAD~20']).options.since, 'HEAD~20');
});
