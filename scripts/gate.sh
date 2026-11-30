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
 * Behaviour: lint, typecheck, quality and test in that order, stopping at the first failing step,
 * skipping a step only when package.json has no such script; then `scripts/check-player-contract.sh`,
 * which asks the RUNNING player what contract it speaks. That last step is tolerant on purpose: the
 * gate is also run with no infrastructure (clean clone, CI), so "nobody answered" is a warning —
 * `PLAYER_CONTRACT_STRICT=1` makes it a failure for the environments that do have the sandbox up,
 * and a player that ANSWERS with a version it cannot honour always fails. Step logs go to stderr,
 * so stdout carries exactly one line: `GATE: PASS` or `GATE: FAIL <step>`. Exit code is 0 only on
 * PASS. Clean-clone safe: no Nx cloud, no Nx daemon.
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
const steps = ['lint', 'typecheck', 'quality', 'test'];
const ran = [];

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
  ran.push(step);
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

const total = steps.length + 1;
const note = contractStep === 'passed' ? '' : `; player-contract ${contractStep}`;
process.stderr.write(`gate: ${ran.length}/${total} steps green (${ran.join(', ')})${note}\n`);

process.stdout.write('GATE: PASS\n');
