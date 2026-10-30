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
 * Behaviour: lint, typecheck and test in that order, stopping at the first failing step,
 * skipping a step only when package.json has no such script. Step logs go to stderr, so
 * stdout carries exactly one line: `GATE: PASS` or `GATE: FAIL <step>`. Exit code is 0
 * only on PASS. Clean-clone safe: no Nx cloud, no Nx daemon.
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
const steps = ['lint', 'typecheck', 'test'];

for (const step of steps) {
  if (!scripts[step]) {
    process.stderr.write(`gate: skipping ${step} (no such script)\n`);
    continue;
  }
  process.stderr.write(`gate: running ${step}\n`);
  const result = spawnSync('pnpm', ['-s', step], {
    cwd: repoRoot,
    stdio: ['ignore', 2, 2],
  });
  if (result.error) {
    process.stderr.write(`gate: could not start pnpm for ${step}: ${result.error.message}\n`);
    process.stdout.write(`GATE: FAIL ${step}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stdout.write(`GATE: FAIL ${step}\n`);
    process.exit(typeof result.status === 'number' ? result.status : 1);
  }
}

process.stdout.write('GATE: PASS\n');
