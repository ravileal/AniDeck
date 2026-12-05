#!/usr/bin/env node
/**
 * Conformance meter for the twelve requests the owner listed.
 *
 * Why it exists: those twelve items were delivered across many rounds, each in a different place
 * (the vendored player, the web screens, the api, the queue). Prose saying "all twelve are done"
 * rots the moment one of them regresses — and a regression here is not a red test, it is a screen
 * that quietly went back to the old behaviour. This meter reads `docs/conformance.md` (the single
 * table, one row per request) and fails when the table stops being a proof:
 *
 *   a. a cited path does not exist (a renamed spec, a moved component);
 *   b. a row marked `provado` cites no test or no measured evidence with a place (`[produção]`,
 *      `[sandbox]`, `[chromium]`);
 *   c. a row marked `pendente` carries no written reason (`pendente: …`);
 *   d. any of the twelve numbers is missing from the table.
 *
 * It also refuses a row marked `entregue-sem-medicao` without the `falta:` sentence naming the
 * measurement that is missing: "delivered, not measured" is an honest status only while it says
 * what is missing.
 *
 * `player:` prefixes a path in the liveplay checkout (`PLAYER_REPO`, default
 * `~/projects/torrent-play-poc`). A clean clone has no checkout, so those paths are announced as
 * unverified — the same clean-clone rule `vendor:check` follows. `CONFORMANCE_STRICT=1` turns that
 * into a failure for environments that do have the checkout.
 *
 * Output mirrors the other meters: logs on stderr, exactly one line on stdout —
 * `CONFORMANCE: PASS` or `CONFORMANCE: FAIL <motivo>`. Exit code 0 only on PASS.
 *
 * Usage: node scripts/check-conformance.mjs [--doc docs/conformance.md]
 */
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 || argv[at + 1] === undefined ? fallback : argv[at + 1];
};

const docPath = path.resolve(repoRoot, flag('doc', 'docs/conformance.md'));
const playerRepo =
  process.env.PLAYER_REPO || path.join(process.env.HOME || '', 'projects/torrent-play-poc');
const strict = process.env.CONFORMANCE_STRICT === '1';

const REQUIRED_ITEMS = Array.from({ length: 12 }, (_, index) => index + 1);
const STATUSES = new Set(['provado', 'entregue-sem-medicao', 'pendente']);
/** The three places a number may come from. A tag is what makes a cell a measurement. */
const MEASURED_TAG = /\[(produção|producao|sandbox|chromium|chrome)\]/i;
const TAG_GLOBAL = /\[(produção|producao|sandbox|chromium|chrome)\]/gi;

const fail = (reason) => {
  process.stdout.write(`CONFORMANCE: FAIL ${reason}\n`);
  process.exit(1);
};

if (!fs.existsSync(docPath)) {
  fail(`${path.relative(repoRoot, docPath)} is missing (the table is the source of truth)`);
}

// A tabela diz "tem teste que prova"; ela não diz o que é um teste que prova. Essa definição mora em
// docs/ui-testing.md e é exigida aqui para que a regra não vire folclore: sem as três fases de
// transição e sem o par vermelho/verde escritos, o documento some e ninguém percebe.
const testingDocPath = path.resolve(repoRoot, flag('ui-doc', 'docs/ui-testing.md'));
if (!fs.existsSync(testingDocPath)) {
  fail('docs/ui-testing.md is missing (the layer definitions back every "provado")');
}
const testingDoc = fs.readFileSync(testingDocPath, 'utf8');
for (const needed of ['antes', 'durante', 'depois', 'vermelho/verde']) {
  if (!testingDoc.toLowerCase().includes(needed)) {
    fail(`docs/ui-testing.md does not state the "${needed}" rule`);
  }
}

/*
 * A segunda tabela do mesmo documento: tipo de caso → arquivo que o cobre. Ela é a enumeração dos
 * treze tipos do card; um tipo novo sem arquivo é um buraco, e buraco aqui é falha nomeada — não uma
 * linha que ninguém lê. O medidor confere que o tipo existe, que o caminho existe e que o arquivo
 * tem pelo menos um teste dentro.
 */
const ROW_TYPES = Array.from({ length: 13 }, (_, index) => index + 1);
const typeFiles = new Map();
for (const line of testingDoc.split(/\r?\n/)) {
  if (!line.trimStart().startsWith('|')) continue;
  const cells = line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
  if (cells.length !== 3 || !/^\d{1,2}$/.test(cells[0])) continue;
  const type = Number(cells[0]);
  const cited = (cells[2].match(/`([^`]+)`/) ?? [])[1] ?? null;
  if (typeFiles.has(type)) fail(`docs/ui-testing.md lists row type ${type} twice`);
  typeFiles.set(type, cited);
}
if (typeFiles.size === 0) fail('docs/ui-testing.md has no "tipo → arquivo" table');
for (const type of ROW_TYPES) {
  const cited = typeFiles.get(type);
  if (cited === undefined) fail(`docs/ui-testing.md has no file for row type ${type} (buraco)`);
  if (cited === null) fail(`docs/ui-testing.md row type ${type} cites no file (buraco)`);
  const target = path.join(repoRoot, cited);
  if (!fs.existsSync(target)) fail(`row type ${type} cites ${cited}, which does not exist`);
  if (!/\bit\s*\(/.test(fs.readFileSync(target, 'utf8'))) {
    fail(`row type ${type} cites ${cited}, which carries no test`);
  }
}
const extraTypes = [...typeFiles.keys()].filter((type) => !ROW_TYPES.includes(type));
if (extraTypes.length > 0) {
  fail(`docs/ui-testing.md carries row type(s) outside 1..13: ${extraTypes.join(', ')}`);
}

const lines = fs.readFileSync(docPath, 'utf8').split(/\r?\n/);
const rows = [];
for (const line of lines) {
  if (!line.trimStart().startsWith('|')) continue;
  const cells = line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
  // Header (`nº`), separator (`---:`) and any row with the wrong shape are not data rows.
  if (cells.length !== 6 || !/^\d{1,2}$/.test(cells[0])) continue;
  rows.push({ item: Number(cells[0]), cells, line });
}

if (rows.length === 0) fail(`${path.relative(repoRoot, docPath)} has no data rows`);

const problems = [];
const seen = new Map();
let playerCheckoutMissing = false;

/** Does one cited path exist? Returns null when it does, or the sentence explaining why not. */
function missingPath(token, column) {
  const cleaned = token.replace(/[.,;:]$/, '').trim();
  if (cleaned === '') return null;
  if (cleaned.startsWith('player:')) {
    const relative = cleaned.slice('player:'.length);
    if (!fs.existsSync(playerRepo)) {
      playerCheckoutMissing = true;
      return null;
    }
    return fs.existsSync(path.join(playerRepo, relative))
      ? null
      : `${column} cites ${cleaned}, which does not exist in the player checkout (${playerRepo})`;
  }
  return fs.existsSync(path.join(repoRoot, cleaned))
    ? null
    : `${column} cites ${cleaned}, which does not exist in this repo`;
}

const backticked = (cell) =>
  [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim()).filter(Boolean);

for (const row of rows) {
  const [numberText, , where, tests, evidence, statusText] = row.cells;
  const number = Number(numberText);
  const status = statusText.replace(/[`*]/g, '').trim().toLowerCase();
  const label = `item ${String(number)}`;

  if (seen.has(number)) {
    problems.push(`${label} appears more than once in the table`);
  }
  seen.set(number, row);

  if (!STATUSES.has(status)) {
    problems.push(
      `${label} has status "${statusText}", which is not one of ${[...STATUSES].join(', ')}`,
    );
    continue;
  }

  const wherePaths = backticked(where);
  const testPaths = backticked(tests);

  if (wherePaths.length === 0) problems.push(`${label} does not say where the behaviour lives`);
  if (testPaths.length === 0) problems.push(`${label} does not cite a test`);

  for (const token of wherePaths) {
    const missing = missingPath(token, `${label} "onde vive"`);
    if (missing !== null) problems.push(missing);
  }
  for (const token of testPaths) {
    const missing = missingPath(token, `${label} "teste que prova"`);
    if (missing !== null) problems.push(missing);
  }

  if (status === 'provado') {
    if (testPaths.length === 0) problems.push(`${label} is provado but cites no test`);
    if (!MEASURED_TAG.test(evidence)) {
      problems.push(
        `${label} is provado but does not say where it was measured ([produção], [sandbox] or [chromium])`,
      );
    } else if (evidence.replace(TAG_GLOBAL, '').replace(/[`\s]/g, '').length < 8) {
      problems.push(`${label} is provado but carries only the measurement place, not the number`);
    }
    if (/falta:/i.test(evidence)) {
      problems.push(`${label} is provado but still declares "falta: …"`);
    }
  }

  if (status === 'entregue-sem-medicao') {
    if (!/falta:\s*\S.{9,}/i.test(evidence)) {
      problems.push(`${label} is entregue-sem-medicao without "falta: <qual medição falta>"`);
    }
    if (/pendente:/i.test(row.line)) {
      problems.push(`${label} is entregue-sem-medicao but carries a "pendente: …" reason`);
    }
  }

  if (status === 'pendente' && !/pendente:\s*\S.{9,}/i.test(row.line)) {
    problems.push(`${label} is pendente without a written reason ("pendente: …")`);
  }
}

const missingItems = REQUIRED_ITEMS.filter((item) => !seen.has(item));
if (missingItems.length > 0) {
  problems.push(`the table is missing item(s) ${missingItems.join(', ')}`);
}

const extraItems = [...seen.keys()].filter((item) => !REQUIRED_ITEMS.includes(item));
if (extraItems.length > 0) {
  problems.push(`the table carries item(s) outside 1..12: ${extraItems.join(', ')}`);
}

if (playerCheckoutMissing) {
  const message =
    `conformance: no player checkout at ${playerRepo} — player: paths were not verified ` +
    '(set PLAYER_REPO, or CONFORMANCE_STRICT=1 to fail here)';
  if (strict) problems.push(message.replace(/^conformance: /, ''));
  else process.stderr.write(`${message}\n`);
}

const counts = { provado: 0, 'entregue-sem-medicao': 0, pendente: 0 };
for (const row of rows) {
  const status = row.cells[5].replace(/[`*]/g, '').trim().toLowerCase();
  if (status in counts) counts[status] += 1;
}
process.stderr.write(
  `conformance: ${String(rows.length)} item(ns) — ${String(counts.provado)} provado, ` +
    `${String(counts['entregue-sem-medicao'])} entregue-sem-medicao, ` +
    `${String(counts.pendente)} pendente\n`,
);

if (problems.length > 0) {
  for (const problem of problems) process.stderr.write(`conformance: ${problem}\n`);
  fail(problems[0]);
}

process.stderr.write(
  'conformance: all 12 items have a live test, a stated evidence and a reason\n',
);
process.stdout.write('CONFORMANCE: PASS\n');
