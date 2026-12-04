import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * `scripts/smoke-stack.sh` is the only meter that compares what the importer wrote with what the
 * media server sees, so the meter itself needs a proof: a check that silently skips (no API key)
 * or that only compares totals (a row pointing at another root) reports a healthy library that is
 * not healthy. These cases run the real script against a miniature repo — a temp `scripts/` with no
 * `.env`, a two-file library and a SQLite database with the same three tables — so nothing here
 * touches the sandbox or needs the stack up.
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

/** A temp "repo" holding a copy of the script and no `.env`, so `.env` resolution is deterministic. */
function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-stack-'));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(
    path.join(SCRIPT_DIR, 'smoke-stack.sh'),
    path.join(root, 'scripts/smoke-stack.sh'),
  );
  return { root, script: path.join(root, 'scripts/smoke-stack.sh') };
}

/** `library/<folder>/` with one video, plus a DB whose one row names that video. */
function makeFixture(root, seriesTitle = 'Show') {
  const library = path.join(root, 'library');
  const folder = path.join(library, seriesTitle);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${seriesTitle} - S01E01 - Episode 1.mkv`);
  fs.writeFileSync(file, 'not really a video\n');

  const dbPath = path.join(root, 'api.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE series (id integer primary key, title_romaji text not null, root_folder text not null);
    CREATE TABLE episodes (id integer primary key, series_id integer not null, season integer not null default 1,
      number integer not null, has_file integer not null default 0);
    CREATE TABLE episode_files (id integer primary key autoincrement, episode_id integer not null,
      path text not null, size bigint not null, imported_at text not null);
    INSERT INTO series (id, title_romaji, root_folder) VALUES (1, '${seriesTitle}', '/animes/${seriesTitle}');
    INSERT INTO episodes (id, series_id, season, number, has_file) VALUES (1, 1, 1, 1, 1);
    INSERT INTO episode_files (episode_id, path, size, imported_at)
      VALUES (1, '/animes/${seriesTitle}/${seriesTitle} - S01E01 - Episode 1.mkv', 18, '2026-01-01T00:00:00.000Z');
  `);
  db.close();
  return { library, dbPath, file };
}

function run(script, args, options = {}) {
  return spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, JELLYFIN_API_KEY: '', ...options.env },
    timeout: 60_000,
  });
}

test('a library whose row names an existing file passes (structure only)', () => {
  const { root, script } = makeRepo();
  const { library, dbPath } = makeFixture(root);

  const result = run(script, ['--library', library, '--db', dbPath, '--skip-counts']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^SMOKE: PASS$/m);
  assert.match(result.stdout, /ok: file rows \(1 row\(s\) resolve inside the library\)/);
});

test('a row whose file was renamed fails by name instead of passing the count', () => {
  const { root, script } = makeRepo();
  const { library, dbPath, file } = makeFixture(root);
  fs.renameSync(file, path.join(path.dirname(file), 'Show - S01E01 - Episode 1 (renamed).mkv'));

  const result = run(script, ['--library', library, '--db', dbPath, '--skip-counts']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(
    result.stdout,
    /VIOLATION: database file row for "Show": Show - S01E01 - Episode 1\.mkv is not in Show\//,
  );
  assert.match(result.stdout, /SMOKE: FAIL 1 violation\(s\)/);
});

test('no Jellyfin key fails closed unless --skip-counts says so on purpose', () => {
  const { root, script } = makeRepo();
  const { library, dbPath } = makeFixture(root);

  const missingKey = run(script, ['--library', library, '--db', dbPath]);
  assert.equal(missingKey.status, 1, missingKey.stdout + missingKey.stderr);
  assert.match(missingKey.stdout, /VIOLATION: counts not checked: no Jellyfin API key/);
  assert.doesNotMatch(missingKey.stdout, /SMOKE: PASS/);

  const explicitSkip = run(script, ['--library', library, '--db', dbPath, '--skip-counts']);
  assert.equal(explicitSkip.status, 0, explicitSkip.stdout + explicitSkip.stderr);
  assert.match(explicitSkip.stdout, /warn: counts skipped/);
});
