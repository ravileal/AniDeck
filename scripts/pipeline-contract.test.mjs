import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Guards for the F1.4 pipeline contract in this repo: the api image has no silent 0.0.0 default,
 * and the GitHub Actions image workflow cannot publish `latest`/sha directly (common build is
 * local; release publish/smoke/promotion belong to the hub pipeline, Actions is disabled).
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('Dockerfile takes APP_VERSION from the build arg/labels and has no fixed 0.0.0 default', () => {
  const dockerfile = read('apps/api/Dockerfile');

  assert.doesNotMatch(dockerfile, /ARG\s+APP_VERSION=0\.0\.0/);
  assert.match(dockerfile, /ARG\s+APP_VERSION\s*$/m);
  assert.match(dockerfile, /org\.opencontainers\.image\.version="\$\{APP_VERSION\}"/);
  assert.match(dockerfile, /org\.opencontainers\.image\.revision="\$\{APP_REVISION\}"/);
  assert.match(dockerfile, /APP_VERSION=\$\{APP_VERSION\}/);
});

test('image workflow is a local gate+build reference and never pushes latest/sha', () => {
  const workflow = read('.github/workflows/image.yml');

  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /node scripts\/gate\.sh/);
  assert.match(workflow, /docker build/);
  assert.match(workflow, /--build-arg "APP_VERSION=\$\{APP_VERSION\}"/);
  assert.match(workflow, /-t anideck-api:local/);
  assert.doesNotMatch(workflow, /docker\/login-action/);
  assert.doesNotMatch(workflow, /docker\/build-push-action/);
  assert.doesNotMatch(workflow, /push:\s*true/);
  assert.doesNotMatch(workflow, /packages:\s*write/);
  assert.doesNotMatch(workflow, /:latest/);
  assert.doesNotMatch(workflow, /steps\.tag\.outputs\.sha/);
});

test('release workflow reference never builds or publishes an image', () => {
  const workflow = read('.github/workflows/release.yml');

  assert.doesNotMatch(workflow, /docker\/build-push-action/);
  assert.doesNotMatch(workflow, /push:\s*true/);
  assert.match(workflow, /hub pipeline/);
});
