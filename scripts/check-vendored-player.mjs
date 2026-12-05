#!/usr/bin/env node
/**
 * Compares the player the web app VENDORS (`vendor/liveplay-player-<x>.tgz`, wired through
 * `apps/web/package.json`) against the version the liveplay checkout is at.
 *
 * Why this exists: the tracker does not consume the player image. It embeds an npm tarball, so a
 * released player changes nothing on this screen until somebody repacks and bumps the dependency.
 * That gap shipped three player releases whose fixes were invisible on the page — the browser was
 * still executing the vendored bundle. This meter fails the gate when the two drift apart, so the
 * silence cannot repeat.
 *
 * Clean-clone safe by design: with no liveplay checkout around there is nothing to compare against,
 * so the step announces a skip instead of failing. `PLAYER_REPO` points at the checkout;
 * `VENDOR_STRICT=1` turns "cannot compare" into a failure for the environments that do have it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const playerRepo =
  process.env.PLAYER_REPO || path.join(process.env.HOME || '', 'projects/torrent-play-poc');
const strict = process.env.VENDOR_STRICT === '1';

function vendoredVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps/web/package.json'), 'utf8'));
  const dep = (pkg.dependencies || {})['@ravileal/liveplay-player'] || '';
  const match = /liveplay-player-(\d+\.\d+\.\d+)\.tgz$/.exec(dep);
  return { dep, version: match ? match[1] : null };
}

function checkoutVersion() {
  const versionFile = path.join(playerRepo, 'VERSION');
  if (!fs.existsSync(versionFile)) return null;
  return fs.readFileSync(versionFile, 'utf8').trim();
}

const local = vendoredVersion();
if (!local.version) {
  console.error(
    `vendor:check FAIL: apps/web/package.json does not point at a versioned tarball (got "${local.dep}")`,
  );
  process.exit(1);
}

// The file NAME is not the package identity: `npm pack` stamps the version inside the tarball from
// packages/player-ui/package.json, which sat at 0.6.4 while the file kept being renamed. Compare the
// inner manifest too, so a mislabelled tarball cannot pass as current.
const tarballPath = path.resolve(repoRoot, 'apps/web', local.dep.replace(/^file:/, ''));
if (!fs.existsSync(tarballPath)) {
  console.error(
    `vendor:check FAIL: ${path.relative(repoRoot, tarballPath)} is missing (dependency points at it)`,
  );
  process.exit(1);
}
let innerVersion = null;
try {
  const manifest = execFileSync('tar', ['-xzOf', tarballPath, 'package/package.json'], {
    encoding: 'utf8',
  });
  innerVersion = JSON.parse(manifest).version || null;
} catch (error) {
  console.error(`vendor:check FAIL: cannot read the tarball's own package.json (${error.message})`);
  process.exit(1);
}
if (innerVersion !== local.version) {
  console.error(
    `vendor:check FAIL: ${path.basename(tarballPath)} is named ${local.version} but declares ${innerVersion}` +
      ' inside — repack it (the packaged version must track VERSION in the liveplay checkout)',
  );
  process.exit(1);
}

const upstream = checkoutVersion();
if (!upstream) {
  const message = `vendor:check skipped: no liveplay checkout at ${playerRepo} (set PLAYER_REPO to compare)`;
  if (strict) {
    console.error(`${message} — VENDOR_STRICT=1 makes this a failure`);
    process.exit(1);
  }
  console.error(message);
  process.exit(0);
}

if (local.version !== upstream) {
  console.error(
    `vendor:check FAIL: web vendors the player ${local.version} but the liveplay checkout is at ${upstream}.` +
      ` The page runs ${local.version} no matter which tag the player image is — run` +
      ` \`node scripts/vendor-player.mjs ${upstream}\` and rebuild.`,
  );
  process.exit(1);
}

execFileSync('node', ['--version'], { stdio: 'ignore' });
console.error(`vendor:check ok: player ${local.version} vendored matches the checkout`);
