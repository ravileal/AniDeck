#!/usr/bin/env node
/**
 * Dependency audit gate.
 *
 * `pnpm audit --json` knows one thing well: which versions in the lockfile sit inside a published
 * advisory range. It does not know whether this repo can act on that advisory, and a gate that
 * fails on something nobody can fix is a gate people turn off — so the policy here is narrower
 * than `pnpm audit --audit-level=high`:
 *
 *   blocking  critical or high AND a patched version is published (fixAvailable)
 *   warn      critical or high AND no patched version is published — reported with the reason,
 *             exit 2, so CI can pass while the log still says why
 *   ignored   moderate, low and info — listed, never a verdict
 *
 * Why the "fix exists" test is derived and not read: pnpm's JSON report is the npm-v6 shape
 * (`advisories` keyed by id, `patched_versions`, no `fixAvailable`, and an empty `actions` array
 * even when every advisory has a fix). So `fixAvailable` is computed from `patched_versions`: a
 * concrete floor version means a patched release exists. The kind says whether moving to it stays
 * inside the installed major (`in-range`, a plain `pnpm update` can do it) or crosses one
 * (`major-bump`, an intentional upgrade). Both count as a fix, exactly like npm's
 * `fixAvailable: { isSemVerMajor: true }`.
 *
 * Exit codes:
 *   0  no blocking advisory            (`AUDIT: CLEAN …`)
 *   1  at least one blocking advisory  (`AUDIT: FAIL …`)
 *   2  only unfixable critical/high    (`AUDIT: WARN …`) — the non-blocking class
 *   3  the audit could not run         (`AUDIT: ERROR …`) — pnpm missing, registry unreachable,
 *      or output that is not JSON; never reported as clean
 *
 * Usage:
 *   node scripts/check-audit.mjs             # human report, exit per contract
 *   node scripts/check-audit.mjs --json      # machine report on stdout, nothing else
 *   node scripts/check-audit.mjs --strict    # any critical/high blocks, fixable or not
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOCKING_SEVERITIES = new Set(['critical', 'high']);
const SEVERITY_ORDER = ['critical', 'high', 'moderate', 'low', 'info'];
const EXIT = { clean: 0, blocking: 1, warn: 2, error: 3 };
const MAX_BUFFER = 64 * 1024 * 1024;

/** First concrete `X.Y.Z` in a range string, with its major, or null. */
function firstVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''));
  if (!match) return null;
  return { raw: match[0], major: Number(match[1]) };
}

/**
 * Does a patched release exist, and does reaching it cross a major?
 *
 * `<0.0.0` is npm's way of saying "no fixed version"; an empty string is pnpm's. Everything else
 * names a floor, which is a version somebody can install.
 */
function fixFor(advisory, installed) {
  const patched = String(advisory.patched_versions ?? '').trim();
  if (!patched) return { available: false, reason: 'no patched version is published' };
  if (/^<\s*0\.0\.0$/.test(patched)) {
    return { available: false, reason: 'the advisory marks every release vulnerable (<0.0.0)' };
  }
  const floor = firstVersion(patched);
  if (!floor) return { available: false, reason: `patched_versions "${patched}" names no release` };
  const majors = installed
    .map(firstVersion)
    .filter(Boolean)
    .map((version) => version.major);
  const sameMajor = majors.length > 0 && majors.every((major) => major === floor.major);
  return { available: true, target: floor.raw, kind: sameMajor ? 'in-range' : 'major-bump' };
}

/** `pnpm audit --json` → advisories, or a reason the audit could not be read. */
function runAudit() {
  const pnpm = process.env.PNPM || 'pnpm';
  const result = spawnSync(pnpm, ['audit', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
  });
  if (result.error) {
    return { error: `could not start ${pnpm}: ${result.error.message}` };
  }
  const stdout = String(result.stdout ?? '').trim();
  if (!stdout) {
    const stderr = String(result.stderr ?? '')
      .trim()
      .split('\n')
      .slice(-3)
      .join(' ');
    return { error: `pnpm audit printed nothing (exit ${result.status}) ${stderr}`.trim() };
  }
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return { error: 'pnpm audit output is not JSON (a registry or auth error looks like this)' };
  }
  try {
    return { data: JSON.parse(stdout.slice(start, end + 1)), pnpm };
  } catch (error) {
    return { error: `pnpm audit output is not valid JSON: ${error.message}` };
  }
}

function collectFindings(data, strict) {
  const findings = [];
  for (const [advisoryId, advisory] of Object.entries(data.advisories ?? {})) {
    const severity = String(advisory.severity ?? 'unknown').toLowerCase();
    const versioned = Array.isArray(advisory.findings) ? advisory.findings : [];
    const installed = [...new Set(versioned.map((entry) => entry.version).filter(Boolean))];
    const paths = [...new Set(versioned.flatMap((entry) => entry.paths ?? []))];
    const fix = fixFor(advisory, installed);
    const blocking = BLOCKING_SEVERITIES.has(severity) && (strict || fix.available);
    findings.push({
      advisoryId: Number(advisoryId),
      severity,
      package: advisory.module_name ?? '(unknown)',
      installed,
      paths,
      vulnerable: advisory.vulnerable_versions ?? null,
      fixAvailable: fix.available,
      fixTarget: fix.available ? fix.target : null,
      fixKind: fix.available ? fix.kind : null,
      fixReason: fix.available ? null : fix.reason,
      blocking,
      recommendation: advisory.recommendation ?? null,
      url: advisory.url ?? null,
      cves: advisory.cves ?? [],
    });
  }
  const rank = (severity) => {
    const index = SEVERITY_ORDER.indexOf(severity);
    return index === -1 ? SEVERITY_ORDER.length : index;
  };
  findings.sort(
    (a, b) =>
      rank(a.severity) - rank(b.severity) ||
      a.package.localeCompare(b.package) ||
      a.advisoryId - b.advisoryId,
  );
  return findings;
}

function countsBy(findings, predicate) {
  const counts = {};
  for (const severity of SEVERITY_ORDER) counts[severity] = 0;
  for (const finding of findings) {
    if (predicate(finding)) counts[finding.severity] = (counts[finding.severity] ?? 0) + 1;
  }
  return counts;
}

function report(findings, data, options) {
  const blocking = findings.filter((finding) => finding.blocking);
  const warnings = findings.filter(
    (finding) => BLOCKING_SEVERITIES.has(finding.severity) && !finding.blocking,
  );
  const dependencies = data.metadata?.totalDependencies ?? null;
  const verdict = blocking.length > 0 ? 'fail' : warnings.length > 0 ? 'warn' : 'clean';
  return {
    verdict,
    strict: options.strict,
    policy: {
      blocking: 'critical and high when a patched version exists',
      warn: 'critical and high with no patched version',
      ignored: 'moderate, low, info',
    },
    dependencies,
    summary: {
      advisories: findings.length,
      blocking: blocking.length,
      warn: warnings.length,
      bySeverity: countsBy(findings, () => true),
      blockedBySeverity: countsBy(findings, (finding) => finding.blocking),
    },
    findings,
    muted: Array.isArray(data.muted) ? data.muted.length : 0,
  };
}

function printHuman(result) {
  const { summary, findings } = result;
  const severityLine = SEVERITY_ORDER.map(
    (severity) => `${severity} ${summary.bySeverity[severity] ?? 0}`,
  ).join(', ');
  const deps = result.dependencies === null ? 'an unknown number of' : result.dependencies;
  console.log(`audit: pnpm audit --json over ${deps} dependencies`);
  console.log(`audit: ${summary.advisories} advisories — ${severityLine}`);

  for (const severity of SEVERITY_ORDER) {
    const group = findings.filter((finding) => finding.severity === severity);
    if (group.length === 0) continue;
    console.log('');
    console.log(`${severity} (${group.length})`);
    for (const finding of group) {
      const installed = finding.installed.join(', ') || 'unknown';
      const fix = finding.fixAvailable
        ? `fix >=${finding.fixTarget} (${finding.fixKind})`
        : `warn: ${finding.fixReason}`;
      console.log(`  ${finding.package} ${installed}  ${fix}  adv ${finding.advisoryId}`);
      for (const itemPath of finding.paths) console.log(`      ${itemPath}`);
    }
  }

  console.log('');
  if (result.verdict === 'clean') {
    console.log(`AUDIT: CLEAN 0 blocking, ${summary.warn} non-blocking`);
    return;
  }
  if (result.verdict === 'warn') {
    console.log(
      `AUDIT: WARN ${summary.warn} critical/high advisory(ies) with no patched version — ` +
        'not blocking, because this repo cannot fix them',
    );
    return;
  }
  const reason = result.strict
    ? 'critical/high, --strict ignores fix availability'
    : 'critical/high with a published fix';
  console.log(
    `AUDIT: FAIL ${summary.blocking} blocking advisory(ies) (${reason}), ` +
      `${summary.warn} non-blocking`,
  );
  console.log(
    'audit: run `pnpm update <package>` for an in-range fix, or raise the dependency for a ' +
      'major-bump fix; `node scripts/check-audit.mjs --json` lists them per advisory id',
  );
}

function main(argv) {
  const options = {
    json: argv.includes('--json'),
    strict: argv.includes('--strict'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
  const unknown = argv.filter((arg) => !['--json', '--strict', '--help', '-h'].includes(arg));
  if (options.help) {
    console.log('usage: node scripts/check-audit.mjs [--json] [--strict]');
    console.log('  --json    machine report on stdout (exit codes unchanged)');
    console.log('  --strict  any critical/high blocks, even without a patched version');
    return 0;
  }
  if (unknown.length > 0) {
    console.error(`AUDIT: ERROR unknown argument(s): ${unknown.join(' ')}`);
    return EXIT.error;
  }

  const audited = runAudit();
  if (audited.error) {
    if (options.json) {
      console.log(JSON.stringify({ verdict: 'error', error: audited.error }, null, 2));
    }
    console.error(`AUDIT: ERROR ${audited.error}`);
    console.error('AUDIT: ERROR the dependency graph was NOT audited; this is not a pass');
    return EXIT.error;
  }

  const findings = collectFindings(audited.data, options.strict);
  const result = { ...report(findings, audited.data, options), tool: audited.pnpm };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHuman(result);
  }

  if (result.verdict === 'fail') return EXIT.blocking;
  if (result.verdict === 'warn') return EXIT.warn;
  return EXIT.clean;
}

process.exitCode = main(process.argv.slice(2));
