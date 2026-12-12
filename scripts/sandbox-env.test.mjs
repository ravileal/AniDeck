import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * `scripts/sandbox-up.sh` prunes retired keys from the host `.env`, which lives outside the
 * repository and survives code changes. The case that matters is the rename: an `.env` written
 * before it still pins `HUB_EXECUTOR_NETWORK=anime-sandbox-net`, a docker network that no longer
 * exists, and every `command` delivery then fails with "network not found". These cases run the
 * real helper the boot script sources, against temp files, so the pruner's positive and negative
 * branches are both measured instead of assumed.
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.join(SCRIPT_DIR, 'sandbox-env.sh');

/** Run the sourced helper exactly the way `sandbox-up.sh` does. */
function dropKey(file) {
  const result = spawnSync(
    'bash',
    [
      '-c',
      '. "$HELPER"; if sandbox_drop_env_key "$TARGET" HUB_EXECUTOR_NETWORK; then echo dropped; else echo kept; fi',
    ],
    { encoding: 'utf8', env: { ...process.env, HELPER, TARGET: file } },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function tempEnv(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, contents);
  return file;
}

test('removes a stale HUB_EXECUTOR_NETWORK and keeps every other line', () => {
  const before = [
    '# sandbox settings',
    'HUB_IMAGE=ghcr.io/ravileal/event-hub:1.4.0',
    'HUB_EXECUTOR_NETWORK=anime-sandbox-net',
    '',
    '# the api port',
    'API_PORT=8481',
    'HUB_EXECUTOR_SCRIPTS=/home/ravi/projects/media-stack/executor/scripts',
    '',
  ].join('\n');
  const file = tempEnv(before);

  assert.equal(dropKey(file), 'dropped');

  const after = fs.readFileSync(file, 'utf8');
  assert.ok(!after.includes('HUB_EXECUTOR_NETWORK'), 'key must be gone');
  assert.ok(after.includes('# sandbox settings'), 'comment preserved');
  assert.ok(after.includes('HUB_IMAGE=ghcr.io/ravileal/event-hub:1.4.0'), 'other key preserved');
  assert.ok(after.includes('# the api port\nAPI_PORT=8481'), 'comment + following key preserved');
  assert.ok(after.includes('HUB_EXECUTOR_SCRIPTS='), 'neighbour key preserved');
});

test('is idempotent: a second run reports kept and leaves the file byte-identical', () => {
  const file = tempEnv('API_PORT=8481\nHUB_EXECUTOR_NETWORK=anime-sandbox-net\n');
  assert.equal(dropKey(file), 'dropped');
  const once = fs.readFileSync(file, 'utf8');
  assert.equal(dropKey(file), 'kept');
  assert.equal(fs.readFileSync(file, 'utf8'), once);
});

test('does not match a longer key that merely starts with the same prefix', () => {
  const file = tempEnv('HUB_EXECUTOR_NETWORK_OLD=anime-sandbox-net\n');
  assert.equal(dropKey(file), 'kept');
  assert.equal(fs.readFileSync(file, 'utf8'), 'HUB_EXECUTOR_NETWORK_OLD=anime-sandbox-net\n');
});

test('reports kept for a missing file instead of failing the boot', () => {
  const missing = path.join(os.tmpdir(), 'sandbox-env-does-not-exist', '.env');
  assert.equal(dropKey(missing), 'kept');
});

test('the boot script sources the helper and the example no longer pins the network', () => {
  const up = fs.readFileSync(path.join(SCRIPT_DIR, 'sandbox-up.sh'), 'utf8');
  assert.match(up, /\. "\$SCRIPT_DIR\/sandbox-env\.sh"/);
  assert.match(up, /sandbox_drop_env_key "\$ENV_FILE" HUB_EXECUTOR_NETWORK/);

  const example = fs.readFileSync(
    path.join(SCRIPT_DIR, '..', 'infra', 'sandbox', '.env.example'),
    'utf8',
  );
  assert.ok(!/^HUB_EXECUTOR_NETWORK=/m.test(example), '.env.example must not pin the network');
});
