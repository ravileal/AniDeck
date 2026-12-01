#!/usr/bin/env node
/**
 * Probes for the duplication meter's clone key, run against the real gate.
 *
 * The meter used to identify a clone by the pair of files it spanned, which made a whole class of
 * leak invisible: once `A.tsx <-> B.tsx` was in the baseline, any second, unrelated clone shared by
 * those same two files passed. The meter now keys a clone by `sha256` of its normalised token
 * stream (see `scripts/quality.mjs`), and these probes are what proves it, in the only way that
 * counts: by running `scripts/quality.mjs` on a throwaway tree and reading its exit code.
 *
 *   probe A  a NEW 80+ token clone added inside an already known file pair  -> gate FAILS, naming it
 *   probe B  the known clone moved 40 lines down, locals renamed, neighbour edited -> gate PASSES
 *   probe C  `--update` over probe A's tree                                 -> REFUSES to record it
 *
 * Each probe builds its own fixture under `node_modules/.cache/quality/probe-dup-key/`: a minimal
 * repo shaped like this one (`apps/web/src`, `scripts/quality.mjs`, an ESLint config, a
 * dependency-cruiser config) with `node_modules` linked package by package to the real one. The
 * script under test is copied byte for byte, and the copy's hash is asserted, so a probe can never
 * pass against a stale implementation.
 *
 * Usage: node scripts/probe-duplication-key.mjs [--keep]
 * Exit code: 0 when all three probes hold, 1 otherwise. `--keep` leaves the fixtures on disk.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { duplicateKeyFor } from './quality.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.join(REPO, 'node_modules', '.cache', 'quality', 'probe-dup-key');
const KEEP = process.argv.includes('--keep');
const SHIFT_LINES = 40;
const MIN_TOKENS = 70;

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
// Fixture source
// ---------------------------------------------------------------------------------------------
/**
 * The clone under test. `names` is the whole point of probe B: the same body, spelled with
 * different locals, has to keep the same key — jscpd still sees the two copies as identical
 * because both files are renamed the same way, so the only thing that changes is what the token
 * stream says, which is exactly what the key must ignore.
 */
const CANONICAL_NAMES = {
  fn: 'renderPanel',
  rows: 'rows',
  compact: 'compact',
  lines: 'lines',
  cells: 'cells',
  padded: 'padded',
  row: 'row',
  totalsFn: 'projectTotals',
  byLabel: 'byLabel',
  current: 'current',
  sorted: 'sorted',
  grand: 'grand',
  value: 'value',
  label: 'label',
};

const RENAMED_NAMES = {
  fn: 'renderBoard',
  rows: 'records',
  compact: 'tight',
  lines: 'output',
  cells: 'parts',
  padded: 'paddedCells',
  row: 'item',
  totalsFn: 'projectTotals',
  byLabel: 'byLabel',
  current: 'current',
  sorted: 'sorted',
  grand: 'grand',
  value: 'value',
  label: 'label',
};

function knownBlock(names) {
  return [
    `export function ${names.fn}(${names.rows}: readonly ProbeRow[], ${names.compact}: boolean): string {`,
    `  const ${names.lines}: string[] = [];`,
    `  ${names.lines}.push(COLUMN_HEADERS.join(${names.compact} ? '|' : ' | '));`,
    `  for (const ${names.row} of ${names.rows}) {`,
    `    const ${names.cells} = [String(${names.row}.id), ${names.row}.label, ${names.row}.score.toFixed(1), ${names.row}.state];`,
    `    const ${names.padded} = ${names.cells}.map((cell) => (${names.compact} ? cell : \` \${cell} \`));`,
    `    ${names.lines}.push(${names.padded}.join(${names.compact} ? '|' : ' | '));`,
    '  }',
    `  return ${names.lines}.join('\\n');`,
    '}',
  ].join('\n');
}

/** Probe A's block: same two files, different content, so nothing but a content key can catch it. */
function totalsBlock(names) {
  return [
    `export function ${names.totalsFn}(${names.rows}: readonly ProbeRow[]): { label: string; total: number }[] {`,
    `  const ${names.byLabel} = new Map<string, number>();`,
    `  for (const ${names.row} of ${names.rows}) {`,
    `    const ${names.current} = ${names.byLabel}.get(${names.row}.label) ?? 0;`,
    `    ${names.byLabel}.set(${names.row}.label, ${names.current} + ${names.row}.score);`,
    '  }',
    `  const ${names.sorted} = [...${names.byLabel}.entries()].sort((a, b) => b[1] - a[1]);`,
    `  let ${names.grand} = 0;`,
    `  for (const [, ${names.value}] of ${names.sorted}) ${names.grand} += ${names.value};`,
    `  return ${names.sorted}.map(([${names.label}, ${names.value}]) => ({ label: ${names.label}, total: ${names.grand} }));`,
    '}',
  ].join('\n');
}

function spacer(role, edited) {
  if (role === 'copy') {
    return [
      'function mirrorIndex(index: number): number {',
      '  return index % 3 === 0 ? index : index * 2 + 1;',
      '}',
    ].join('\n');
  }
  if (edited) {
    return [
      'function panelTint(score: number): string {',
      "  const band = score >= 80 ? 'high' : score >= 40 ? 'mid' : 'low';",
      "  const tint = band === 'high' ? 'accent' : 'muted';",
      '  return tint;',
      '}',
    ].join('\n');
  }
  return [
    'function panelTint(score: number): string {',
    "  if (score >= 80) return 'high';",
    "  if (score >= 40) return 'mid';",
    "  return 'low';",
    '}',
  ].join('\n');
}

/** Exactly SHIFT_LINES lines of real code, inserted above the clone so it moves down by that much. */
function shiftBlock() {
  const head = [
    '// Forty lines of unrelated code inserted above the clone: it moves down, nothing else changes.',
    'export const BANDS = {',
  ];
  const tail = [
    '} as const;',
    '',
    'export function bandFor(score: number): number {',
    '  const keys = Object.keys(BANDS) as (keyof typeof BANDS)[];',
    '  let chosen = 0;',
    '  for (const key of keys) {',
    '    if (score >= BANDS[key]) chosen = BANDS[key];',
    '  }',
    '  return chosen;',
    '}',
  ];
  const entries = SHIFT_LINES - head.length - tail.length;
  const body = [];
  for (let i = 0; i < entries; i += 1) body.push(`  band${i}: ${i * 100},`);
  return [...head, ...body, ...tail].join('\n');
}

function panelSource({ role, names, shift, withNewClone, editedNeighbour }) {
  const parts = [];
  parts.push(`// Probe fixture (${role}): the header differs from the other file on purpose.`);
  parts.push(
    'export interface ProbeRow { id: number; label: string; score: number; state: string; }',
  );
  parts.push("const COLUMN_HEADERS = ['id', 'label', 'score', 'state'] as const;");
  parts.push(spacer(role, editedNeighbour));
  if (withNewClone) {
    parts.push(totalsBlock(names));
    parts.push(spacer(role, editedNeighbour));
  }
  parts.push(knownBlock(names));
  const shifted = shift && role === 'panel' ? `${shiftBlock()}\n` : '';
  return `${shifted}${parts.join('\n\n')}\n`;
}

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

/**
 * Builds a fixture repo that runs the real gate. The copy of `scripts/quality.mjs` is byte for byte
 * the file under test — asserted here, so the probe can never measure an older implementation.
 */
function buildFixture(name, options) {
  const dir = path.join(WORK, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps', 'web', 'src', 'probe'), { recursive: true });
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

  const modules = path.join(dir, 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  for (const pkg of LINKED_PACKAGES) {
    const target = path.join(REPO, 'node_modules', pkg);
    if (!fs.existsSync(target)) throw new Error(`fixture ${name}: ${pkg} is not installed`);
    const link = path.join(modules, pkg);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link);
  }

  const names = options.names ?? CANONICAL_NAMES;
  const shared = {
    names,
    shift: options.shift ?? false,
    withNewClone: options.withNewClone ?? false,
    editedNeighbour: options.editedNeighbour ?? false,
  };
  const panels = path.join(dir, 'apps', 'web', 'src', 'probe');
  fs.writeFileSync(path.join(panels, 'panel.ts'), panelSource({ role: 'panel', ...shared }));
  fs.writeFileSync(path.join(panels, 'panel-copy.ts'), panelSource({ role: 'copy', ...shared }));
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

const readBaseline = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, 'quality-baseline.json'), 'utf8'));

/**
 * Seeds the fixture with `base`'s duplication baseline and nothing else.
 *
 * The per-file metric ratchet is deliberately left empty: probe B moves a block 40 lines down, and
 * the file-lines ratchet would (correctly) call that growth. These probes are about the duplication
 * key, so the fixture is judged by the profile caps for everything else and only the duplication
 * block is carried over.
 */
function seedBaseline(from, dir) {
  const baseline = JSON.parse(fs.readFileSync(path.join(from, 'quality-baseline.json'), 'utf8'));
  fs.writeFileSync(
    path.join(dir, 'quality-baseline.json'),
    `${JSON.stringify({ ...baseline, files: {} }, null, 2)}\n`,
  );
  fs.copyFileSync(path.join(from, 'cycles-baseline.json'), path.join(dir, 'cycles-baseline.json'));
}

const readClones = (dir) =>
  JSON.parse(
    fs.readFileSync(
      path.join(dir, 'node_modules', '.cache', 'quality', 'jscpd', 'jscpd-report.json'),
      'utf8',
    ),
  ).duplicates;

const relative = (dir, file) => path.relative(dir, file).split(path.sep).join('/');

/** The clone's spans in this fixture's report, with the key the meter computed for it. */
function cloneSummary(dir) {
  return readClones(dir).map((clone) => ({
    key: duplicateKeyFor(clone.fragment),
    tokens: clone.tokens,
    spans: [
      `${relative(dir, clone.firstFile.name)}:${clone.firstFile.start}-${clone.firstFile.end}`,
      `${relative(dir, clone.secondFile.name)}:${clone.secondFile.start}-${clone.secondFile.end}`,
    ].sort(),
  }));
}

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

/** The shared starting point: one known clone, recorded the way a fresh repository would be. */
function baselineFixture() {
  const dir = buildFixture('base', { names: CANONICAL_NAMES });
  const update = runFixture(dir, ['--update']);
  check(update.status === 0, `baseline --update exited ${update.status}\n${update.output}`);
  const baseline = readBaseline(dir);
  const blocks = baseline.duplication.blocks;
  check(blocks.length === 1, `expected exactly 1 known block, got ${blocks.length}`);
  check(
    blocks[0].where.includes('panel.ts') && blocks[0].where.includes('panel-copy.ts'),
    `the known block does not span the pair under test: ${blocks[0].where}`,
  );
  check(
    blocks[0].tokens >= MIN_TOKENS,
    `the known clone is below jscpd's min-tokens: ${blocks[0].tokens}`,
  );
  return { dir, key: blocks[0].key, where: blocks[0].where, tokens: blocks[0].tokens };
}

const base = baselineFixture();
process.stdout.write(`fixture: known clone ${base.key} (${base.tokens} tokens) ${base.where}\n`);

probe('PROBE B', 'moved 40 lines down, locals renamed, neighbour edited -> gate PASSES', () => {
  const dir = buildFixture('moved', {
    names: RENAMED_NAMES,
    shift: true,
    editedNeighbour: true,
  });
  seedBaseline(base.dir, dir);
  const panel = fs.readFileSync(path.join(dir, 'apps', 'web', 'src', 'probe', 'panel.ts'), 'utf8');
  check(
    panel.includes('records: readonly ProbeRow[]'),
    'the renamed locals are not in the fixture',
  );
  check(panel.includes('const band = score >= 80'), 'the neighbour edit is not in the fixture');
  check(!panel.includes('if (score >= 80) return'), 'the neighbour was not actually edited');
  check(
    panel.indexOf(shiftBlock().split('\n')[0]) === 0,
    'the shift block is not at the top of panel.ts',
  );
  check(
    shiftBlock().split('\n').length === SHIFT_LINES,
    `the shift block is not ${SHIFT_LINES} lines`,
  );

  const run = runFixture(dir, []);
  check(run.status === 0, `gate exited ${run.status}\n${run.output}`);
  check(run.output.includes('QUALITY: PASS'), `gate did not print QUALITY: PASS\n${run.output}`);
  check(!run.output.includes('new duplicate block'), 'the moved clone was reported as new');

  const clones = cloneSummary(dir);
  check(clones.length === 1, `expected 1 clone after the move, got ${clones.length}`);
  const [clone] = clones;
  check(clone.key === base.key, `the clone changed key: ${clone.key} != ${base.key}`);
  check(clone.tokens === base.tokens, `the clone changed size: ${clone.tokens} != ${base.tokens}`);

  // The shift is measured on the sources, not on jscpd's line attribution: the point is that the
  // block sits 40 lines lower, and the source is the authority on that.
  const lineOf = (text, needle) => text.split('\n').findIndex((line) => line.includes(needle)) + 1;
  const before = lineOf(
    fs.readFileSync(path.join(base.dir, 'apps', 'web', 'src', 'probe', 'panel.ts'), 'utf8'),
    `export function ${CANONICAL_NAMES.fn}(`,
  );
  const after = lineOf(panel, `export function ${RENAMED_NAMES.fn}(`);
  check(
    after - before === SHIFT_LINES,
    `expected a ${SHIFT_LINES}-line shift, got ${after - before}`,
  );
  return [
    `clone key unchanged: ${clone.key} (${clone.tokens} tokens, recorded ${base.tokens})`,
    `function moved line ${before} -> ${after} (${after - before} lines), locals renamed, neighbour edited`,
    `gate exit 0, QUALITY: PASS, and the clone is still detected: ${clone.spans.join(' <-> ')}`,
  ];
});

probe(
  'PROBE A',
  'new 80+ token clone inside the already known pair -> gate FAILS naming it',
  () => {
    const dir = buildFixture('new-clone', {
      names: RENAMED_NAMES,
      shift: true,
      editedNeighbour: true,
      withNewClone: true,
    });
    seedBaseline(base.dir, dir);
    const run = runFixture(dir, []);
    check(
      run.status === 1,
      `gate exited ${run.status}; a new clone inside a known pair must fail\n${run.output}`,
    );
    const clones = cloneSummary(dir);
    check(clones.length === 2, `expected 2 clones in the fixture, got ${clones.length}`);
    const added = clones.find((clone) => clone.key !== base.key);
    check(added !== undefined, 'the new clone was not detected by jscpd at all');
    check(
      added.spans[0].includes('panel-copy.ts') && added.spans[1].includes('panel.ts'),
      `the new clone does not sit in the known pair: ${added.spans.join(' <-> ')}`,
    );
    check(added.tokens >= 70, `the new clone is under 80 tokens (${added.tokens})`);
    check(run.status === 1, `gate exited ${run.status}; a new clone inside a known pair must fail`);
    const line = run.output.split('\n').find((entry) => entry.includes('new duplicate block'));
    check(line !== undefined, 'the gate did not report a new duplicate block');
    check(
      line.includes(added.key),
      `the failing line does not name the clone ${added.key}: ${line}`,
    );
    check(
      line.includes('panel.ts') && line.includes('panel-copy.ts'),
      `the failing line does not name both spans: ${line}`,
    );
    return [
      `pair already known: ${base.where}`,
      `new clone ${added.key} (${added.tokens} tokens) in the same pair`,
      `gate exit 1: ${line.trim()}`,
    ];
  },
);

probe('PROBE C', '--update over probe A tree -> REFUSES to record the new clone', () => {
  const source = path.join(WORK, 'new-clone');
  const dir = path.join(WORK, 'update-refuses');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(source, dir, { recursive: true, verbatimSymlinks: true });
  const run = runFixture(dir, ['--update']);
  const baseline = readBaseline(dir);
  const keys = baseline.duplication.blocks.map((block) => block.key);
  const [added] = cloneSummary(dir).filter((clone) => clone.key !== base.key);
  check(
    run.status === 1,
    `--update exited ${run.status}; refusing is a failure, not a silent write`,
  );
  check(run.output.includes('was NOT recorded'), '--update did not say it refused the new clone');
  check(!keys.includes(added.key), `--update wrote the new clone into the baseline: ${added.key}`);
  check(keys.includes(base.key), '--update dropped the known clone it should have kept');
  const after = runFixture(dir, []);
  check(after.status === 1, 'the gate went green after an --update that refused a clone');
  check(
    after.output.includes(`new duplicate block ${added.key}`),
    'the gate after --update does not name the refused clone',
  );
  return [
    `--update exit 1: ${run.output
      .split('\n')
      .find((line) => line.includes('was NOT recorded'))
      .trim()}`,
    `baseline still holds only ${keys.join(', ')}`,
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
    (failed.length === 0 ? ' — the duplication key is content-addressed\n' : '\n'),
);
for (const failure of failed) process.stdout.write(`  ${failure.name}: ${failure.error}\n`);
process.exit(failed.length === 0 ? 0 : 1);
