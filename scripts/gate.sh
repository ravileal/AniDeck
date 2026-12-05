#!/bin/sh
":" //; exec node "$0" "$@"
/*
 * Quality gate for anime-tracker.
 *
 * Why this file is a sh/Node polyglot: the task contract requires gate.sh to be a shell
 * entry point (fail-fast `set -euo pipefail` semantics, every step run through `pnpm -s`)
 * while acceptance invokes it as `node scripts/gate.sh`. Node only refuses a `.sh` file
 * whose body uses ESM syntax, so the body below is plain CommonJS and line 2 makes a
 * shell exec node on this same file. One implementation, three entry points:
 *
 *   bash scripts/gate.sh   (sh -> exec node -> gate)
 *   node scripts/gate.sh   (node -> gate)
 *   pnpm -s gate           (package.json script -> the same gate)
 *
 * Behaviour: lint, format:check, vendor:check, typecheck, quality, conformance, contracts and test in
 * that order, stopping at the first failing
 * step, skipping a package script only when package.json has no such script. The `contracts` step is
 * not a package script: it runs every `scripts/*.test.mjs` meter (the node:test suites that prove
 * check-player-contract, contract-drift and change-coupling) and then
 * `node scripts/contract-drift.mjs --strict`, which fails only on drift the committed
 * `contracts-drift-baseline.json` does not carry. It fails closed — no test files found, a missing
 * runner or a non-zero exit are failures, never skips — and runs the suites one at a time with a
 * 3 GB heap cap so the whole gate stays under the 6 GB memory ceiling. Then
 * `scripts/check-player-contract.sh`, which asks the RUNNING player what contract it speaks. That
 * last step is tolerant on purpose: the gate is also run with no infrastructure (clean clone, CI),
 * so "nobody answered" is a warning — `PLAYER_CONTRACT_STRICT=1` makes it a failure for the
 * environments that do have the sandbox up, and a player that ANSWERS with a version it cannot
 * honour always fails. The seventh step is the visual contract (`pnpm visual`, Playwright + a real
 * Chromium): it is OPT-IN through `VISUAL=1`, because it needs a browser and a dev server that a
 * clean clone does not have — without the variable it is announced as skipped, and it only runs
 * when the variable is set AND the browser is installed. Step logs go to stderr, so stdout carries
 * exactly one line: `GATE: PASS` or `GATE: FAIL <step>`. Exit code is 0 only on PASS. Clean-clone
 * safe: no Nx cloud, no Nx daemon.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
process.chdir(repoRoot);

process.env.NX_NO_CLOUD = 'true';
process.env.NX_DAEMON = 'false';
process.env.CI = process.env.CI || 'true';

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const scripts = pkg.scripts || {};

/**
 * The contract meters. Two things are measured and both must pass: the node:test suites that prove
 * the meters themselves (`scripts/*.test.mjs`), and the drift ratchet on this tree. Fail closed on
 * every branch — a step that quietly skips when its runner is missing is a step whose bugs ship.
 *
 * `--test-concurrency=1` and a 3 GB old-space cap: each suite builds TypeScript programs, and the
 * gate runs under a 6 GB cgroup, so ten suites at once is how an honest green turns into an OOM.
 */
function runContracts() {
  const scriptsDir = path.join(repoRoot, 'scripts');
  let suites;
  try {
    suites = fs
      .readdirSync(scriptsDir)
      .filter((name) => name.endsWith('.test.mjs'))
      .sort();
  } catch (error) {
    process.stderr.write(`gate: cannot read ${scriptsDir}: ${error.message}\n`);
    return 'could not list the contract suites';
  }
  if (suites.length === 0) return 'no scripts/*.test.mjs suite found';

  for (const required of ['contract-drift.mjs']) {
    if (!fs.existsSync(path.join(scriptsDir, required))) {
      return `${required} is missing`;
    }
  }

  const env = {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=3072`.trim(),
  };
  const meter = spawnSync(
    process.execPath,
    ['--test', '--test-concurrency=1', ...suites.map((name) => path.join(scriptsDir, name))],
    { cwd: repoRoot, stdio: ['ignore', 2, 2], env },
  );
  if (meter.error) return `could not start node --test: ${meter.error.message}`;
  if (meter.status !== 0) return `${suites.length} suite(s) failed`;

  const ratchet = spawnSync(process.execPath, [path.join(scriptsDir, 'contract-drift.mjs'), '--strict'], {
    cwd: repoRoot,
    stdio: ['ignore', 2, 2],
    env,
  });
  if (ratchet.error) return `could not start contract-drift: ${ratchet.error.message}`;
  if (ratchet.status !== 0) return 'contract drift is not in the baseline';

  process.stderr.write(`gate: contracts — ${suites.length} suite(s) green, drift ratchet green\n`);
  return null;
}

/** Each step is a package script, except `contracts`, which has its own runner above. */
const steps = [
  { name: 'lint', kind: 'script' },
  // Formatting is a CI job of its own (`Format` → `prettier --check .`). Anything the gate does not
  // cover ships as a red CI on a green gate, so the check lives here too: cheap, and it is the one
  // rule a lane can break without touching a test.
  { name: 'format:check', kind: 'script' },
  // The web app embeds the player as an npm tarball, not through the player image. Nothing else in
  // this gate notices when the two drift, and a page three releases behind a green gate is exactly
  // the guarantee this file exists to prevent.
  { name: 'vendor:check', kind: 'script' },
  { name: 'typecheck', kind: 'script' },
  { name: 'quality', kind: 'script' },
  // The owner's twelve requests, one row each, in `docs/conformance.md`. The table is only worth
  // reading while every row has a live test and a stated measurement, so the meter fails when a
  // cited path disappears, when a `provado` row loses its evidence, when a `pendente` row loses its
  // reason, or when one of the twelve numbers leaves the table.
  { name: 'conformance', kind: 'script' },
  { name: 'contracts', kind: 'contracts' },
  { name: 'test', kind: 'script' },
];
const ran = [];

for (const step of steps) {
  if (step.kind === 'contracts') {
    process.stderr.write(`gate: running ${step.name}\n`);
    const failure = runContracts();
    if (failure !== null) {
      process.stderr.write(`gate: ${step.name} failed: ${failure}\n`);
      process.stdout.write(`GATE: FAIL ${step.name}\n`);
      process.exit(1);
    }
    ran.push(step.name);
    continue;
  }
  if (!scripts[step.name]) {
    process.stderr.write(`gate: skipping ${step.name} (no such script)\n`);
    continue;
  }
  process.stderr.write(`gate: running ${step.name}\n`);
  const result = spawnSync('pnpm', ['-s', step.name], {
    cwd: repoRoot,
    stdio: ['ignore', 2, 2],
  });
  if (result.error) {
    process.stderr.write(`gate: could not start pnpm for ${step.name}: ${result.error.message}\n`);
    process.stdout.write(`GATE: FAIL ${step.name}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stdout.write(`GATE: FAIL ${step.name}\n`);
    process.exit(typeof result.status === 'number' ? result.status : 1);
  }
  ran.push(step.name);
}

// Player contract. The api drives the player's HTTP surface (torrents, HLS, subtitle-info,
// translate, progress), so a player that ANSWERS with an older `contract` is drift and always
// fails. A player that does not answer at all is only a warning: the gate also runs with no
// infrastructure (clean clone, CI), and PLAYER_CONTRACT_STRICT=1 is how an environment that does
// have the sandbox up says "here it must be there". Exit codes of the script: 0 ok, 1 wrong
// contract/version, 2 unreachable.
const contractScript = path.join(repoRoot, 'scripts', 'check-player-contract.sh');
const strict = process.env.PLAYER_CONTRACT_STRICT === '1';
let contractStep = 'skipped';
if (fs.existsSync(contractScript)) {
  process.stderr.write('gate: running player-contract\n');
  const result = spawnSync('bash', [contractScript], {
    cwd: repoRoot,
    stdio: ['ignore', 2, 2],
  });
  if (result.error) {
    process.stderr.write(
      `gate: could not start bash for player-contract: ${result.error.message}\n`,
    );
    process.stdout.write('GATE: FAIL player-contract\n');
    process.exit(1);
  }
  if (result.status === 0) {
    contractStep = 'passed';
    ran.push('player-contract');
  } else if (result.status === 2 && !strict) {
    process.stderr.write(
      'gate: player not reachable — contract check skipped (start the sandbox, or set ' +
        'PLAYER_CONTRACT_STRICT=1 to enforce it here)\n',
    );
    contractStep = 'skipped (player down)';
  } else {
    if (result.status === 2) process.stderr.write('gate: player not reachable (strict)\n');
    process.stdout.write('GATE: FAIL player-contract\n');
    process.exit(typeof result.status === 'number' ? result.status : 1);
  }
} else {
  process.stderr.write('gate: skipping player-contract (no such script)\n');
}

// Visual contract — the seventh step, and the only opt-in one.
//
// It is the one check that needs a real layout engine: jsdom reports computed styles without ever
// laying anything out, which is how three purely visual regressions passed 1,350 unit tests. The
// price is a Chromium binary and a dev server, neither of which exists in a clean clone or the
// generic CI image, so VISUAL=1 is how an environment that has them says "measure here". Without
// the variable the step is announced as skipped — never silently dropped, and never a red gate on
// a machine that simply has no browser.
//
// The TV navigation contract rides in this same step instead of adding a second flag: it is the
// same browser, the same dev server and the same fixtures, and a clean clone has neither. The TV
// animation contract rides here too, but builds `apps/web` and previews that build, so it measures
// the published CSS. The two TV contracts run after `pnpm visual`; a failure in any one is
// `GATE: FAIL visual`.
const VISUAL_REQUESTED = process.env.VISUAL === '1';

/** Runs one package script of the browser step; `null` on success, the reason otherwise. */
function runBrowserScript(name) {
  if (!scripts[name]) {
    process.stderr.write(`gate: skipping ${name} (no such script)\n`);
    return null;
  }
  process.stderr.write(`gate: running ${name}\n`);
  const result = spawnSync('pnpm', ['-s', name], {
    cwd: repoRoot,
    stdio: ['ignore', 2, 2],
  });
  if (result.error) return `could not start pnpm for ${name}: ${result.error.message}`;
  if (result.status !== 0) return `${name} failed`;
  return null;
}

/** Is a Chromium that Playwright can launch actually on disk? */
function chromiumInstalled() {
  try {
    const { chromium } = require('@playwright/test');
    return fs.existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

let visualStep = 'skipped (VISUAL is not 1)';
if (VISUAL_REQUESTED) {
  if (!scripts.visual) {
    visualStep = 'skipped (no such script)';
  } else if (!chromiumInstalled()) {
    process.stderr.write(
      'gate: visual skipped — VISUAL=1 but chromium is not installed ' +
        '(npx playwright install chromium)\n',
    );
    visualStep = 'skipped (no chromium)';
  } else {
    // `visual` first (it is the cheaper one and warms the dev server both suites reuse), then the
    // arrow-key contract of the TV screens, then the animations contract — the last one builds the
    // web app and previews that build, so its rules are the published ones.
    const failure =
      runBrowserScript('visual') ??
      runBrowserScript('tv-nav') ??
      runBrowserScript('tv-anim');
    if (failure !== null) {
      process.stderr.write(`gate: ${failure}\n`);
      process.stdout.write('GATE: FAIL visual\n');
      process.exit(1);
    }
    visualStep = 'passed';
    ran.push('visual');
  }
} else {
  process.stderr.write(
    'gate: visual, tv-nav and tv-anim skipped (set VISUAL=1 to run the browser contracts)\n',
  );
}

const total = steps.length + 2;
const skipped = [
  contractStep === 'passed' ? null : `player-contract ${contractStep}`,
  visualStep === 'passed' ? null : `visual ${visualStep}`,
].filter((entry) => entry !== null);
const note = skipped.length === 0 ? '' : `; ${skipped.join('; ')}`;
process.stderr.write(`gate: ${ran.length}/${total} steps green (${ran.join(', ')})${note}\n`);

process.stdout.write('GATE: PASS\n');
