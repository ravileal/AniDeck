#!/usr/bin/env node
/**
 * Local quality gate.
 *
 * Three independent measurements, both compared against committed baselines
 * (`quality-baseline.json` for the first two, `cycles-baseline.json` for the third):
 *
 *   1. Per-file code metrics, from ESLint core + eslint-plugin-sonarjs:
 *      file lines, function lines, cyclomatic complexity, cognitive complexity, nesting depth,
 *      parameters and statements per function.
 *   2. Cross-file duplication, from jscpd (80+ languages, token based, repo wide). Each clone is
 *      identified by a hash of its normalised token stream, never by the pair of files it lives in:
 *      see the "Duplication" section for why a pair key hides new clones.
 *   3. Circular dependencies, from dependency-cruiser over the `apps/*` and `packages/*` sources.
 *      Type-aware on purpose: a cycle that closes through `import type` is still a cycle, and
 *      skipping those edges would make the meter trivially bypassable.
 *
 * The repo already has 44 files over 400 lines, so a plain threshold gate would fail on day one.
 * The gate is therefore a ratchet: a file that is in the baseline may not grow on any metric,
 * a file that is not in the baseline must respect the hard caps of its profile (`api`, `web`,
 * `packages`, `default` — same code, different context, different ceiling), and duplication may
 * only stay inside its baseline plus a small headroom. `--update` rewrites the baseline downwards
 * (shrink-only; accepting growth requires `--force`).
 *
 * The metric numbers are collected in a single ESLint pass with every threshold set to zero:
 * ESLint then reports every function instead of only the offending ones, which gives an exact
 * per-file maximum for each metric without re-implementing the counters. The hard caps and the
 * ratchet are applied here, in plain JavaScript.
 *
 * Usage: node scripts/quality.mjs [--update [--force]]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import sonarjs from 'eslint-plugin-sonarjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = path.join(ROOT, 'quality-baseline.json');
const CYCLES_BASELINE_PATH = path.join(ROOT, 'cycles-baseline.json');
const CACHE_DIR = path.join(ROOT, 'node_modules', '.cache', 'quality');
const DEPCRUISE_BIN = path.join(
  ROOT,
  'node_modules',
  'dependency-cruiser',
  'bin',
  'dependency-cruiser.mjs',
);
const DEPCRUISE_CONFIG = path.join(ROOT, '.dependency-cruiser.cjs');

/**
 * Hard caps for code that is not in the baseline yet, per context.
 *
 * The same function is a different smell depending on where it lives: an api service method of 80
 * lines already hides two use cases, a web component of 200 lines is a screen carrying JSX and
 * state, and a package function of 120 lines is pure code that should have been split and unit
 * tested. One global number either punishes the backend for orchestrating or forgives the
 * frontend for growing. Order matters: the first pattern that matches wins, `default` catches the
 * rest.
 */
const PROFILES = [
  {
    name: 'api',
    pattern: 'apps/api/src/**',
    caps: {
      lines: 300,
      functionLines: 80,
      complexity: 10,
      cognitive: 12,
      depth: 4,
      params: 5,
      statements: 40,
    },
  },
  {
    name: 'web',
    pattern: 'apps/web/src/**',
    caps: {
      lines: 350,
      functionLines: 200,
      complexity: 15,
      cognitive: 18,
      depth: 4,
      params: 5,
      statements: 60,
    },
  },
  {
    name: 'packages',
    pattern: 'packages/*/src/**',
    caps: {
      lines: 350,
      functionLines: 120,
      complexity: 10,
      cognitive: 12,
      depth: 4,
      params: 4,
      statements: 40,
    },
  },
  {
    name: 'default',
    pattern: '**',
    caps: {
      lines: 400,
      functionLines: 120,
      complexity: 12,
      cognitive: 15,
      depth: 4,
      params: 5,
      statements: 50,
    },
  },
];

const DEFAULT_PROFILE = PROFILES[PROFILES.length - 1];

/**
 * Segment-wise glob match: `*` is exactly one path segment and `**` is zero or more segments, so
 * `apps/api/src/<any>/migrations/**` covers both `src/migrations/` and `src/db/migrations/`, at any
 * depth.
 */
function matchesPattern(relPath, pattern) {
  const segments = pattern.split('/');
  const parts = relPath.split('/');
  return matchSegments(parts, 0, segments, 0);
}

function matchSegments(parts, partIndex, segments, segmentIndex) {
  if (segmentIndex === segments.length) return partIndex === parts.length;
  if (segments[segmentIndex] === '**') {
    for (let skip = partIndex; skip <= parts.length; skip += 1) {
      if (matchSegments(parts, skip, segments, segmentIndex + 1)) return true;
    }
    return false;
  }
  if (partIndex >= parts.length) return false;
  if (segments[segmentIndex] !== '*' && segments[segmentIndex] !== parts[partIndex]) return false;
  return matchSegments(parts, partIndex + 1, segments, segmentIndex + 1);
}

/** The profile that judges this file: first matching pattern, `default` when nothing else fits. */
function profileFor(relPath) {
  return PROFILES.find((profile) => matchesPattern(relPath, profile.pattern)) ?? DEFAULT_PROFILE;
}

const capsFor = (relPath) => profileFor(relPath).caps;

const METRIC_KEYS = Object.keys(DEFAULT_PROFILE.caps);
const METRIC_LABELS = {
  lines: 'file lines',
  functionLines: 'function lines',
  complexity: 'cyclomatic complexity',
  cognitive: 'cognitive complexity',
  depth: 'nesting depth',
  params: 'parameters',
  statements: 'statements',
};

/** Duplication may exceed its baseline by at most this many percentage points. */
const DUPLICATION_HEADROOM_PP = 0.5;
const JSCPD_MIN_TOKENS = 70;

const TEST_FILE = /\.(spec|test)\.tsx?$/;
const isTest = (relPath) => TEST_FILE.test(relPath);

/**
 * Size metrics say how much code a block holds, not how tangled it is. Two contexts are exempt
 * from both of them:
 *
 *   - tests: a block grows with every case it proves;
 *   - migrations: dated, mechanical schema scripts, written once and never refactored.
 *
 * Both stay under complexity, cognitive complexity, depth, params and statements, which is where
 * an actually tangled script shows up.
 */
const SIZE_METRICS = new Set(['lines', 'functionLines']);
/**
 * Migrations live under `apps/api/src/<any>/migrations/**` — `src/db/migrations/` today, and any
 * other depth they may move to later — so the exemption follows the directory name, not one
 * hard-coded path. The same pattern feeds the ESLint override in `measureMetrics`.
 */
const MIGRATIONS_GLOB = 'apps/api/src/**/migrations/**';
const MIGRATIONS_FILES_GLOB = `${MIGRATIONS_GLOB}/*.{ts,tsx}`;
const isMigration = (relPath) => matchesPattern(relPath, MIGRATIONS_GLOB);
const isSizeExempt = (relPath, key) =>
  SIZE_METRICS.has(key) && (isTest(relPath) || isMigration(relPath));

/** Source roots: every Nx project under apps/ and packages/ that has a src/ directory. */
const sourceRoots = ['apps', 'packages']
  .flatMap((kind) =>
    fs
      .readdirSync(path.join(ROOT, kind), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${kind}/${entry.name}/src`),
  )
  .filter((relPath) => fs.existsSync(path.join(ROOT, relPath)))
  .sort();

const sourceGlobs = sourceRoots.map((root) => `${root}/**/*.{ts,tsx}`);

// ---------------------------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------------------------
/**
 * Parsed in `main`, not at module load: `scripts/probe-duplication-key.mjs` imports
 * `duplicateKeyFor` from this file, and an import must not read (or reject) the importer's argv.
 */
function parseArgs(argv) {
  const update = argv.includes('--update');
  const force = argv.includes('--force');
  for (const arg of argv) {
    if (arg !== '--update' && arg !== '--force') {
      console.error(`quality: unknown argument ${arg}`);
      console.error('usage: node scripts/quality.mjs [--update [--force]]');
      process.exit(2);
    }
  }
  if (force && !update) {
    console.error('quality: --force only makes sense together with --update');
    process.exit(2);
  }
  return { update, force };
}

// ---------------------------------------------------------------------------------------------
// Metrics (ESLint)
// ---------------------------------------------------------------------------------------------
const RULES = [
  { ruleId: 'max-lines', metric: 'lines', value: /too many lines \((\d+)\)/ },
  { ruleId: 'max-lines-per-function', metric: 'functionLines', value: /too many lines \((\d+)\)/ },
  { ruleId: 'complexity', metric: 'complexity', value: /complexity of (\d+)/ },
  { ruleId: 'sonarjs/cognitive-complexity', metric: 'cognitive', value: /from (\d+) to/ },
  { ruleId: 'max-depth', metric: 'depth', value: /nested too deeply \((\d+)\)/ },
  { ruleId: 'max-params', metric: 'params', value: /parameters \((\d+)\)/ },
  { ruleId: 'max-statements', metric: 'statements', value: /statements \((\d+)\)/ },
];
const ruleByRuleId = new Map(RULES.map((rule) => [rule.ruleId, rule]));

// Every maximum is zero on purpose: we want a report per function, not per violation.
const measurementConfig = {
  files: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
  plugins: { sonarjs },
  rules: {
    'max-lines': ['error', { max: 0 }],
    'max-lines-per-function': ['error', { max: 0 }],
    complexity: ['error', { max: 0 }],
    'sonarjs/cognitive-complexity': ['error', 0],
    'max-depth': ['error', 0],
    'max-params': ['error', 0],
    'max-statements': ['error', 0],
  },
};

async function measureMetrics() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: path.join(ROOT, 'eslint.config.js'),
    overrideConfig: [
      measurementConfig,
      {
        // Test setup is repetitive and grows with every case: neither size metric is a smell there.
        files: ['**/*.spec.ts', '**/*.test.ts', '**/*.test.tsx'],
        rules: { 'max-lines': 'off', 'max-lines-per-function': 'off' },
      },
      {
        // Migrations are dated and mechanical: size says nothing, complexity and depth still apply.
        files: [MIGRATIONS_FILES_GLOB],
        rules: { 'max-lines': 'off', 'max-lines-per-function': 'off' },
      },
    ],
    cache: true,
    cacheLocation: path.join(CACHE_DIR, 'eslint.cache'),
  });

  const started = Date.now();
  const results = await eslint.lintFiles(sourceGlobs);
  const elapsedMs = Date.now() - started;

  const files = new Map();
  for (const result of results) {
    const relPath = path.relative(ROOT, result.filePath).split(path.sep).join('/');
    const entry = {};
    for (const key of METRIC_KEYS) entry[key] = 0;
    for (const message of result.messages) {
      const rule = ruleByRuleId.get(message.ruleId);
      if (!rule) continue;
      const match = rule.value.exec(message.message);
      if (!match) continue;
      const value = Number(match[1]);
      if (value > entry[rule.metric]) entry[rule.metric] = value;
    }
    files.set(relPath, entry);
  }
  return { files, elapsedMs, rawResults: results.length };
}

// ---------------------------------------------------------------------------------------------
// Duplication (jscpd)
// ---------------------------------------------------------------------------------------------
/**
 * A clone is identified by WHAT it says, never by WHERE it sits.
 *
 * Keying a clone by the pair of files it spans is blind by construction: the moment a pair is in
 * the baseline, that pair can hold a second, entirely different clone and the gate stays green.
 * That is not hypothetical here — a 28-line `PREVIEW_COLUMNS` block and a 15-line loading skeleton,
 * byte-identical between `ScoringPage.tsx` and `ScoringGlobalPage.tsx`, went unreported because
 * those two files already shared an unrelated clone. A human found them by reading the files.
 *
 * The key is `sha256(normalised token stream)`, truncated to `DUPLICATE_KEY_LENGTH` hex chars:
 *
 *   - comments and whitespace are dropped, so reindenting a block or editing its comments is the
 *     same clone;
 *   - plain identifiers become `$`, so renaming a local — the thing every refactor does — is the
 *     same clone. Keywords, member names (after `.` / `?.`) and literals are kept verbatim: they
 *     are what the copy actually says.
 *   - no line number and no file name enters the key, so moving the block 40 lines down, to another
 *     function or to another file is the same clone. Position is advisory: it is recorded in
 *     `where`, and only so the report can be read by a human.
 *
 * The gate then compares sets of keys, not pairs:
 *
 *   - a measured key the baseline does not have is a NEW clone and fails, naming both spans —
 *     including when its file pair is already known, which is the hole this replaced;
 *   - a known key passes wherever it ended up;
 *   - `--update` only keeps keys it already knew (a key that disappeared is dropped), so a new
 *     clone can never slip into the baseline through an update: accepting one is `--force`, a
 *     decision a human makes and the commit records.
 */
const DUPLICATE_KEY_VERSION = 2;
const DUPLICATE_KEY_LENGTH = 16;

/** Words that carry the shape of the code: they cannot be renamed, so they stay in the key. */
const CLONE_KEYWORDS = new Set([
  'abstract',
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'namespace',
  'new',
  'null',
  'of',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'set',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'unique',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

/**
 * One pass, ordered so that the ambiguous openers are decided before the alternatives that would
 * swallow them: block and line comments, then quoted strings, then template literals, then members,
 * then plain identifiers (unicode aware), then the single-character catch-all that keeps every
 * punctuation mark and never loses a byte.
 */
const CLONE_TOKEN =
  /(\/\*[\s\S]*?\*\/)|(\/\/[^\n]*)|('(?:\\.|[^'\\\n])*')|("(?:\\.|[^"\\\n])*")|(`(?:\\[\s\S]|[^`\\])*`)|([A-Za-z_$\u00A0-\uFFFF][\w$\u00A0-\uFFFF]*)|(\s+)|([\s\S])/g;

/**
 * The token stream the key is computed over. `fragment` comes from jscpd: the raw source of the
 * matched span, from the first side of the pair. Both sides are token-identical by definition, so
 * which side jscpd reports first does not change the key, and neither does a comment that only one
 * side carries — it is dropped here.
 */
function normaliseClone(fragment) {
  const tokens = [];
  let previous = '';
  CLONE_TOKEN.lastIndex = 0;
  for (let match = CLONE_TOKEN.exec(fragment); match !== null; match = CLONE_TOKEN.exec(fragment)) {
    const [, blockComment, lineComment, singleQuoted, doubleQuoted, template, identifier] = match;
    if (blockComment !== undefined || lineComment !== undefined) continue;
    if (match[0].trim() === '') continue;
    if (singleQuoted !== undefined || doubleQuoted !== undefined || template !== undefined) {
      tokens.push(match[0]);
      previous = 'literal';
      continue;
    }
    if (identifier !== undefined) {
      const isMember = previous === '.' || previous === '?.';
      tokens.push(isMember || CLONE_KEYWORDS.has(identifier) ? identifier : '$');
      previous = identifier;
      continue;
    }
    tokens.push(match[0]);
    previous = match[0];
  }
  return tokens;
}

const duplicateKeyFor = (fragment) =>
  createHash('sha256')
    .update(normaliseClone(fragment).join(' '))
    .digest('hex')
    .slice(0, DUPLICATE_KEY_LENGTH);

const cloneSpan = (side) => `${side.file}:${side.start}-${side.end}`;

/** Both spans, ordered, so the report line is stable no matter which side jscpd reported first. */
function cloneWhere(clone) {
  const spans = [cloneSpan(clone.first), cloneSpan(clone.second)].sort();
  return `${spans[0]} <-> ${spans[1]}`;
}

/**
 * One entry per distinct content, not per pair: a block copied into three files is reported by
 * jscpd as several pairs (which pairs it picks is an artefact of its store, not a fact about the
 * code), and all of them carry the same key. `instances` counts the distinct locations, so the
 * report can say "known, but now in four places" without that count ever deciding pass or fail —
 * see the note on `occurrence` growth in docs/quality-gates.md.
 */
function groupBlocks(duplicates) {
  const blocks = new Map();
  for (const clone of duplicates) {
    const entry = blocks.get(clone.key) ?? {
      key: clone.key,
      tokens: clone.tokens,
      lines: clone.lines,
      instances: 0,
      where: cloneWhere(clone),
      locations: new Set(),
    };
    entry.tokens = Math.max(entry.tokens, clone.tokens);
    entry.lines = Math.max(entry.lines, clone.lines);
    entry.locations.add(`${clone.first.file}:${clone.first.start}`);
    entry.locations.add(`${clone.second.file}:${clone.second.start}`);
    entry.instances = entry.locations.size;
    entry.where = [entry.where, cloneWhere(clone)].sort()[0];
    blocks.set(clone.key, entry);
  }
  return [...blocks.values()]
    .map(({ locations, ...block }) => block)
    .sort((a, b) => a.key.localeCompare(b.key));
}

function measureDuplication() {
  const outputDir = path.join(CACHE_DIR, 'jscpd');
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });

  // Migrations are out of the duplication corpus for the same reason they are out of the size
  // gates — see docs/quality-gates.md, «Migrações e duplicação»: a `down()` recreates the schema of
  // its own moment, so the `createTable` it shares with an earlier migration cannot be extracted
  // without making two already-applied scripts depend on a file any later commit can mutate. The
  // pattern is anchored on the directory name, not on one path, so a future move does not reopen
  // the exemption. Everything else about a migration is still measured.
  const args = [
    path.join(ROOT, 'node_modules', 'jscpd', 'run-jscpd.js'),
    '--min-tokens',
    String(JSCPD_MIN_TOKENS),
    '--reporters',
    'json',
    '--output',
    outputDir,
    '--silent',
    '--absolute',
    '--ignore',
    '**/*.spec.ts,**/*.test.ts,**/*.test.tsx,**/*.d.ts,**/migrations/**',
    ...sourceRoots.map((root) => path.join(ROOT, root)),
  ];

  const started = Date.now();
  const run = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  const elapsedMs = Date.now() - started;
  if (run.status !== 0) {
    console.error(run.stdout || '');
    console.error(run.stderr || '');
    throw new Error(`jscpd exited with ${run.status}`);
  }

  const reportPath = path.join(outputDir, 'jscpd-report.json');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const total = report.statistics.total;
  const duplicates = report.duplicates
    .map((clone) => {
      if (typeof clone.fragment !== 'string' || clone.fragment === '') {
        throw new Error(
          `jscpd reported a clone without a fragment (${relativise(clone.firstFile.name)}); ` +
            'the content key cannot be computed without it',
        );
      }
      const first = relativise(clone.firstFile.name);
      const second = relativise(clone.secondFile.name);
      return {
        key: duplicateKeyFor(clone.fragment),
        tokens: clone.tokens,
        lines: clone.lines,
        first: { file: first, start: clone.firstFile.start, end: clone.firstFile.end },
        second: { file: second, start: clone.secondFile.start, end: clone.secondFile.end },
      };
    })
    .sort((a, b) => cloneWhere(a).localeCompare(cloneWhere(b)));

  return {
    percentage: total.percentage,
    clones: total.clones,
    lines: total.lines,
    tokens: total.tokens,
    sources: total.sources,
    duplicates,
    blocks: groupBlocks(duplicates),
    elapsedMs,
  };
}

function relativise(name) {
  const absolute = path.isAbsolute(name) ? name : path.join(ROOT, name);
  return path.relative(ROOT, absolute).split(path.sep).join('/');
}

// ---------------------------------------------------------------------------------------------
// Circular dependencies (dependency-cruiser)
// ---------------------------------------------------------------------------------------------
/**
 * One entry per cycle, keyed by its members in path order, so the key is stable no matter which
 * module dependency-cruiser picks as the start of the rotation. `typeOnly` records that at least
 * one edge of the cycle is an `import type` — the shape both original cycles had, and the shape a
 * value-only gate would miss entirely.
 */
function describeCycle(violation) {
  const names = violation.cycle.map((edge) => edge.name.split(path.sep).join('/'));
  const files = [...new Set(names)].sort();
  return {
    key: files.join(' <-> '),
    files,
    typeOnly: violation.cycle.some((edge) => (edge.dependencyTypes || []).includes('type-only')),
  };
}

function measureCycles() {
  const args = [
    DEPCRUISE_BIN,
    ...['apps', 'packages'],
    '--config',
    DEPCRUISE_CONFIG,
    '--output-type',
    'json',
  ];

  const started = Date.now();
  const run = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsedMs = Date.now() - started;

  let report;
  try {
    report = JSON.parse(run.stdout || '');
  } catch {
    console.error(run.stdout || '');
    console.error(run.stderr || '');
    throw new Error(`dependency-cruiser produced no JSON (exit ${run.status})`);
  }

  // Non-zero exit is the normal case when cycles exist: the JSON is the report, not the status.
  const byKey = new Map();
  for (const violation of report.summary?.violations ?? []) {
    if (violation.rule?.name !== 'no-circular') continue;
    const cycle = describeCycle(violation);
    if (!byKey.has(cycle.key)) byKey.set(cycle.key, cycle);
  }

  return {
    list: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)),
    modules: report.summary?.totalCruised ?? 0,
    elapsedMs,
  };
}

// ---------------------------------------------------------------------------------------------
// Baseline
// ---------------------------------------------------------------------------------------------
function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null;
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
}

function serialiseBaseline(baseline) {
  const files = {};
  for (const relPath of Object.keys(baseline.files).sort())
    files[relPath] = baseline.files[relPath];
  return `${JSON.stringify({ ...baseline, files }, null, 2)}\n`;
}

/**
 * Cycles live in their own file: they are a property of the module graph, not of a file, and the
 * quality baseline is rewritten per file by every `--update` — mixing the two would make the diff
 * of a cycle decision unreadable.
 */
function readCyclesBaseline() {
  if (!fs.existsSync(CYCLES_BASELINE_PATH)) return null;
  return JSON.parse(fs.readFileSync(CYCLES_BASELINE_PATH, 'utf8'));
}

function serialiseCyclesBaseline(cycles) {
  return `${JSON.stringify(
    {
      note:
        'Known circular dependencies, read by scripts/quality.mjs. Shrink-only: regenerate with ' +
        '`pnpm quality --update` (which only removes entries; `--force` records a new cycle).',
      cycles,
    },
    null,
    2,
  )}\n`;
}

function snapshot(metrics, duplication) {
  const files = {};
  for (const [relPath, entry] of [...metrics.files.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const copy = {};
    for (const key of METRIC_KEYS) {
      if (isSizeExempt(relPath, key)) continue;
      copy[key] = entry[key];
    }
    files[relPath] = copy;
  }
  return {
    note:
      'Per-file quality ratchet read by scripts/quality.mjs. Regenerate with ' +
      '`pnpm quality --update` (shrink-only; `--force` accepts growth).',
    files,
    duplication: {
      keyVersion: DUPLICATE_KEY_VERSION,
      percentage: Number(duplication.percentage.toFixed(3)),
      clones: duplication.clones,
      lines: duplication.lines,
      tokens: duplication.tokens,
      blocks: duplication.blocks,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Ratchet comparison
// ---------------------------------------------------------------------------------------------
function compare(metrics, duplication, cycles, baseline) {
  const violations = [];
  const warnings = [];

  for (const [relPath, entry] of metrics.files) {
    const recorded = baseline.files[relPath];
    const profile = profileFor(relPath);
    for (const key of METRIC_KEYS) {
      if (isSizeExempt(relPath, key)) continue;
      const value = entry[key];
      const cap = profile.caps[key];
      if (recorded) {
        const allowed = recorded[key];
        if (allowed === undefined) continue;
        if (value > allowed) {
          violations.push({
            kind: 'regression',
            file: relPath,
            metric: key,
            value,
            allowed,
            detail: `${value} > baseline ${allowed} (+${value - allowed})`,
          });
        }
      } else if (value > cap) {
        violations.push({
          kind: 'new-file',
          file: relPath,
          metric: key,
          value,
          allowed: cap,
          detail: `${value} > cap ${cap} (${profile.name} profile, file not in baseline)`,
        });
      }
    }
  }

  const allowedPercentage = baseline.duplication.percentage + DUPLICATION_HEADROOM_PP;
  if (duplication.percentage > allowedPercentage) {
    violations.push({
      kind: 'duplication',
      file: '(repo)',
      metric: 'duplication',
      value: duplication.percentage,
      allowed: allowedPercentage,
      detail:
        `${duplication.percentage.toFixed(2)}% of lines > ` +
        `baseline ${baseline.duplication.percentage.toFixed(2)}% + ${DUPLICATION_HEADROOM_PP} pp`,
    });
  }

  // Duplication, by content. The baseline keys are hashes of normalised token streams, so a clone
  // is matched wherever it sits; a key the baseline does not carry is a clone that did not exist
  // before — including inside a file pair that is already known, which is where the old pair key
  // was blind.
  if (baseline.duplication.keyVersion !== DUPLICATE_KEY_VERSION) {
    violations.push({
      kind: 'duplication-key',
      file: 'quality-baseline.json',
      metric: 'duplication',
      value: baseline.duplication.keyVersion ?? 0,
      allowed: DUPLICATE_KEY_VERSION,
      detail:
        'duplication baseline is keyed by file pair, not by clone content, so it cannot tell a new ' +
        'clone from a moved one: run `pnpm quality --update` once to migrate it',
    });
  } else {
    const knownBlocks = new Map(
      (baseline.duplication.blocks ?? []).map((block) => [block.key, block]),
    );
    for (const block of duplication.blocks) {
      const known = knownBlocks.get(block.key);
      if (!known) {
        violations.push({
          kind: 'duplication-clone',
          file: block.where.split(':')[0],
          metric: 'duplication',
          value: block.tokens,
          allowed: 0,
          detail:
            `new duplicate block ${block.key} ${block.where} (${block.tokens} tokens) — this ` +
            'content is not in the baseline; extract it, or record it with `--update --force`',
        });
        continue;
      }
      // Occurrence growth is reported, never failed on: jscpd enumerates clones pairwise, so the
      // number of reported spans for one content depends on which pairs its store picked, and a
      // block repeated inside one file lands as overlapping spans. That count is too noisy to gate
      // on, and a false failure would teach people to reach for `--force`.
      if (block.instances > known.instances) {
        warnings.push(
          `duplicate block ${block.key} now spans ${block.instances} places, baseline recorded ` +
            `${known.instances}: ${block.where} — same content, more copies`,
        );
      }
    }
  }

  // Every measured cycle must already be in cycles-baseline.json. A cycle that closes through
  // `import type` lands here too — dependency-cruiser is configured with tsPreCompilationDeps, so
  // "make the return edge a type import" is not an escape hatch.
  const knownCycles = new Set(baseline.cycles || []);
  for (const cycle of cycles.list) {
    if (knownCycles.has(cycle.key)) continue;
    violations.push({
      kind: 'cycle',
      file: cycle.files[0],
      metric: 'cycles',
      value: cycle.files.length,
      allowed: 0,
      detail:
        `new circular dependency: ${cycle.key}` +
        (cycle.typeOnly ? ' (closes through import type)' : ''),
    });
  }

  return { violations, warnings };
}

// ---------------------------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------------------------
function printTable(metrics, duplication, cycles, baseline) {
  const testCount = [...metrics.files.keys()].filter(isTest).length;
  const migrationCount = [...metrics.files.keys()].filter(isMigration).length;

  // One section per profile: the same metric rows, but each row carries the cap that profile
  // applies, so "150 lines is over the cap" reads differently for api and for web.
  const sections = PROFILES.map((profile) => {
    const files = [...metrics.files.entries()].filter(
      ([relPath]) => profileFor(relPath) === profile,
    );
    const rows = METRIC_KEYS.map((key) => {
      const cap = profile.caps[key];
      let worst = { value: -1, file: '-' };
      let overCap = 0;
      let regressions = 0;
      for (const [relPath, entry] of files) {
        const value = entry[key];
        if (isSizeExempt(relPath, key)) continue;
        if (value > cap) overCap += 1;
        const recorded = baseline?.files[relPath];
        const allowed = recorded && recorded[key] !== undefined ? recorded[key] : cap;
        if (value > allowed) regressions += 1;
        if (value > worst.value) worst = { value, file: relPath };
      }
      return {
        metric: `${METRIC_LABELS[key]}${SIZE_METRICS.has(key) ? '*' : ''}`,
        cap: String(cap),
        overCap: String(overCap),
        worst: worst.value < 0 ? '-' : String(worst.value),
        file: worst.file,
        status: regressions === 0 ? 'ok' : `FAIL (${regressions})`,
      };
    });
    return { profile, count: files.length, rows };
  });

  const allRows = sections.flatMap((section) => section.rows);
  const widths = {
    metric: Math.max(4, ...allRows.map((row) => row.metric.length)),
    cap: Math.max(3, ...allRows.map((row) => row.cap.length)),
    overCap: Math.max(8, ...allRows.map((row) => row.overCap.length)),
    worst: Math.max(5, ...allRows.map((row) => row.worst.length)),
  };

  const line = (row) =>
    `  ${row.metric.padEnd(widths.metric)}  ${row.cap.padStart(widths.cap)}  ` +
    `${row.overCap.padStart(widths.overCap)}  ${row.worst.padStart(widths.worst)}  ` +
    `${row.file}  ${row.status}`;

  console.log(
    `quality: ${metrics.files.size} files measured in ${sourceRoots.join(', ')} — ` +
      `profiles ${PROFILES.map((profile) => profile.name).join(', ')} ` +
      `(${testCount} test files and ${migrationCount} migrations exempt from size gates)`,
  );

  for (const section of sections) {
    console.log(`  [${section.profile.name}] ${section.count} files — ${section.profile.pattern}`);
    if (section.count === 0) {
      console.log('  (no file matched this profile)');
      continue;
    }
    console.log(
      `  ${'metric'.padEnd(widths.metric)}  ${'cap'.padStart(widths.cap)}  ` +
        `${'over cap'.padStart(widths.overCap)}  ${'worst'.padStart(widths.worst)}  worst file  status`,
    );
    for (const row of section.rows) console.log(line(row));
  }

  if (testCount > 0) {
    console.log(
      '  * test files (*.spec.ts, *.test.ts, *.test.tsx) are exempt from file lines, function ' +
        'lines and duplication; complexity, cognitive complexity, depth, params and statements ' +
        'still apply.',
    );
  }
  if (migrationCount > 0) {
    console.log(
      '  * migrations (apps/api/src/**/migrations/**) are exempt from file lines, function lines ' +
        'and duplication; complexity, cognitive complexity, depth, params and statements still apply.',
    );
  }

  const baselinePct = baseline ? baseline.duplication.percentage : Number.NaN;
  const delta = Number((duplication.percentage - baselinePct).toFixed(2));
  console.log(
    `  ${'duplication'.padEnd(widths.metric)}  ${`+${DUPLICATION_HEADROOM_PP}pp`.padStart(widths.cap)}  ` +
      `${duplication.clones} clones in ${duplication.blocks.length} distinct blocks, ` +
      `${duplication.sources} files, ${duplication.lines} lines duplicated: ` +
      `${duplication.percentage.toFixed(2)}% (baseline ${baselinePct.toFixed(2)}%, ` +
      `${delta > 0 ? '+' : ''}${delta.toFixed(2)} pp)`,
  );
  const knownCycles = baseline.cycles || [];
  const measuredCycles = new Set(cycles.list.map((cycle) => cycle.key));
  console.log(
    `  ${'cycles'.padEnd(widths.metric)}  ${String(cycles.list.length).padStart(widths.cap)}  ` +
      `${knownCycles.length} known, ${cycles.list.length} found — ${cycles.modules} modules, ` +
      'dependency-cruiser, import type included',
  );
  for (const key of knownCycles) {
    if (measuredCycles.has(key)) continue;
    console.log(
      `  WARN cycles  cycles-baseline.json still lists a cycle that no longer exists: ${key} ` +
        '(`pnpm quality --update` removes it)',
    );
  }
  console.log(
    `  baseline: ${Object.keys(baseline.files).length} files, ` +
      `${(baseline.duplication.blocks || []).length} known duplicate blocks (content keys), ` +
      'quality-baseline.json',
  );
  console.log(`  baseline: ${knownCycles.length} known cycles, cycles-baseline.json`);
  console.log(
    `  timings: eslint ${(metrics.elapsedMs / 1000).toFixed(1)}s, jscpd ${(duplication.elapsedMs / 1000).toFixed(1)}s, ` +
      `depcruise ${(cycles.elapsedMs / 1000).toFixed(1)}s`,
  );
}

function printViolations(violations) {
  console.log(`quality: ${violations.length} violation(s)`);
  for (const violation of violations) {
    if (violation.kind === 'duplication-clone' || violation.kind === 'duplication-key') {
      console.log(`  FAIL duplication  ${violation.detail}`);
      continue;
    }
    if (violation.kind === 'duplication') {
      console.log(`  FAIL duplication  ${violation.detail}`);
      continue;
    }
    if (violation.kind === 'cycle') {
      console.log(`  FAIL cycles  ${violation.detail}`);
      continue;
    }
    console.log(`  FAIL ${violation.file}  [${violation.metric}] ${violation.detail}`);
  }
  console.log(
    'quality: fix the regression, or — when it is justified — record it with ' +
      '`pnpm quality --update --force` and explain the exception in the commit body.',
  );
}

// ---------------------------------------------------------------------------------------------
// --update
// ---------------------------------------------------------------------------------------------
/**
 * Duplication half of `--update`, kept separate because it has its own rules.
 *
 * Three regimes, in this order:
 *
 *   1. `--force` records everything, including a new clone. That is the only door growth fits
 *      through, and the commit body has to say why.
 *   2. a legacy baseline (no `keyVersion`, keys stored as file pairs) is migrated: every measured
 *      block is recorded, because a legacy file has no content keys to be shrink-only against.
 *      This happens exactly once per repository and prints a `migrate` line per block.
 *   3. otherwise it is shrink-only: keys the baseline already had are kept, keys that disappeared
 *      are dropped, and a measured key that is not in the baseline is REFUSED — printed, not
 *      written — so `--update` can never turn a new clone green. The caller exits 1 in that case.
 */
function updateDuplication(baseline, duplication, force) {
  const recorded = baseline?.duplication;
  const legacy = recorded?.keyVersion !== DUPLICATE_KEY_VERSION;
  const known = new Map((recorded?.blocks ?? []).map((block) => [block.key, block]));
  const measured = duplication.blocks;
  const changes = [];
  const refused = [];

  let blocks;
  if (legacy || force) {
    blocks = measured;
    for (const block of measured) {
      if (known.has(block.key)) continue;
      changes.push(
        `${legacy ? 'migrate' : '+'} duplicate block ${block.key} ${block.where} (${block.tokens} tokens)`,
      );
    }
    if (legacy) {
      changes.unshift(
        'migrate duplication keys: file pairs -> clone content ' +
          `(keyVersion ${recorded?.keyVersion ?? 'none'} -> ${DUPLICATE_KEY_VERSION})`,
      );
    }
  } else {
    blocks = measured.filter((block) => known.has(block.key));
    for (const block of measured) {
      if (known.has(block.key)) continue;
      refused.push(
        `new duplicate block ${block.key} ${block.where} (${block.tokens} tokens) was NOT recorded`,
      );
    }
    for (const block of known.values()) {
      if (measured.some((entry) => entry.key === block.key)) continue;
      changes.push(`- duplicate block ${block.key} ${block.where}`);
    }
  }

  return {
    blocks,
    changes,
    refused,
    keyVersion: DUPLICATE_KEY_VERSION,
    legacy,
  };
}

function updateBaseline(baseline, cyclesBaseline, metrics, duplication, cycles, force) {
  const current = snapshot(metrics, duplication);
  const changes = [];
  const files = {};

  for (const [relPath, entry] of Object.entries(current.files)) {
    const recorded = baseline?.files[relPath];
    if (!recorded) {
      files[relPath] = entry;
      changes.push(`+ ${relPath}`);
      continue;
    }
    const merged = {};
    for (const key of METRIC_KEYS) {
      if (entry[key] === undefined) {
        if (recorded[key] !== undefined) changes.push(`- ${relPath} ${key}`);
        continue;
      }
      const old = recorded[key];
      const allowed = force || old === undefined ? entry[key] : Math.min(old, entry[key]);
      merged[key] = allowed;
      if (allowed !== old) changes.push(`~ ${relPath} ${key} ${old ?? '-'} -> ${allowed}`);
    }
    files[relPath] = merged;
  }

  for (const relPath of Object.keys(baseline?.files || {})) {
    if (files[relPath]) continue;
    changes.push(`- ${relPath}`);
  }

  const oldPercentage = baseline?.duplication?.percentage;
  const measuredPercentage = Number(current.duplication.percentage.toFixed(3));
  const percentage =
    oldPercentage === undefined || force
      ? measuredPercentage
      : Math.min(oldPercentage, measuredPercentage);
  if (percentage !== oldPercentage) {
    changes.push(`~ duplication ${oldPercentage ?? '-'}% -> ${percentage}%`);
  }

  const duplicated = updateDuplication(baseline, duplication, force);
  changes.push(...duplicated.changes);

  const next = {
    note: current.note,
    files,
    duplication: {
      keyVersion: DUPLICATE_KEY_VERSION,
      percentage: Number(percentage.toFixed(3)),
      clones: current.duplication.clones,
      lines: current.duplication.lines,
      tokens: current.duplication.tokens,
      blocks: duplicated.blocks,
    },
  };

  fs.writeFileSync(BASELINE_PATH, serialiseBaseline(next));

  // Cycles: `--update` drops the entries that are gone and keeps the rest; it never records a new
  // cycle (that is what `--force` is for), so the ratchet cannot grow by accident either.
  const knownCycles = cyclesBaseline?.cycles || [];
  const measuredCycles = cycles.list.map((cycle) => cycle.key).sort();
  const cycleKeys = force
    ? measuredCycles
    : measuredCycles.filter((key) => knownCycles.includes(key));
  for (const key of cycleKeys) if (!knownCycles.includes(key)) changes.push(`+ cycle ${key}`);
  for (const key of knownCycles) if (!measuredCycles.includes(key)) changes.push(`- cycle ${key}`);
  fs.writeFileSync(CYCLES_BASELINE_PATH, serialiseCyclesBaseline(cycleKeys));

  if (changes.length === 0 && duplicated.refused.length === 0) {
    console.log('quality: baseline updated (no changes)');
  } else {
    const regime = force ? 'growth allowed' : duplicated.legacy ? 'migration' : 'shrink-only';
    console.log(
      `quality: baseline updated (${regime}), ${changes.length} change(s)` +
        (duplicated.refused.length > 0 ? `, ${duplicated.refused.length} refused` : ''),
    );
    for (const change of changes) console.log(`  ${change}`);
    for (const refusal of duplicated.refused) console.log(`  ! ${refusal}`);
  }
  if (duplicated.refused.length > 0) {
    console.log(
      'quality: --update is shrink-only for duplication; a new clone is recorded only by ' +
        '`--update --force`, with the reason in the commit body. The gate stays red until then.',
    );
  }
  return { ...next, cycles: cycleKeys, refusedDuplication: duplicated.refused };
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------
async function main() {
  const { update, force } = parseArgs(process.argv.slice(2));
  const baseline = readBaseline();
  const cyclesBaseline = readCyclesBaseline();
  if (!update) {
    const missing = [
      baseline ? null : 'quality-baseline.json',
      cyclesBaseline ? null : 'cycles-baseline.json',
    ].filter(Boolean);
    if (missing.length > 0) {
      console.error(
        `quality: ${missing.join(' and ')} not found. Create it with \`pnpm quality --update --force\`.`,
      );
      process.exit(1);
    }
  }

  const metrics = await measureMetrics();
  if (metrics.files.size === 0) {
    console.error('quality: no source files matched — check the source roots');
    process.exit(1);
  }
  const duplication = measureDuplication();
  const cycles = measureCycles();

  if (update) {
    const next = updateBaseline(baseline, cyclesBaseline, metrics, duplication, cycles, force);
    printTable(metrics, duplication, cycles, next);
    // A shrink-only update that had to refuse a new clone leaves the tree red: exiting 0 here
    // would let a script mistake "I refused to record it" for "the ratchet accepted it".
    process.exit(next.refusedDuplication.length > 0 ? 1 : 0);
  }

  printTable(metrics, duplication, cycles, { ...baseline, cycles: cyclesBaseline.cycles });
  const { violations, warnings } = compare(metrics, duplication, cycles, {
    ...baseline,
    cycles: cyclesBaseline.cycles,
  });
  for (const warning of warnings) console.log(`  WARN duplication  ${warning}`);
  if (violations.length > 0) {
    printViolations(violations);
    process.exit(1);
  }
  console.log('QUALITY: PASS');
}

// `scripts/probe-duplication-key.mjs` imports `duplicateKeyFor` to assert that a moved, renamed
// clone keeps its key and a new one does not. Importing must not run the gate, so `main` only runs
// when this file is the entry point.
export { duplicateKeyFor };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
