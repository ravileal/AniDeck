#!/usr/bin/env node
/**
 * Repacks the liveplay player and rewires the web app to it, in one idempotent step.
 *
 *   node scripts/vendor-player.mjs 0.6.10
 *   node scripts/vendor-player.mjs            # takes the version from the liveplay checkout
 *
 * What it does, in order: builds `packages/player-ui` in the liveplay checkout, runs `npm pack`,
 * copies the tarball to `vendor/liveplay-player-<version>.tgz`, points
 * `apps/web/package.json` at it and installs. Re-running with the same version changes nothing.
 *
 * Why a script and not a manual copy: the web bundle in the image is built from this dependency,
 * so "released the player" and "the page runs the new player" are two different facts. Hand-copying
 * the tarball is how the page stayed three releases behind while the player image kept moving.
 *
 * Env: `PLAYER_REPO` (default `~/projects/torrent-play-poc`), `SKIP_INSTALL=1` to stop after the
 * tarball swap.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const playerRepo =
  process.env.PLAYER_REPO || path.join(process.env.HOME || '', 'projects/torrent-play-poc');
const requested = process.argv[2] || '';
const versionFile = path.join(playerRepo, 'VERSION');

if (!fs.existsSync(versionFile)) {
  console.error(`vendor-player: no liveplay checkout at ${playerRepo} (set PLAYER_REPO)`);
  process.exit(1);
}

const checkoutVersion = fs.readFileSync(versionFile, 'utf8').trim();
if (requested && requested !== checkoutVersion) {
  console.error(
    `vendor-player: asked for ${requested} but ${playerRepo} is at ${checkoutVersion}; ` +
      'check out the release in the liveplay repo first (a repack of the wrong tree is how the page and the image diverge)',
  );
  process.exit(1);
}
const version = checkoutVersion;
const packageDir = path.join(playerRepo, 'packages/player-ui');

function run(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

// 1. build + pack (the published tarball carries the built dist, so build first)
run('npm', ['run', 'build', '--silent'], packageDir);
const packed = execFileSync('npm', ['pack', '--silent'], { cwd: packageDir, encoding: 'utf8' })
  .trim()
  .split('\n')
  .pop();

const target = path.join(repoRoot, 'vendor', `liveplay-player-${version}.tgz`);
fs.mkdirSync(path.join(repoRoot, 'vendor'), { recursive: true });
fs.copyFileSync(path.join(packageDir, packed), target);
fs.rmSync(path.join(packageDir, packed), { force: true });
console.log(`vendor-player: ${path.relative(repoRoot, target)} (${version})`);

// 2. point the web app at it
const pkgPath = path.join(repoRoot, 'apps/web/package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const dep = `file:../../vendor/liveplay-player-${version}.tgz`;
if (pkg.dependencies['@ravileal/liveplay-player'] === dep) {
  console.log('vendor-player: package.json already points at it');
} else {
  pkg.dependencies['@ravileal/liveplay-player'] = dep;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`vendor-player: apps/web/package.json -> ${dep}`);
}

// 3. install so the lockfile follows the tarball
if (process.env.SKIP_INSTALL === '1') {
  console.log('vendor-player: SKIP_INSTALL=1, not running pnpm install');
} else {
  run('pnpm', ['install', '--filter', './apps/web'], repoRoot);
  console.log('vendor-player: installed');
}
