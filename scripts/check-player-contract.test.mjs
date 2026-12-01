/**
 * Tests for scripts/check-player-contract.sh, run with `node --test`.
 *
 * Node and not bash: the gate is a shell script, but the repo already proves its other scripts
 * with node:test (`contract-drift.test.mjs`, `change-coupling.test.mjs`), and that brings asserts
 * that name the expected and actual exit code on failure. A hand-rolled sh harness would have to
 * reimplement `assert.equal`, and its failures would be a `set -e` abort with no diff.
 *
 * The script is driven in STUB mode (`--stub <file.json>`): the verdict is judged from a saved
 * answer instead of a live player, so these cases run on a machine where nothing is listening.
 * PLAYER_URL points at a closed port on purpose — if a stub case ever falls through to `curl`,
 * it exits 2 and the assertion says so instead of quietly reading this sandbox.
 *
 * Cases, one per documented exit code:
 *   1  contract below the minimum          -> exit 1 (the failure the gate could not produce)
 *   0  contract equal to / above it        -> exit 0
 *   2  the player does not answer          -> exit 2
 *   1  the answer is not a JSON object     -> exit 1
 *
 * Plus the two ways the minimum can arrive: `PLAYER_CONTRACT_MIN` in the environment (env wins)
 * and the same key exported in `PLAYER_ENV_FILE` — the sandbox `.env` the script also reads the
 * token from.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-player-contract.sh');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'player-contract-test-'));
const STUB_VERSION = 'v9.9.9-stub';

let fileCounter = 0;

/** A saved `/api/health` answer, exactly as the player writes it. */
function answerFile(payload) {
  fileCounter += 1;
  const file = path.join(TMP, `answer-${fileCounter}.json`);
  fs.writeFileSync(file, typeof payload === 'string' ? payload : JSON.stringify(payload));
  return file;
}

/**
 * Run the script against the stub. `min` is the environment minimum (unset = let the script
 * default, or read it from `envFile`); the live player is never reachable from here.
 */
function run(args, { min, envFile } = {}) {
  const env = {
    ...process.env,
    PLAYER_URL: 'http://127.0.0.1:1',
    PLAYER_TIMEOUT: '1',
  };
  delete env.PLAYER_CONTRACT_MIN;
  delete env.PLAYER_ENV_FILE;
  delete env.PLAYER_TOKEN;
  if (min !== undefined) env.PLAYER_CONTRACT_MIN = String(min);
  if (envFile !== undefined) env.PLAYER_ENV_FILE = envFile;
  return spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env });
}

test('a contract below the minimum exits 1 — the check can finally fail', () => {
  const result = run(['--stub', answerFile({ version: STUB_VERSION, contract: 1 })], { min: 2 });

  assert.equal(result.status, 1, `expected exit 1, got ${result.status}: ${result.stderr}`);
  assert.match(result.stderr, /player contract FAIL: player speaks contract 1/);
  assert.match(result.stderr, /this repo needs >= 2/);
  assert.match(result.stderr, new RegExp(STUB_VERSION.replace(/\./g, '\\.')));
  assert.equal(result.stdout, '', 'a failure never prints the ok verdict');
});

test('a contract equal to the minimum exits 0', () => {
  const result = run(['--stub', answerFile({ version: STUB_VERSION, contract: 2 })], { min: 2 });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `player contract ok: ${STUB_VERSION} (contract 2)`);
});

test('a contract above the minimum exits 0', () => {
  const result = run(['--stub', answerFile({ version: STUB_VERSION, contract: 3 })], { min: 1 });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `player contract ok: ${STUB_VERSION} (contract 3)`);
});

test('no answer at all exits 2, never 1 — the gate treats the two differently', () => {
  const result = run(['--stub-status', '000']);

  assert.equal(result.status, 2, `expected exit 2, got ${result.status}: ${result.stderr}`);
  assert.match(result.stderr, /no answer/);
  assert.doesNotMatch(result.stderr, /FAIL/, 'silence is not drift');
});

test('a body that is not a JSON object exits 1', () => {
  for (const body of ['[1, 2, 3]', '"contract 1"']) {
    const result = run(['--stub', answerFile(body)], { min: 1 });
    assert.equal(result.status, 1, `body ${body}: ${result.stderr}`);
    assert.match(result.stderr, /not an object/);
  }
});

test('a body that is not JSON at all exits 1', () => {
  const result = run(['--stub', answerFile('{contract: 2')], { min: 1 });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /did not answer JSON/);
});

test('an HTTP error status is an answer, so it exits 1 with the body quoted', () => {
  const result = run(['--stub', answerFile({ detail: 'no such route' }), '--stub-status', '404'], {
    min: 1,
  });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /HTTP 404: .*no such route/);
});

test('PLAYER_CONTRACT_MIN exported in the sandbox .env is honoured, and the env wins over it', () => {
  const envFile = path.join(TMP, 'sandbox.env');
  fs.writeFileSync(envFile, 'PLAYER_CONTRACT_MIN=3\n');
  const answer = answerFile({ version: STUB_VERSION, contract: 2 });

  const fromFile = run(['--stub', answer], { envFile });
  assert.equal(fromFile.status, 1, fromFile.stderr);
  assert.match(fromFile.stderr, /this repo needs >= 3/);

  const fromEnv = run(['--stub', answer], { envFile, min: 2 });
  assert.equal(fromEnv.status, 0, 'an explicit PLAYER_CONTRACT_MIN is not overridden by the file');
});

test('a bad invocation exits 1 instead of being read as "player down"', () => {
  const result = run(['--stub']);

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /--stub needs a file/);
  assert.doesNotMatch(result.stderr, /no answer/);
});

test('an unknown flag exits 1 instead of falling through to the live player', () => {
  const result = run(['--stub-typo', 'x']);

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /unknown argument '--stub-typo'/);
});
