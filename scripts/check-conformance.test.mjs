/**
 * Tests for scripts/check-conformance.mjs, run by the gate's `contracts` step (`node --test`).
 *
 * Why the meter needs its own suite: a validator that never fails is decoration. Each case here
 * reproduces one of the four failures the meter exists for — a cited test path that does not
 * exist, a `provado` row without a measurement, a `pendente` row without a reason, and a missing
 * item — against a table written to a temp file, so the real `docs/conformance.md` is never
 * touched and the whole file runs in well under a second.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-conformance.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conformance-test-'));

/** A path pair that exists in this repo, so a case fails only for what it means to test. */
const LIVE = 'apps/web/src/tv/TvPlayPage.tsx';
const SPEC = 'apps/web/src/tv/TvPlayPage.test.tsx';

let counter = 0;

function row(item, { where = LIVE, tests = SPEC, evidence, status }) {
  return `| ${String(item)} | pedido ${String(item)} | \`${where}\` | \`${tests}\` | ${evidence} | ${status} |`;
}

/** Twelve coherent rows, then whatever the case overrides. */
function table(overrides = {}) {
  const rows = [];
  for (let item = 1; item <= 12; item += 1) {
    if (overrides[item] === null) continue;
    rows.push(
      row(item, {
        evidence: '[produção] medido em 12,5 s na página do tracker',
        status: 'provado',
        ...overrides[item],
      }),
    );
  }
  return [
    '# Conformidade',
    '',
    '| nº | pedido | onde vive | teste que prova | evidência medida | status |',
    '| ---: | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

/** Runs the meter against a written table; returns its stdout, stderr and status. */
function run(content, uiDoc = null) {
  counter += 1;
  const file = path.join(TMP, `table-${String(counter)}.md`);
  fs.writeFileSync(file, content);
  const args = [SCRIPT, '--doc', file];
  if (uiDoc !== null) {
    const uiFile = path.join(TMP, `ui-${String(counter)}.md`);
    fs.writeFileSync(uiFile, uiDoc);
    args.push('--ui-doc', uiFile);
  }
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { ...result, stdout: result.stdout.trim(), stderr: result.stderr };
}

/**
 * A `docs/ui-testing.md` carrying the four required words and the tipo → arquivo table, so the
 * type cases fail only for the hole they mean to reproduce.
 */
function uiDoc({ missing = null, cited = null } = {}) {
  const rows = [];
  for (let type = 1; type <= 13; type += 1) {
    if (type === missing) continue;
    const file = cited !== null && cited.type === type ? cited.file : SPEC;
    rows.push(`| ${String(type)} | caso ${String(type)} | \`${file}\` |`);
  }
  return [
    '# UI',
    '',
    'antes, durante e depois; par vermelho/verde.',
    '',
    '| tipo | o que mede | arquivo que cobre |',
    '| ---: | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

test('a table where every item has a test and a measurement passes', () => {
  const result = run(table());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'CONFORMANCE: PASS');
});

test('dropping an item fails: the twelve are the point of the table', () => {
  const result = run(table({ 12: null }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^CONFORMANCE: FAIL /);
  assert.match(result.stderr, /missing item\(s\) 12/);
});

test('a cited test path that does not exist fails', () => {
  const result = run(table({ 3: { tests: 'apps/web/src/tv/Nope.test.tsx' } }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^CONFORMANCE: FAIL /);
  assert.match(result.stderr, /Nope\.test\.tsx, which does not exist in this repo/);
});

test('a provado row with no measured evidence fails', () => {
  const result = run(table({ 5: { evidence: 'funciona na tela', status: 'provado' } }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^CONFORMANCE: FAIL /);
  assert.match(result.stderr, /item 5 is provado but does not say where it was measured/);
});

test('a pendente row with no written reason fails', () => {
  const result = run(table({ 11: { evidence: '[produção] o modal abre', status: 'pendente' } }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^CONFORMANCE: FAIL /);
  assert.match(result.stderr, /item 11 is pendente without a written reason/);
});

test('a pendente row with a reason passes', () => {
  const result = run(
    table({
      11: {
        evidence: '[produção] o modal abre; pendente: falta o botão de tentar dentro do modal',
        status: 'pendente',
      },
    }),
  );
  assert.equal(result.status, 0, result.stderr);
});

test('entregue-sem-medicao must name the measurement that is missing', () => {
  const result = run(
    table({ 4: { evidence: 'ainda não medido', status: 'entregue-sem-medicao' } }),
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /item 4 is entregue-sem-medicao without "falta:/);
});

test('the real table in docs/conformance.md passes', () => {
  const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'CONFORMANCE: PASS');
});

test('a row type with no file is a named hole', () => {
  const result = run(table(), uiDoc({ missing: 13 }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no file for row type 13 \(buraco\)/);
});

test('a row type citing a file that does not exist fails', () => {
  const result = run(table(), uiDoc({ cited: { type: 7, file: 'apps/web/src/tv/Nope.test.tsx' } }));
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /row type 7 cites apps\/web\/src\/tv\/Nope\.test\.tsx, which does not exist/,
  );
});
