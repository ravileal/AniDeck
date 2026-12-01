#!/usr/bin/env node
/**
 * Change coupling — report only.
 *
 * Which files keep changing together in the same commit. This measures coupling as *practised*,
 * not as declared: two files that always move together are coupled even when neither imports the
 * other, and two files that import each other but never change together are not. Tornhill-style
 * pair metrics over `git log`:
 *
 *   shared        commits that touched both files
 *   commits_a/b   commits that touched each file (inside the filtered window)
 *   support       shared / min(commits_a, commits_b) — how much of the rarer file's churn drags
 *                 the other one along. 1.0 means "every time the rare one moved, the other moved".
 *   confidence    shared / commits_a and shared / commits_b — the directional view: of all the
 *                 changes to a, how many also touched b.
 *
 * Every filter below exists to keep the number truthful, and each one is reported:
 *
 *   1. `--no-merges` is mandatory. `git log` is never run without it: a merge commit lists both
 *      sides of the branch, so it would count a file twice in the same logical change and inflate
 *      every pair that the merged branch touched. The count of merges skipped is reported.
 *   2. Commits touching more than `--max-files-per-commit` (default 25) are dropped. A mechanical
 *      refactor, a formatter run or a dependency bump couples everything to everything; a pair
 *      that only ever meets inside such a commit says nothing about the code.
 *   3. Renames are followed (`-M`). `--name-status` is used instead of `--name-only` so the `R`
 *      entries carry the old path: every historical path is folded into the name the file has
 *      today, otherwise a renamed file would look like two half-files with half the churn each.
 *   4. Generated and noise paths are ignored (lockfiles, the quality baselines, docs and markdown,
 *      dist/build output, snapshots). `--ignore=<glob,...>` extends that list.
 *   5. `--exclude-message=<regex>` drops commits by subject, which is how the refactor waves are
 *      taken out of the window: `refactor(...)` and `chore(quality)` are our own mass edits (a
 *      screen split into a dozen files, a baseline ratchet touching one JSON), and they manufacture
 *      coupling between files that merely happened to be in the same wave.
 *   6. Both files need at least `--min-commits` (default 3) changes in the window before a pair is
 *      considered. With one or two commits a "pair" is an accident, not a habit.
 *
 * Thresholds: `--min-support` applies to the weaker direction (the rarer file), `--min-confidence`
 * to the stronger direction (the file whose churn drags the other along). Together they say "this
 * pair moves together often enough, and at least one of them almost never moves alone".
 *
 * Ranking: by `score = support × (shared / sqrt(avg files per shared commit))`. Support says how
 * tightly the pair moves; the second factor rewards evidence and punishes width, because the same
 * six co-changes spread over 20-file refactors is weaker evidence than six co-changes in 3-file
 * commits. Ties fall back to support, then the pair name for stability.
 *
 * Usage:
 *   node scripts/change-coupling.mjs [--since=<ref|date>] [--until=<ref|date>]
 *     [--min-support=0.5] [--min-confidence=0.6] [--min-commits=3]
 *     [--max-files-per-commit=25] [--top=20] [--json]
 *     [--ignore=<glob,...>] [--exclude-message=<regex>]
 *
 * Report only: this script writes nothing and is not wired into the gate, husky or CI.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Paths whose churn says nothing about the code. A lockfile changes with every dependency, the
 * quality baselines are rewritten by `pnpm quality --update`, docs and markdown follow the spec
 * waves, and dist/build/snapshot output is generated. Patterns without a `/` match the basename at
 * any depth (`*.md` also catches `docs/plan.md`, but `docs/**` states the intent).
 */
export const DEFAULT_IGNORES = [
  // lockfiles
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'npm-shrinkwrap.json',
  '*.lock',
  // generated baselines, rewritten mechanically
  'quality-baseline.json',
  'cycles-baseline.json',
  // documentation
  'docs/**',
  '*.md',
  // build output
  'dist/**',
  'build/**',
  '**/dist/**',
  '**/build/**',
  'coverage/**',
  '**/*.tsbuildinfo',
  // vendored binaries (the player tarball is renamed on every version bump)
  'vendor/**',
  // snapshot files
  '**/__snapshots__/**',
  '**/*.snap',
];

export const DEFAULTS = {
  since: null,
  until: null,
  minSupport: 0.5,
  minConfidence: 0.6,
  minCommits: 3,
  maxFilesPerCommit: 25,
  top: 20,
  json: false,
  ignore: [],
  excludeMessage: null,
};

// ---------------------------------------------------------------------------------------------
// Globs
// ---------------------------------------------------------------------------------------------
/**
 * Segment-wise glob, same semantics as scripts/quality.mjs: `*` is one path segment, `**` is zero
 * or more segments. A pattern without a `/` is matched against the basename at any depth, so
 * `*.snap` covers `apps/web/src/__snapshots__/x.snap` without forcing the caller to write `**`.
 */
export function globMatch(filePath, pattern) {
  const target = filePath.replace(/^\.\//, '');
  if (!pattern.includes('/'))
    return wildcardMatch(target.slice(target.lastIndexOf('/') + 1), pattern);
  return matchSegments(target.split('/'), 0, pattern.split('/'), 0);
}

function wildcardMatch(text, pattern) {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${source}$`).test(text);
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
  if (!wildcardMatch(parts[partIndex], segments[segmentIndex])) return false;
  return matchSegments(parts, partIndex + 1, segments, segmentIndex + 1);
}

export const matchesAnyGlob = (filePath, patterns) =>
  patterns.some((pattern) => globMatch(filePath, pattern));

// ---------------------------------------------------------------------------------------------
// git log parsing
// ---------------------------------------------------------------------------------------------
/**
 * `git log -M --no-merges --name-status --pretty=format:%H%x00%s` output. A commit header is a
 * 40-hex sha followed by NUL and the subject; the lines after it are `STATUS<TAB>path`, or
 * `R<score><TAB>old<TAB>new` for a rename. `R` and `C` both keep the second path (the file that
 * exists after the commit) and `R` also keeps the first one, for the rename map.
 */
export function parseGitLog(text) {
  const commits = [];
  let current = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') continue;
    const header = /^([0-9a-f]{40})\x00(.*)$/.exec(line);
    if (header) {
      current = { sha: header[1], subject: header[2], changes: [] };
      commits.push(current);
      continue;
    }
    if (!current) continue;
    const fields = line.split('\t');
    const status = fields[0]?.[0] ?? '';
    if ((status === 'R' || status === 'C') && fields[1] && fields[2]) {
      current.changes.push({ status, from: fields[1], path: fields[2] });
    } else if (fields[1]) {
      current.changes.push({ status, path: fields[1] });
    }
  }
  return commits;
}

/**
 * old path -> current path, from every rename in the window. `git log` yields newest first, so the
 * first rename recorded for a name is the most recent one; a chain (a->b, later b->c) resolves
 * transitively in `canonicalPath`.
 */
export function buildRenameMap(commits) {
  const map = new Map();
  for (const commit of commits) {
    for (const change of commit.changes) {
      if (change.status !== 'R' || !change.from || !change.path) continue;
      if (change.from === change.path) continue;
      if (!map.has(change.from)) map.set(change.from, change.path);
    }
  }
  return map;
}

export function canonicalPath(filePath, renameMap) {
  let current = filePath;
  const seen = new Set([current]);
  while (renameMap.has(current)) {
    const next = renameMap.get(current);
    if (seen.has(next)) break;
    seen.add(next);
    current = next;
  }
  return current;
}

/** Canonical paths touched by one commit, deduped (a rename+edit lists the file once). */
export function touchedFiles(commit, { renameMap, isIgnored }) {
  const files = new Set();
  for (const change of commit.changes) {
    const canonical = canonicalPath(change.path, renameMap);
    if (isIgnored(change.path) || isIgnored(canonical)) continue;
    files.add(canonical);
  }
  return [...files].sort();
}

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------
export function filterCommits(commits, options) {
  const renameMap = buildRenameMap(commits);
  const patterns = [...DEFAULT_IGNORES, ...(options.ignore ?? [])];
  const isIgnored = (filePath) => matchesAnyGlob(filePath, patterns);
  const dropped = { excludedMessage: 0, empty: 0, tooLarge: 0 };
  const kept = [];
  const filesInHistory = new Set();

  for (const commit of commits) {
    for (const change of commit.changes) filesInHistory.add(change.path);
    if (options.excludeMessage && options.excludeMessage.test(commit.subject)) {
      dropped.excludedMessage += 1;
      continue;
    }
    const files = touchedFiles(commit, { renameMap, isIgnored });
    if (files.length === 0) {
      dropped.empty += 1;
      continue;
    }
    if (files.length > options.maxFilesPerCommit) {
      dropped.tooLarge += 1;
      continue;
    }
    kept.push({ sha: commit.sha, subject: commit.subject, files });
  }

  return { kept, dropped, filesInHistory: filesInHistory.size };
}

// ---------------------------------------------------------------------------------------------
// Coupling
// ---------------------------------------------------------------------------------------------
const pairKey = (a, b) => `${a}\x00${b}`;

/**
 * Per-file commit counts and per-pair co-change counts over the kept commits. Pair keys are built
 * from the sorted path pair, so a pair is counted once per commit no matter the file order.
 */
export function countCoupling(kept) {
  const fileCommits = new Map();
  const pairShared = new Map();
  const pairFilesPerCommit = new Map();

  for (const commit of kept) {
    const files = commit.files;
    for (const file of files) fileCommits.set(file, (fileCommits.get(file) ?? 0) + 1);
    for (let i = 0; i < files.length; i += 1) {
      for (let j = i + 1; j < files.length; j += 1) {
        const key = pairKey(files[i], files[j]);
        pairShared.set(key, (pairShared.get(key) ?? 0) + 1);
        pairFilesPerCommit.set(key, (pairFilesPerCommit.get(key) ?? 0) + files.length);
      }
    }
  }
  return { fileCommits, pairShared, pairFilesPerCommit };
}

/**
 * Pairs that pass both thresholds, ranked. `support` is the weaker direction, `confidence` is the
 * stronger one; `min-commits` is checked against each side separately.
 */
export function rankPairs({ fileCommits, pairShared, pairFilesPerCommit }, options) {
  const pairs = [];
  for (const [key, shared] of pairShared) {
    const [a, b] = key.split('\x00');
    const commitsA = fileCommits.get(a) ?? 0;
    const commitsB = fileCommits.get(b) ?? 0;
    if (commitsA < options.minCommits || commitsB < options.minCommits) continue;
    const support = shared / Math.min(commitsA, commitsB);
    const confidenceAB = shared / commitsA;
    const confidenceBA = shared / commitsB;
    if (support < options.minSupport) continue;
    if (Math.max(confidenceAB, confidenceBA) < options.minConfidence) continue;
    const avgFiles = pairFilesPerCommit.get(key) / shared;
    // Ranking: shared commits discounted by the width of those commits.
    const signal = shared / Math.sqrt(avgFiles);
    pairs.push({
      files: [a, b],
      pair: `${a} <-> ${b}`,
      shared,
      commitsA,
      commitsB,
      support,
      confidenceAB,
      confidenceBA,
      avgFiles,
      signal,
      score: support * signal,
    });
  }

  pairs.sort((x, y) => y.score - x.score || y.support - x.support || x.pair.localeCompare(y.pair));
  return pairs;
}

/** Filter + count + rank. Pure: takes the parsed commits, returns numbers, no git. */
export function analyse(commits, options) {
  const { kept, dropped, filesInHistory } = filterCommits(commits, options);
  const counts = countCoupling(kept);
  const pairs = rankPairs(counts, options);
  return {
    commits: kept.length,
    filesConsidered: counts.fileCommits.size,
    filesInHistory,
    pairsEvaluated: counts.pairShared.size,
    pairsMatched: pairs.length,
    dropped,
    pairs,
  };
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------
const USAGE = `usage: node scripts/change-coupling.mjs [options]

  --since=<ref|date>          start of the window (git --since)
  --until=<ref|date>          end of the window (git --until)
  --min-support=<0..1>        weaker direction floor (default 0.5)
  --min-confidence=<0..1>     stronger direction floor (default 0.6)
  --min-commits=<n>           commits touching each file before a pair counts (default 3)
  --max-files-per-commit=<n>  drop commits larger than this (default 25)
  --top=<n>                   pairs in the report (default 20)
  --ignore=<glob,...>         extra ignore globs, on top of the built-in list
  --exclude-message=<regex>   drop commits whose subject matches
  --json                      machine readable output (stdout carries only JSON)
  --help                      this text

Merges are always excluded (--no-merges): a merge lists both sides of the branch and would count
every file once per side.`;

export class UsageError extends Error {}

const NUMBER_FLAGS = {
  '--min-support': 'minSupport',
  '--min-confidence': 'minConfidence',
  '--min-commits': 'minCommits',
  '--max-files-per-commit': 'maxFilesPerCommit',
  '--top': 'top',
};

const STRING_FLAGS = {
  '--since': 'since',
  '--until': 'until',
  '--ignore': 'ignore',
  '--exclude-message': 'excludeMessage',
};

export function parseArgs(argv) {
  const options = { ...DEFAULTS, ignore: [] };
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    const equal = arg.indexOf('=');
    const flag = equal === -1 ? arg : arg.slice(0, equal);
    const inlineValue = equal === -1 ? null : arg.slice(equal + 1);

    if (flag in NUMBER_FLAGS) {
      const raw = inlineValue ?? argv[++index];
      if (raw === undefined || raw === '') throw new UsageError(`${flag} needs a value`);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new UsageError(`${flag} expects a number, got ${raw}`);
      options[NUMBER_FLAGS[flag]] = value;
      continue;
    }
    if (flag in STRING_FLAGS) {
      const raw = inlineValue ?? argv[++index];
      if (raw === undefined) throw new UsageError(`${flag} needs a value`);
      if (flag === '--ignore') {
        options.ignore.push(
          ...raw
            .split(',')
            .map((pattern) => pattern.trim())
            .filter(Boolean),
        );
      } else {
        options[STRING_FLAGS[flag]] = raw;
      }
      continue;
    }
    throw new UsageError(`unknown argument ${arg}`);
  }

  for (const [key, label] of [
    ['minSupport', '--min-support'],
    ['minConfidence', '--min-confidence'],
  ]) {
    if (options[key] < 0 || options[key] > 1) throw new UsageError(`${label} must be 0..1`);
  }
  for (const [key, label, floor] of [
    ['minCommits', '--min-commits', 1],
    ['maxFilesPerCommit', '--max-files-per-commit', 2],
    ['top', '--top', 1],
  ]) {
    if (!Number.isInteger(options[key]) || options[key] < floor) {
      throw new UsageError(`${label} must be an integer >= ${floor}`);
    }
  }
  if (options.excludeMessage !== null) {
    try {
      options.excludeMessage = new RegExp(options.excludeMessage);
    } catch (error) {
      throw new UsageError(`--exclude-message is not a valid regex: ${error.message}`);
    }
  }

  return { options, help };
}

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function git(args) {
  const run = spawnSync('git', ['-C', ROOT, ...args], {
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new Error(`git ${args[0]} failed (${run.status}): ${(run.stderr || '').trim()}`);
  }
  return run.stdout;
}

/** `--since`/`--until` accept a date or a ref: a ref becomes a revision range, a date stays a
 * `--since`/`--until` filter. `git log --since=main~50` is silently meaningless, so the ref has to
 * be recognised here instead of being handed to git as a date. */
function resolveRef(value) {
  if (!value) return null;
  const run = spawnSync(
    'git',
    ['-C', ROOT, 'rev-parse', '--verify', '--quiet', `${value}^{commit}`],
    {
      encoding: 'utf8',
    },
  );
  return run.status === 0 && run.stdout.trim() ? run.stdout.trim() : null;
}

function readWindow(options) {
  const sinceRef = resolveRef(options.since);
  const untilRef = resolveRef(options.until);
  const revisions = [];
  const dateFilters = [];

  if (sinceRef && untilRef) revisions.push(`${sinceRef}..${untilRef}`);
  else if (sinceRef) revisions.push(`${sinceRef}..HEAD`);
  else if (untilRef) revisions.push(untilRef);
  if (!sinceRef && options.since) dateFilters.push(`--since=${options.since}`);
  if (!untilRef && options.until) dateFilters.push(`--until=${options.until}`);
  // `git log` defaults to HEAD; `rev-list` does not accept a date filter without a revision.
  const revListRevisions = revisions.length > 0 ? revisions : ['HEAD'];

  const log = git([
    'log',
    '-M',
    '--no-merges',
    '--name-status',
    '--pretty=format:%H%x00%s',
    ...revisions,
    ...dateFilters,
  ]);
  const merges = Number(
    git(['rev-list', '--merges', '--count', ...revListRevisions, ...dateFilters]).trim() || '0',
  );
  const head = (untilRef ?? git(['rev-parse', 'HEAD']).trim()).trim();
  return { commits: parseGitLog(log), merges, head };
}

const percent = (value) => value.toFixed(2);

function printReport({ options, merges, head, result }) {
  const { dropped } = result;
  const rows = result.pairs.slice(0, options.top);

  console.log(
    `change-coupling: ${result.commits} commits analysed in ${head.slice(0, 7)}` +
      (options.since || options.until
        ? ` (window ${options.since ?? 'start'}..${options.until ?? 'HEAD'})`
        : ''),
  );

  if (rows.length === 0) {
    console.log('  no pair passed the thresholds');
  } else {
    const widths = {
      support: Math.max(7, ...rows.map((row) => percent(row.support).length)),
      shared: Math.max(6, ...rows.map((row) => String(row.shared).length)),
      ab: Math.max(5, ...rows.map((row) => percent(row.confidenceAB).length)),
      ba: Math.max(5, ...rows.map((row) => percent(row.confidenceBA).length)),
      files: Math.max(12, ...rows.map((row) => row.avgFiles.toFixed(1).length)),
    };
    console.log(
      `  ${'support'.padStart(widths.support)}  ${'shared'.padStart(widths.shared)}  ` +
        `${'conf'.padStart(widths.ab)}  ${'conf'.padStart(widths.ba)}  ` +
        `${'files/commit'.padStart(widths.files)}  pair (a -> b / b -> a)`,
    );
    for (const row of rows) {
      console.log(
        `  ${percent(row.support).padStart(widths.support)}  ` +
          `${String(row.shared).padStart(widths.shared)}  ` +
          `${percent(row.confidenceAB).padStart(widths.ab)}  ` +
          `${percent(row.confidenceBA).padStart(widths.ba)}  ` +
          `${row.avgFiles.toFixed(1).padStart(widths.files)}  ${row.pair}`,
      );
    }
    if (result.pairs.length > rows.length) {
      console.log(`  ... ${result.pairs.length - rows.length} more pair(s) above the thresholds`);
    }
  }

  console.log(
    `  summary: ${result.commits} commits analysed, ${merges} merges skipped (--no-merges), ` +
      `${dropped.empty} noise-only, ${dropped.tooLarge} over ${options.maxFilesPerCommit} files, ` +
      `${dropped.excludedMessage} excluded by message`,
  );
  console.log(
    `  files: ${result.filesConsidered} considered of ${result.filesInHistory} touched in the window; ` +
      `${result.pairsEvaluated} pairs seen, ${result.pairsMatched} above the thresholds ` +
      `(min-commits ${options.minCommits}, min-support ${percent(options.minSupport)}, ` +
      `min-confidence ${percent(options.minConfidence)})`,
  );
  console.log(
    `  ignored by default: lockfiles, quality-baseline.json, cycles-baseline.json, docs/**, *.md, ` +
      `dist|build output, snapshots` +
      (options.ignore.length > 0 ? `; extra: ${options.ignore.join(', ')}` : ''),
  );
  if (options.excludeMessage) {
    console.log(`  excluded messages: /${options.excludeMessage.source}/`);
  }
  console.log(
    '  caveat: ranking is co-change, not causation — refactor waves and baseline ratchets make ' +
      'files move together without any design relation, which is why --exclude-message exists.',
  );
}

function printJson({ options, merges, head, result }) {
  const payload = {
    head,
    window: { since: options.since, until: options.until },
    filters: {
      merges: 'excluded (mandatory)',
      maxFilesPerCommit: options.maxFilesPerCommit,
      minCommits: options.minCommits,
      minSupport: options.minSupport,
      minConfidence: options.minConfidence,
      ignore: [...DEFAULT_IGNORES, ...options.ignore],
      excludeMessage: options.excludeMessage ? options.excludeMessage.source : null,
    },
    summary: {
      commitsInWindow:
        result.commits +
        merges +
        result.dropped.empty +
        result.dropped.tooLarge +
        result.dropped.excludedMessage,
      commitsAnalysed: result.commits,
      mergesSkipped: merges,
      droppedNoiseOnly: result.dropped.empty,
      droppedTooLarge: result.dropped.tooLarge,
      droppedByMessage: result.dropped.excludedMessage,
      filesConsidered: result.filesConsidered,
      filesTouchedInWindow: result.filesInHistory,
      pairsEvaluated: result.pairsEvaluated,
      pairsMatched: result.pairsMatched,
    },
    pairs: result.pairs.slice(0, options.top),
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`change-coupling: ${error.message}`);
    console.error(USAGE);
    process.exit(2);
  }

  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const { options } = parsed;
  let window;
  try {
    window = readWindow(options);
  } catch (error) {
    console.error(`change-coupling: ${error.message}`);
    process.exit(1);
  }

  const result = analyse(window.commits, options);
  const report = { options, merges: window.merges, head: window.head, result };
  if (options.json) printJson(report);
  else printReport(report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
