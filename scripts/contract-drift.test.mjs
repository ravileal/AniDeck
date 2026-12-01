import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULTS,
  UsageError,
  analyse,
  compareRoutes,
  compareSignatures,
  compareWithBaseline,
  extractApiRoutes,
  extractDocRoutes,
  extractWebCalls,
  failingFindings,
  findingKey,
  loadBaseline,
  normalizeRoute,
  normalizeTypeName,
  parseArgs,
  serialiseBaseline,
  summarise,
} from './contract-drift.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(SCRIPT_DIR, 'contract-drift.mjs');
const GOLDEN = path.join(SCRIPT_DIR, 'fixtures/contract-drift-report.golden');

// ---------------------------------------------------------------------------------------------
// Fixture tree: a miniature repo, so the meter runs end to end without touching this one.
// ---------------------------------------------------------------------------------------------
const API_DTO = `export interface ThingDto {
  id: number;
  name: string;
  note: string | null;
  status: string;
  meta: { kind: 'a' | 'b'; when: string };
  /** Optional in the api type, so the web omitting it is not a proven break. */
  list?: string[];
}

export interface LooseDto {
  anything: any;
  bag: Record<string, string>;
  union: { a: number } | { b: string };
}

export interface GenericDto<T> {
  payload: T;
}
`;

const API_CONTROLLER = `import { Controller, Delete, Get, Post } from '@nestjs/common';
import type { LooseDto, ThingDto } from './thing.dto.js';

@Controller('api/v1/things')
export class ThingsController {
  @Get()
  list(): ThingDto[] {
    return [];
  }

  @Get(':id')
  one(): ThingDto {
    return {} as ThingDto;
  }

  @Post('refresh')
  refresh(): LooseDto {
    return {} as LooseDto;
  }

  @Delete(':id')
  remove(): void {}
}
`;

/** A controller whose only method decorator lives on the base class, as the hub subscribers do. */
const SUB_BASE = `import { Post } from '@nestjs/common';

export abstract class SubscriberController {
  @Post()
  async receive(): Promise<Record<string, unknown>> {
    return { ok: true };
  }
}
`;

const SUB_CHILD = `import { Controller } from '@nestjs/common';
import { SubscriberController } from './sub.base.js';

@Controller('api/v1/events/thing.happened')
export class ThingHappenedController extends SubscriberController {}
`;

const WEB_TYPES = `export interface ThingDTO {
  id: number;
  name: string;
  note?: string | null;
  meta: { kind: 'a'; when: string };
  list: string[];
  extra: number;
}

export interface LooseDTO {
  anything: string;
  bag: Record<string, string>;
  union: { a: number };
}

export interface GenericDTO {
  payload: string;
}
`;

const WEB_CLIENT = `export const calls = [
  '/api/v1/things',
  \`/api/v1/things/\${id}\`,
  '/api/v1/things/refresh?force=1',
  '/api/v1/not-declared',
];
`;

const CONTRACTS = `# fixture contracts

| Method | Path | Body | Answer | Notes |
|---|---|---|---|---|
| GET | \`/api/v1/things\` | – | 200 \`ThingDTO[]\` | |
| GET | \`/api/v1/things/:id\` | – | 200 \`ThingDTO\` | |
| POST | \`/api/v1/things/refresh\` | – | 200 \`LooseDTO\` | |
| PATCH | \`/api/v1/things/:id\` | \`{}\` | 200 \`ThingDTO\` | documented, never routed |

The subscriber answers \`POST /api/v1/events/thing.happened\` and nothing else.
`;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-drift-'));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  write('apps/api/src/things/dto/thing.dto.ts', API_DTO);
  write('apps/api/src/things/things.controller.ts', API_CONTROLLER);
  write('apps/api/src/sub/sub.base.ts', SUB_BASE);
  write('apps/api/src/sub/thing-happened.controller.ts', SUB_CHILD);
  write('apps/web/src/api/types.ts', WEB_TYPES);
  write('apps/web/src/api/client.ts', WEB_CLIENT);
  write('docs/contracts.md', CONTRACTS);
  return root;
}

/** Built once: two TypeScript programs per analysis, and every test reads the same tree. */
const ROOT = fixture();
const RESULT = analyse({ root: ROOT, maxDepth: DEFAULTS.maxDepth });

const findingsOf = (result) =>
  result.dtoFindings.map((finding) => `${finding.kind} ${finding.typeName}.${finding.path}`);

// ---------------------------------------------------------------------------------------------
// DTO comparison
// ---------------------------------------------------------------------------------------------
test('api field the web does not declare is field-missing, with both file:line sides', () => {
  const missing = RESULT.dtoFindings.find(
    (entry) => entry.kind === 'field-missing' && entry.path === 'status',
  );
  assert.ok(missing, 'ThingDto.status is declared by the api and absent from the web');
  assert.equal(missing.typeName, 'ThingDto');
  assert.match(missing.api.file, /thing\.dto\.ts$/);
  assert.match(missing.web.file, /types\.ts$/);
  assert.ok(missing.api.line > 0 && missing.web.line > 0, 'both sides carry a line');
  assert.match(missing.detail, /api always sends/);

  const extra = RESULT.dtoFindings.find(
    (entry) => entry.kind === 'field-extra' && entry.path === 'extra',
  );
  assert.ok(extra, 'the web field the api never sends is reported');
  assert.match(extra.detail, /no api DTO declares it/);
});

test('optionality is compared both ways', () => {
  const note = RESULT.dtoFindings.find((entry) => entry.path === 'note');
  assert.equal(note.kind, 'optionality');
  assert.equal(note.api.line, 4, 'the api declaration line');
  assert.match(note.detail, /api required, web optional/);

  const list = RESULT.dtoFindings.find((entry) => entry.path === 'list');
  assert.equal(list.kind, 'optionality');
  assert.match(list.detail, /api optional, web required/);
});

test('nested objects are compared one level down', () => {
  const kind = RESULT.dtoFindings.find((entry) => entry.path === 'meta.kind');
  assert.ok(kind, 'ThingDto.meta.kind is reached through the nested object');
  assert.equal(kind.kind, 'type');
  assert.equal(kind.typeName, 'ThingDto', 'the parent type names the path');
  assert.match(kind.api.file, /thing\.dto\.ts$/);
  assert.match(kind.web.file, /types\.ts$/);
});

test('an optional api field the web omits is reported apart and never fails strict', () => {
  const result = summarise(RESULT);
  assert.ok(result.dto.byKind['field-missing-optional'] >= 0);
  const optionalOnly = {
    ...RESULT,
    dtoFindings: [
      {
        kind: 'field-missing-optional',
        typeName: 'ThingDto',
        path: 'list',
        api: { file: 'a', line: 1 },
        web: { file: 'b', line: 1 },
        detail: '',
      },
    ],
    routes: {
      ...RESULT.routes,
      undocumented: [],
      pathOnly: [],
      documentedOnly: [],
      webUnknown: [],
      unresolved: [],
    },
  };
  assert.equal(summarise(optionalOnly).failsStrict, false);
});

test('any, union-of-objects and an unresolved type parameter are reported, never passed', () => {
  const unresolved = RESULT.dtoFindings.filter((entry) => entry.kind === 'unresolved');
  const paths = unresolved.map((entry) => `${entry.typeName}.${entry.path}`);
  assert.ok(paths.includes('LooseDto.anything'), 'any is unresolved');
  assert.ok(paths.includes('LooseDto.union'), 'a union of object shapes is unresolved');
  assert.ok(
    paths.includes('GenericDto.payload'),
    'a type parameter we cannot follow is unresolved',
  );
  assert.ok(
    unresolved.every((entry) => entry.detail.length > 0),
    'every unresolved finding names the reason',
  );
});

test('index signatures are compared by key and value, not skipped', () => {
  const bag = RESULT.dtoFindings.find((entry) => entry.path === 'bag');
  assert.equal(bag, undefined, 'identical Record<…> shapes agree');
});

// ---------------------------------------------------------------------------------------------
// Signature comparison, without a program
// ---------------------------------------------------------------------------------------------
const primitive = (key) => ({ kind: 'primitive', key, text: key });

test('compareSignatures: kinds, nullability, arrays and unions', () => {
  assert.equal(compareSignatures(primitive('string'), primitive('string')).kind, 'ok');
  assert.equal(compareSignatures(primitive('string'), primitive('number')).kind, 'type');
  assert.equal(
    compareSignatures({ ...primitive('string'), nullable: true }, primitive('string')).kind,
    'nullability',
  );
  assert.equal(
    compareSignatures(
      { kind: 'array', element: primitive('string') },
      { kind: 'array', element: primitive('number') },
    ).kind,
    'type',
  );
  assert.equal(
    compareSignatures({ kind: 'union', key: 'a|b' }, { kind: 'union', key: 'a|b|c' }).kind,
    'type',
  );
  assert.equal(
    compareSignatures({ kind: 'unresolved', why: 'any' }, primitive('string')).kind,
    'unresolved',
  );
});

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------
test('api routes come from the decorators, one line each', () => {
  const { routes } = extractApiRoutes([
    path.join(ROOT, 'apps/api/src/things/things.controller.ts'),
  ]);
  const seen = routes.map((route) => `${route.method} ${route.path}`);
  assert.deepEqual(seen.sort(), [
    'DELETE /api/v1/things/:param',
    'GET /api/v1/things',
    'GET /api/v1/things/:param',
    'POST /api/v1/things/refresh',
  ]);
  assert.ok(routes.every((route) => route.line > 0));
});

test('a route inherited from a base class is followed, not dropped', () => {
  const child = RESULT.apiRoutes.find((route) => route.path === '/api/v1/events/thing.happened');
  assert.ok(child, 'SubscriberController @Post() reaches the subclass path');
  assert.equal(child.method, 'POST');
  assert.equal(child.inherited, true);
  assert.equal(RESULT.routes.unresolved.length, 0);
});

test('doc routes: table rows, prose, multi-verb and bare paths', () => {
  const routes = extractDocRoutes(
    [
      '| GET | `/api/v1/a/:id` | – | 200 `A` |',
      '`POST /api/v1/b {x:number}` writes it.',
      '`GET/PATCH/DELETE /api/v1/c` own the row.',
      'The `/api/v1/d` path is named with no verb.',
      '`POST /api/local/player` is not this api.',
    ].join('\n'),
  );
  const keys = routes.map((route) => `${route.verb} ${route.path}`);
  assert.ok(keys.includes('GET /api/v1/a/:param'));
  assert.ok(keys.includes('POST /api/v1/b'));
  assert.ok(keys.includes('PATCH /api/v1/c') && keys.includes('DELETE /api/v1/c'));
  assert.ok(keys.includes('null /api/v1/d'));
  assert.ok(!keys.some((key) => key.includes('/api/local')), 'the player surface is out of scope');
});

test('route drift: undocumented, documented-only, path-without-verb', () => {
  const apiRoutes = [
    { method: 'GET', path: '/api/v1/a', file: 'api.ts', line: 1 },
    { method: 'DELETE', path: '/api/v1/a/:param', file: 'api.ts', line: 2 },
    { method: 'GET', path: '/api/v1/only-path', file: 'api.ts', line: 3 },
  ];
  const docRoutes = [
    { verb: 'GET', path: '/api/v1/a', verbatim: '', line: 1 },
    { verb: 'PATCH', path: '/api/v1/gone', verbatim: '', line: 2 },
    { verb: null, path: '/api/v1/only-path', verbatim: '', line: 3 },
  ];
  const comparison = compareRoutes(apiRoutes, docRoutes);
  assert.deepEqual(
    comparison.undocumented.map((route) => `${route.method} ${route.path}`),
    ['DELETE /api/v1/a/:param'],
  );
  assert.deepEqual(
    comparison.pathOnly.map((route) => `${route.method} ${route.path}`),
    ['GET /api/v1/only-path'],
  );
  assert.deepEqual(
    comparison.documentedOnly.map((route) => `${route.verb} ${route.path}`),
    ['PATCH /api/v1/gone'],
  );
});

test('web call sites: template substitutions normalise, unknown paths are reported', () => {
  const calls = extractWebCalls([path.join(ROOT, 'apps/web/src/api/client.ts')]);
  const paths = calls.map((call) => call.path);
  assert.ok(paths.includes('/api/v1/things'));
  assert.ok(paths.includes('/api/v1/things/:param'), 'the template literal became a param segment');
  assert.ok(paths.includes('/api/v1/things/refresh'), 'the query string is stripped');

  const unknown = RESULT.routes.webUnknown.map((call) => call.path);
  assert.deepEqual(unknown, ['/api/v1/not-declared']);
  assert.equal(RESULT.routes.webUnknown[0].line, 5);
});

test('normalizeRoute keeps segment names out of the contract', () => {
  assert.equal(
    normalizeRoute('/api/v1/series/:id/episodes/:season'),
    '/api/v1/series/:param/episodes/:param',
  );
  assert.equal(normalizeRoute('/api/v1/queue?state=queued'), '/api/v1/queue');
  assert.equal(normalizeRoute('api/v1/queue/'), '/api/v1/queue');
});

test('normaliseName ignores the DTO suffix and its casing', () => {
  assert.equal(normalizeTypeName('SeriesDTO'), 'series');
  assert.equal(normalizeTypeName('SeriesDto'), 'series');
  assert.equal(normalizeTypeName('QueueHistoryTorrentDTO'), 'queuehistorytorrent');
});

// ---------------------------------------------------------------------------------------------
// Whole run: report mode, --strict, --json
// ---------------------------------------------------------------------------------------------
test('report mode exits 0 with drift, --strict exits 1', () => {
  const report = spawnSync(process.execPath, [SCRIPT, `--root=${ROOT}`], { encoding: 'utf8' });
  assert.equal(report.status, 0, 'report mode never fails on findings');
  assert.match(report.stdout, /dto drift/);
  assert.match(report.stdout, /field-extra/);

  const strict = spawnSync(process.execPath, [SCRIPT, `--root=${ROOT}`, '--strict'], {
    encoding: 'utf8',
  });
  assert.equal(strict.status, 1, 'strict fails on drift');
});

test('--json carries the grouped findings and the counts', () => {
  const run = spawnSync(process.execPath, [SCRIPT, `--root=${ROOT}`, '--json'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.mode, 'report');
  assert.ok(payload.summary.dto.findings > 0);
  assert.equal(payload.summary.routes.undocumented, 1);
  assert.equal(payload.summary.routes.documentedOnly, 1);
  assert.equal(payload.summary.routes.webUnknown, 1);
  assert.ok(payload.dtoDrift.some((finding) => finding.kind === 'optionality'));
  assert.ok(payload.unresolved.typeFindings.some((finding) => finding.detail === 'any'));
});

test('a clean fixture exits 0 even under --strict', () => {
  const clean = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-drift-clean-'));
  fs.mkdirSync(path.join(clean, 'apps/api/src/x/dto'), { recursive: true });
  fs.writeFileSync(
    path.join(clean, 'apps/api/src/x/dto/x.dto.ts'),
    'export interface XDto {\n  id: number;\n}\n',
  );
  fs.mkdirSync(path.join(clean, 'apps/web/src/api'), { recursive: true });
  fs.writeFileSync(
    path.join(clean, 'apps/web/src/api/types.ts'),
    'export interface XDTO {\n  id: number;\n}\n',
  );
  fs.mkdirSync(path.join(clean, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(clean, 'docs/contracts.md'), '# no routes yet\n');
  const run = spawnSync(process.execPath, [SCRIPT, `--root=${clean}`, '--strict'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stdout);
  assert.match(run.stdout, /verdict: no drift found/);
});

test('parseArgs reads the flags and rejects nonsense', () => {
  const { options } = parseArgs(['--json', '--strict', '--max-depth=3']);
  assert.equal(options.json, true);
  assert.equal(options.strict, true);
  assert.equal(options.maxDepth, 3);
  assert.throws(() => parseArgs(['--max-depth=0']), UsageError);
  assert.throws(() => parseArgs(['--nope']), UsageError);
  assert.throws(() => parseArgs(['--root']), UsageError);
});

// ---------------------------------------------------------------------------------------------
// Baseline ratchet: --strict fails only on drift the baseline does not already carry
// ---------------------------------------------------------------------------------------------
/**
 * Report output without a flag is frozen: the baseline work must not change a single byte of what
 * `pnpm drift` prints today, or every reader (and every pasted log) silently changes meaning.
 */
test('no-flag report output is byte-identical to the fixture golden', () => {
  const run = spawnSync(process.execPath, [SCRIPT, `--root=${ROOT}`], { encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, fs.readFileSync(GOLDEN, 'utf8'));
});

/** One DTO pair on each side of the contract, and whatever baseline the case needs. */
function pairTree({ api, web, baseline }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-drift-ratchet-'));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  write('apps/api/src/pair/dto/pair.dto.ts', `export interface PairDto {\n${api}\n}\n`);
  write('apps/web/src/api/types.ts', `export interface PairDTO {\n${web}\n}\n`);
  write('docs/contracts.md', '# no routes in this fixture\n');
  if (baseline !== undefined) write('contracts-drift-baseline.json', serialiseBaseline(baseline));
  return root;
}

const runCli = (root, ...flags) =>
  spawnSync(process.execPath, [SCRIPT, `--root=${root}`, ...flags], { encoding: 'utf8' });

const baselineWith = (ids) => Object.fromEntries(ids.map((id) => [id, 1]));

const MISSING_STATUS = 'PairDto.status:field-missing';
const API_WITH_STATUS = '  id: number;\n  status: string;';
const WEB_WITH_ID = '  id: number;';
const WEB_WITH_STATUS = '  id: number;\n  status: string;';

/**
 * Four synthesized declaration pairs, one per ratchet rule. Each is a real subprocess run, because
 * the exit code and the printed ids are the contract, not the return value of an internal helper.
 */
const RATCHET_CASES = [
  {
    name: 'new finding (absent from the baseline) fails --strict',
    api: API_WITH_STATUS,
    web: WEB_WITH_ID,
    baseline: baselineWith([]),
    strict: { status: 1, stderr: [/new/, new RegExp(MISSING_STATUS.replace('.', '\\.'))] },
  },
  {
    name: 'known finding (recorded in the baseline) passes --strict',
    api: API_WITH_STATUS,
    web: WEB_WITH_ID,
    baseline: baselineWith([MISSING_STATUS]),
    strict: { status: 0, stdout: [/1 known finding/, /0 new/] },
  },
  {
    name: 'fixed finding passes --strict, and --update shrinks the baseline to nothing',
    api: API_WITH_STATUS,
    web: WEB_WITH_STATUS,
    baseline: baselineWith([MISSING_STATUS]),
    strict: { status: 0, stdout: [/0 new/] },
    update: { status: 0, findings: {} },
  },
  {
    name: '--update refuses to record a finding the baseline never had',
    api: API_WITH_STATUS,
    web: WEB_WITH_ID,
    baseline: baselineWith([]),
    update: { status: 1, stdout: [/would add/, new RegExp(MISSING_STATUS.replace('.', '\\.'))] },
  },
];

for (const testCase of RATCHET_CASES) {
  test(`ratchet: ${testCase.name}`, () => {
    const root = pairTree(testCase);
    let recorded = fs.readFileSync(path.join(root, 'contracts-drift-baseline.json'), 'utf8');

    if (testCase.strict !== undefined) {
      const run = runCli(root, '--strict');
      assert.equal(run.status, testCase.strict.status, run.stdout + run.stderr);
      for (const pattern of [
        ...(testCase.strict.stdout ?? []),
        ...(testCase.strict.stderr ?? []),
      ]) {
        assert.match(run.stdout + run.stderr, pattern);
      }
    }

    if (testCase.update !== undefined) {
      const run = runCli(root, '--update');
      assert.equal(run.status, testCase.update.status, run.stdout + run.stderr);
      for (const pattern of testCase.update.stdout ?? []) assert.match(run.stdout, pattern);
      const after = fs.readFileSync(path.join(root, 'contracts-drift-baseline.json'), 'utf8');
      if (testCase.update.status !== 0) {
        assert.equal(after, recorded, 'a refused --update writes nothing');
        return;
      }
      recorded = after;
      assert.deepEqual(
        Object.keys(JSON.parse(after).findings).sort(),
        Object.keys(testCase.update.findings ?? {}).sort(),
      );
    }
  });
}

test('a baseline that is missing fails --strict closed, naming every finding as new', () => {
  const root = pairTree({ api: API_WITH_STATUS, web: WEB_WITH_ID });
  assert.equal(fs.existsSync(path.join(root, 'contracts-drift-baseline.json')), false);

  const run = runCli(root, '--strict');
  assert.equal(run.status, 1, 'no baseline is not "no drift"');
  assert.match(run.stdout, /contracts-drift-baseline\.json/);
  assert.match(run.stdout, /PairDto\.status/);
});

test('the id is the finding, not where it was found: same id from two file:line pairs', () => {
  const base = {
    kind: 'field-missing',
    typeName: 'SeriesDto',
    path: 'bannerImage',
    api: { file: 'apps/api/src/series/dto/series.dto.ts', line: 95 },
    web: { file: 'apps/web/src/api/types/series.ts', line: 10 },
    detail: 'api always sends `string`; the web declares nothing',
  };
  const moved = {
    ...base,
    api: { file: 'apps/api/src/series/series.dto.ts', line: 12 },
    web: { file: 'apps/web/src/api/types/series.ts', line: 99 },
    detail: 'different wording tomorrow',
  };
  assert.equal(findingKey(base), 'SeriesDto.bannerImage:field-missing');
  assert.equal(findingKey(moved), findingKey(base));

  const route = {
    kind: 'undocumented',
    method: 'GET',
    path: '/api/v1/thing',
    file: 'apps/api/src/thing.controller.ts',
    line: 3,
  };
  assert.equal(findingKey(route), 'GET /api/v1/thing:undocumented');
});

test('the baseline counts instances: one more of a known id is new drift', () => {
  const measured = ['PairDto.status:field-missing', 'PairDto.status:field-missing'];
  const known = serialiseBaseline({ 'PairDto.status:field-missing': 1 });
  const { added } = compareWithBaseline(measured, known);
  assert.equal(added.length, 1);
  assert.equal(added[0].id, 'PairDto.status:field-missing');
  assert.equal(added[0].measured, 2);
  assert.equal(added[0].recorded, 1);

  assert.deepEqual(
    compareWithBaseline(measured, serialiseBaseline({})).added.length,
    1,
    'collapsed ids',
  );
  const shrank = compareWithBaseline(
    ['PairDto.status:field-missing'],
    serialiseBaseline({
      'PairDto.status:field-missing': 2,
      'PairDto.gone:field-missing': 1,
    }),
  );
  assert.equal(shrank.added.length, 0);
  assert.deepEqual(shrank.removed, ['PairDto.gone:field-missing']);
});

test('failingFindings is exactly the set strict judges: no blind spots, no optional omissions', () => {
  const ids = failingFindings(RESULT).map((entry) => entry.id);
  assert.ok(ids.includes('ThingDto.status:field-missing'));
  assert.ok(ids.includes('DELETE /api/v1/things/:param:undocumented'));
  assert.ok(
    !ids.some((id) => id.endsWith(':field-missing-optional')),
    'an optional api field the web omits never fails',
  );
  assert.ok(
    !ids.some((id) => id.endsWith(':unresolved')),
    'an unreadable type is a blind spot, not drift',
  );
});

test('--update and --strict together are a usage error, not a silent preference', () => {
  assert.throws(() => parseArgs(['--update', '--strict']), UsageError);
});
