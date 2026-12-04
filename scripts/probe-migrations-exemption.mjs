#!/usr/bin/env node
/**
 * Probes for the migrations exemption in the duplication meter, run against the real gate.
 *
 * `measureDuplication()` hands jscpd an `--ignore` list that includes `**\/migrations/**`: a
 * migration's `down()` recreates the schema of its own moment, so the `createTable` it shares with
 * an earlier migration cannot be extracted into a shared module without making two already-applied
 * scripts depend on a file any later commit can mutate (see docs/quality-gates.md, «Migrações e
 * duplicação»). An exemption that silences a whole directory is only honest if it is proved in both
 * directions, so these probes do exactly that, on a throwaway tree, through the real exit code:
 *
 *   probe A  the two real `blocklist` migrations -> NOT reported: 0 clones, 0 blocks, gate PASSES
 *   probe B  the SAME two files at non-migration paths -> reported, gate FAILS naming it
 *   probe C  `--update` over probe B's tree -> REFUSES to record it
 *
 * A and B measure byte-identical files on purpose: probe B copies `20261030000003_blocklist.ts`
 * verbatim to `apps/api/src/probe/`, so the only thing that differs between a green A and a red B
 * is the directory the file lives in — not the content, not the token count, not the key.
 *
 * Probe A also checks the exemption did not swallow the rest of the migration's record: the
 * regenerated baseline still carries `complexity` and `statements` for both files, and still omits
 * `lines`/`functionLines` (the size exemption that was already there).
 *
 * Each probe builds its own fixture under `node_modules/.cache/quality/probe-migrations-exempt/`: a
 * minimal repo (`apps/api/src`, `scripts/quality.mjs`, an ESLint config, a dependency-cruiser
 * config) with `node_modules` linked package by package to the real one. The script under test is
 * copied byte for byte, and the copy's hash is asserted, so a probe can never pass against a stale
 * implementation.
 *
 * Usage: node scripts/probe-migrations-exemption.mjs [--keep]
 * Exit code: 0 when all three probes hold, 1 otherwise. `--keep` leaves the fixtures on disk.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { duplicateKeyFor } from './quality.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.join(REPO, 'node_modules', '.cache', 'quality', 'probe-migrations-exempt');
const KEEP = process.argv.includes('--keep');
const MIN_TOKENS = 70;

/** The pair the exemption exists for: the only block the duplication baseline ever held. */
const MIGRATION_PAIR = [
  'apps/api/src/db/migrations/20261030000003_blocklist.ts',
  'apps/api/src/db/migrations/20261116000001_blocklist_transient_peers.ts',
];

/** Ignore list as it was before the exemption — used as the control, never by the gate itself. */
const IGNORE_WITHOUT_MIGRATIONS = '**/*.spec.ts,**/*.test.ts,**/*.test.tsx,**/*.d.ts';

/** Packages the fixture needs to run the gate; the rest resolves from each package's real path. */
const LINKED_PACKAGES = [
  'eslint',
  'eslint-plugin-sonarjs',
  'globals',
  'jscpd',
  'dependency-cruiser',
  'typescript',
  'typescript-eslint',
  '@eslint/js',
];

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// ---------------------------------------------------------------------------------------------
// The clone under test
// ---------------------------------------------------------------------------------------------
/**
 * Probe B's fixture: the two real migration files, byte for byte, at non-migration paths. A red B
 * and a green A then differ in nothing but the directory — same content, same clone, same key.
 */
const plainCopy = (relPath, source) => [relPath, fs.readFileSync(path.join(REPO, source), 'utf8')];

// ---------------------------------------------------------------------------------------------
// Fixture repo
// ---------------------------------------------------------------------------------------------
const ESLINT_CONFIG = `const tseslint = require('typescript-eslint');
module.exports = tseslint.config(
  { ignores: ['**/node_modules/**'] },
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser, ecmaVersion: 2023, sourceType: 'module' },
  },
);
`;

const DEPCRUISE_CONFIG = `module.exports = {
  forbidden: [{ name: 'no-circular', severity: 'error', from: {}, to: { circular: true } }],
  options: {
    doNotFollow: { path: 'node_modules' },
    includeOnly: '^(apps|packages)/[^/]+/src/',
    tsConfig: { fileName: 'tsconfig.base.json' },
    tsPreCompilationDeps: true,
  },
};
`;

const TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true
  }
}
`;

/** Writes one fixture: `[relativePath, contents]` pairs on top of a gate-shaped repo. */
function buildFixture(name, files) {
  const dir = path.join(WORK, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  // `sourceRoots` reads both kinds unconditionally, the same way it does in the real repo.
  fs.mkdirSync(path.join(dir, 'packages'), { recursive: true });

  const implementation = fs.readFileSync(path.join(REPO, 'scripts', 'quality.mjs'), 'utf8');
  fs.writeFileSync(path.join(dir, 'scripts', 'quality.mjs'), implementation);
  const copied = fs.readFileSync(path.join(dir, 'scripts', 'quality.mjs'), 'utf8');
  check(
    sha256(copied) !== sha256('') && sha256(copied) === sha256(implementation),
    `fixture ${name}: the copy of quality.mjs does not match the file under test`,
  );

  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"probe-fixture","private":true}\n');
  fs.writeFileSync(path.join(dir, 'eslint.config.js'), ESLINT_CONFIG);
  fs.writeFileSync(path.join(dir, '.dependency-cruiser.cjs'), DEPCRUISE_CONFIG);
  fs.writeFileSync(path.join(dir, 'tsconfig.base.json'), TSCONFIG);
  fs.copyFileSync(path.join(REPO, 'cycles-baseline.json'), path.join(dir, 'cycles-baseline.json'));

  for (const [relPath, contents] of files) {
    const target = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }

  const modules = path.join(dir, 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  for (const pkg of LINKED_PACKAGES) {
    const source = path.join(REPO, 'node_modules', pkg);
    if (!fs.existsSync(source)) throw new Error(`fixture ${name}: ${pkg} is not installed`);
    const link = path.join(modules, pkg);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(source, link);
  }
  return dir;
}

function runFixture(dir, args) {
  const run = spawnSync(process.execPath, [path.join(dir, 'scripts', 'quality.mjs'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 180_000,
    env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` },
  });
  return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}` };
}

/** jscpd as the gate used to call it: same flags, ignore list without `**\/migrations/**`. */
function controlReport(dir, outputName) {
  const output = path.join(dir, 'node_modules', '.cache', outputName);
  fs.rmSync(output, { recursive: true, force: true });
  const run = spawnSync(
    process.execPath,
    [
      path.join(dir, 'node_modules', 'jscpd', 'run-jscpd.js'),
      '--min-tokens',
      String(MIN_TOKENS),
      '--reporters',
      'json',
      '--output',
      output,
      '--silent',
      '--absolute',
      '--ignore',
      IGNORE_WITHOUT_MIGRATIONS,
      path.join(dir, 'apps', 'api', 'src'),
    ],
    { cwd: dir, encoding: 'utf8', timeout: 180_000 },
  );
  check(run.status === 0, `control jscpd exited ${run.status}\n${run.stdout}${run.stderr}`);
  return JSON.parse(fs.readFileSync(path.join(output, 'jscpd-report.json'), 'utf8'));
}

const meterReport = (dir) =>
  JSON.parse(
    fs.readFileSync(
      path.join(dir, 'node_modules', '.cache', 'quality', 'jscpd', 'jscpd-report.json'),
      'utf8',
    ),
  );

const readBaseline = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, 'quality-baseline.json'), 'utf8'));

const relative = (dir, file) => path.relative(dir, file).split(path.sep).join('/');

const writeBaseline = (dir, percentage) =>
  fs.writeFileSync(
    path.join(dir, 'quality-baseline.json'),
    `${JSON.stringify(
      {
        note: 'probe fixture baseline: no known duplicate blocks, percentage set by the probe',
        files: {},
        duplication: {
          keyVersion: 2,
          percentage,
          clones: 0,
          lines: 0,
          tokens: 0,
          blocks: [],
        },
      },
      null,
      2,
    )}\n`,
  );

/** The clone's spans in a jscpd report, relativised to the fixture. */
const spansOf = (dir, clone) =>
  [
    `${relative(dir, clone.firstFile.name)}:${clone.firstFile.start}-${clone.firstFile.end}`,
    `${relative(dir, clone.secondFile.name)}:${clone.secondFile.start}-${clone.secondFile.end}`,
  ].sort();

// ---------------------------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------------------------
const results = [];

function probe(name, title, body) {
  process.stdout.write(`\n${name}: ${title}\n`);
  try {
    const evidence = body();
    results.push({ name, ok: true });
    process.stdout.write(`  ${name}: PASS\n`);
    for (const line of evidence) process.stdout.write(`    ${line}\n`);
  } catch (error) {
    results.push({ name, ok: false, error: error.message });
    process.stdout.write(`  ${name}: FAIL\n    ${error.message}\n`);
  }
}

// The two real migrations, copied verbatim: the probe measures the files the decision is about.
const migrationFiles = MIGRATION_PAIR.map((relPath) => [
  relPath,
  fs.readFileSync(path.join(REPO, relPath), 'utf8'),
]);

let controlKey;

probe('PROBE A', 'the real blocklist pair under migrations/ -> NOT reported, gate PASSES', () => {
  const dir = buildFixture('migrations', migrationFiles);

  // Control: without the exemption jscpd does see the clone. Without this, a green meter would be
  // indistinguishable from a clone that was never there.
  const control = controlReport(dir, 'probe-control-a');
  check(
    control.duplicates.length === 1,
    `control expected exactly 1 clone in the pair, got ${control.duplicates.length}`,
  );
  const [clone] = control.duplicates;
  const controlSpans = spansOf(dir, clone);
  check(
    controlSpans[0].includes('20261030000003_blocklist.ts') &&
      controlSpans[1].includes('20261116000001_blocklist_transient_peers.ts'),
    `the control clone does not span the pair: ${controlSpans.join(' <-> ')}`,
  );
  check(clone.tokens >= MIN_TOKENS, `the control clone is under ${MIN_TOKENS} tokens`);
  controlKey = duplicateKeyFor(clone.fragment);

  const update = runFixture(dir, ['--update']);
  check(update.status === 0, `baseline --update exited ${update.status}\n${update.output}`);
  const baseline = readBaseline(dir);
  check(
    baseline.duplication.blocks.length === 0,
    `--update recorded ${baseline.duplication.blocks.length} block(s) for a migrations-only tree`,
  );
  check(
    baseline.duplication.percentage === 0,
    `--update recorded ${baseline.duplication.percentage}% for a migrations-only tree`,
  );

  const run = runFixture(dir, []);
  check(run.status === 0, `gate exited ${run.status}\n${run.output}`);
  check(run.output.includes('QUALITY: PASS'), `gate did not print QUALITY: PASS\n${run.output}`);
  check(!run.output.includes('new duplicate block'), 'the gate reported a new duplicate block');

  const report = meterReport(dir);
  check(
    report.duplicates.length === 0,
    `jscpd still reported ${report.duplicates.length} clone(s) under the meter`,
  );
  check(
    run.output.includes('0 clones in 0 distinct blocks'),
    'the gate table does not show 0 clones in 0 blocks',
  );

  // The exemption is for duplication only: the migration is still measured and still recorded,
  // minus the size metrics that were already exempt before this change.
  for (const relPath of MIGRATION_PAIR) {
    const entry = baseline.files[relPath];
    check(entry !== undefined, `the baseline lost ${relPath} entirely`);
    check(
      typeof entry.complexity === 'number' && typeof entry.statements === 'number',
      `${relPath} is no longer recorded for complexity/statements: ${JSON.stringify(entry)}`,
    );
    check(
      entry.lines === undefined && entry.functionLines === undefined,
      `${relPath} started recording size metrics: ${JSON.stringify(entry)}`,
    );
  }
  const blocklist = baseline.files[MIGRATION_PAIR[0]];

  return [
    `control (ignore without migrations): 1 clone, ${clone.tokens} tokens, ${controlSpans.join(' <-> ')}`,
    `meter: ${report.duplicates.length} clones, ${baseline.duplication.blocks.length} blocks, ${baseline.duplication.percentage}%`,
    `gate exit 0, QUALITY: PASS — and the pair is still recorded for complexity ${blocklist.complexity}, statements ${blocklist.statements}`,
  ];
});

let duplicateKey;

probe(
  'PROBE B',
  'the same file at two NON-migration paths -> reported, gate FAILS naming it',
  () => {
    const copies = [
      ['apps/api/src/probe/alpha.ts', MIGRATION_PAIR[0]],
      ['apps/api/src/probe/beta.ts', MIGRATION_PAIR[1]],
    ];
    const dir = buildFixture(
      'plain',
      copies.map(([relPath, source]) => plainCopy(relPath, source)),
    );
    for (const [relPath, source] of copies) {
      check(
        fs.readFileSync(path.join(dir, relPath), 'utf8') ===
          fs.readFileSync(path.join(REPO, source), 'utf8'),
        `${relPath} is not a byte-for-byte copy of ${source}`,
      );
    }

    // The shipped baseline shape after this change: no known blocks, 0%.
    writeBaseline(dir, 0);
    const strict = runFixture(dir, []);
    check(
      strict.status === 1,
      `gate exited ${strict.status} against the shipped baseline; a new clone must fail`,
    );

    // Isolate the block rule from the percentage headroom: the same tree, with the percentage the
    // probe measured, has to fail on the block alone.
    const measured = meterReport(dir).statistics.total.percentage;
    writeBaseline(dir, Number(measured.toFixed(3)));
    const run = runFixture(dir, []);
    check(run.status === 1, `gate exited ${run.status}; a new clone must fail\n${run.output}`);

    const line = run.output.split('\n').find((entry) => entry.includes('new duplicate block'));
    check(line !== undefined, `the gate did not report a new duplicate block\n${run.output}`);
    check(
      !run.output.includes('of lines > baseline'),
      'the isolated run failed on the percentage, not on the block',
    );

    const report = meterReport(dir);
    check(
      report.duplicates.length === 1,
      `expected exactly 1 clone in the plain pair, got ${report.duplicates.length}`,
    );
    const [clone] = report.duplicates;
    duplicateKey = duplicateKeyFor(clone.fragment);
    const spans = spansOf(dir, clone);
    check(
      spans[0].includes('alpha.ts') && spans[1].includes('beta.ts'),
      `the clone does not span the plain pair: ${spans.join(' <-> ')}`,
    );
    check(clone.tokens >= MIN_TOKENS, `the plain clone is under ${MIN_TOKENS} tokens`);
    check(line.includes(duplicateKey), `the failing line does not name ${duplicateKey}: ${line}`);
    check(
      line.includes('alpha.ts') && line.includes('beta.ts'),
      `the failing line does not name both spans: ${line}`,
    );
    check(
      duplicateKey === controlKey,
      `the same body got a different key, so the two probes are not comparable: ${duplicateKey} != ${controlKey}`,
    );

    return [
      `shipped baseline (0 blocks, 0%): gate exit ${strict.status}`,
      `clone ${duplicateKey} (${clone.tokens} tokens) ${spans.join(' <-> ')} — same key as the migration pair`,
      `gate exit 1: ${line.trim()}`,
    ];
  },
);

probe('PROBE C', '--update over probe B tree -> REFUSES to record the new clone', () => {
  const source = path.join(WORK, 'plain');
  const dir = path.join(WORK, 'update-refuses');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(source, dir, { recursive: true, verbatimSymlinks: true });
  const run = runFixture(dir, ['--update']);
  const baseline = readBaseline(dir);
  check(
    run.status === 1,
    `--update exited ${run.status}; refusing is a failure, not a silent write`,
  );
  check(run.output.includes('was NOT recorded'), '--update did not say it refused the new clone');
  check(
    baseline.duplication.blocks.length === 0,
    `--update wrote ${baseline.duplication.blocks.length} block(s) into the baseline`,
  );
  const after = runFixture(dir, []);
  check(after.status === 1, 'the gate went green after an --update that refused a clone');
  check(
    after.output.includes(`new duplicate block ${duplicateKey}`),
    'the gate after --update does not name the refused clone',
  );
  return [
    `--update exit 1: ${run.output
      .split('\n')
      .find((line) => line.includes('was NOT recorded'))
      .trim()}`,
    'baseline still holds 0 blocks',
    'gate after --update: exit 1, same clone named',
  ];
});

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------
if (!KEEP) fs.rmSync(WORK, { recursive: true, force: true });

const failed = results.filter((result) => !result.ok);
process.stdout.write(
  `\n${results.length - failed.length}/${results.length} probes hold` +
    (failed.length === 0
      ? ' — migrations are out of the duplication corpus, and nowhere else\n'
      : '\n'),
);
for (const failure of failed) process.stdout.write(`  ${failure.name}: ${failure.error}\n`);
process.exit(failed.length === 0 ? 0 : 1);
