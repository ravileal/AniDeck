import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { extractInsertedId } from '../../src/db/codec.js';
import { mapEpisode } from '../../src/db/rows.js';
import type { EpisodeRow } from '../../src/db/rows.js';
import { ITEMS, QUEUE_CONTEXT_COLUMNS } from '../../src/db/repositories/queue/queue-schema.js';
import * as queueSchema from '../../src/db/repositories/queue/queue-schema.js';
import { columnNames, createTempDatabase } from './helpers.js';

/**
 * The schema and the row interfaces are written in different files and kept in agreement by hand.
 * Nothing else checks that agreement: a migration can forget a column, or a row interface can name
 * one no migration created, and every other test still passes. A read is worse than a missing
 * column — `withDefault(row.x, null)` answers `null` and `fromBooleanFlag(undefined)` answers
 * `false`, so a forgotten `watched`/`has_file` column reads as "not watched" instead of failing.
 * This spec pins the two sides together and fails with the name of the column that drifted.
 *
 * The row key set is read from the TypeScript source, not copied into a fixture here: a copied list
 * would only prove the copy. Adding a field to an interface changes what this spec expects.
 */

const API_SOURCE_ROOT = fileURLToPath(new URL('../../src', import.meta.url));

const collectTypeScriptFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(
    (entry: { name: string; isDirectory(): boolean }) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return collectTypeScriptFiles(full);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
    },
  );

interface IndexedInterface {
  declaration: ts.InterfaceDeclaration;
  sourceFile: ts.SourceFile;
}

const interfaceIndex = new Map<string, IndexedInterface>();
for (const file of collectTypeScriptFiles(API_SOURCE_ROOT)) {
  const sourceFile = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  for (const statement of sourceFile.statements) {
    if (!ts.isInterfaceDeclaration(statement)) continue;
    interfaceIndex.set(statement.name.text, { declaration: statement, sourceFile });
  }
}

const memberName = (name: ts.PropertyName): string =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
    ? name.text
    : name.getText().replace(/^['"]|['"]$/g, '');

/** The key set of an interface, following `extends` so a joined row includes its stored base. */
const interfaceKeys = (name: string, seen: Set<string> = new Set()): string[] => {
  if (seen.has(name)) return [];
  seen.add(name);
  const indexed = interfaceIndex.get(name);
  if (indexed === undefined) throw new Error(`interface ${name} not found under apps/api/src`);
  const own = indexed.declaration.members.flatMap((member) =>
    ts.isPropertySignature(member) && member.name !== undefined ? [memberName(member.name)] : [],
  );
  const inherited = (indexed.declaration.heritageClauses ?? []).flatMap((clause) =>
    clause.types.flatMap((type) =>
      interfaceKeys(type.expression.getText(indexed.sourceFile), seen),
    ),
  );
  return [...inherited, ...own];
};

const TABLE_ROW_PAIRS = [
  { table: 'series', row: 'SeriesRow' },
  { table: 'episodes', row: 'EpisodeRow' },
  { table: 'episode_files', row: 'EpisodeFileRow' },
  { table: 'releases', row: 'ReleaseRow' },
  { table: 'release_descriptions', row: 'DescriptionRow' },
  { table: 'download_swaps', row: 'DownloadSwapRecordRow' },
  { table: 'queue_items', row: 'QueueItemRow' },
  { table: 'queue_outbox', row: 'QueueOutboxRow' },
  { table: 'queue_item_transitions', row: 'QueueTransitionRow' },
  { table: 'blocklist', row: 'BlocklistRow' },
  { table: 'settings', row: 'SettingsRow' },
  { table: 'queue_item_translations', row: 'TranslationRow' },
  { table: 'episode_progress', row: 'EpisodeProgressRow' },
] as const;

const describeDrift = (expected: readonly string[], actual: readonly string[]): string => {
  const missing = expected.filter((key) => !actual.includes(key));
  const extra = actual.filter((key) => !expected.includes(key));
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`row fields with no column: ${missing.join(', ')}`);
  if (extra.length > 0) parts.push(`columns with no row field: ${extra.join(', ')}`);
  return parts.join('; ');
};

describe('schema contract: every table and its row type agree', () => {
  it('pragma table_info equals the row interface key set, in both directions', async () => {
    const database = await createTempDatabase();
    try {
      const failures: string[] = [];
      for (const pair of TABLE_ROW_PAIRS) {
        const actual = await columnNames(database.context, pair.table);
        const expected = interfaceKeys(pair.row);
        const drift = describeDrift(expected, actual);
        if (drift !== '') failures.push(`${pair.table} → ${pair.row}: ${drift}`);
      }
      expect(failures, failures.join('\n')).toEqual([]);
    } finally {
      await database.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Repository column reader
// ---------------------------------------------------------------------------------------------

const REPOSITORY_ROOT = fileURLToPath(new URL('../../src/db/repositories', import.meta.url));

const JOIN_METHODS = new Set(['innerJoin', 'leftJoin', 'rightJoin', 'join']);
const COLUMN_METHODS = new Set([
  'select',
  'first',
  'pluck',
  'groupBy',
  'distinct',
  'orderBy',
  'where',
  'andWhere',
  'orWhere',
  'whereNot',
  'whereIn',
  'whereNotIn',
  'whereNull',
  'whereNotNull',
  'whereBetween',
  'having',
  'insert',
  'update',
  'merge',
  'onConflict',
  ...JOIN_METHODS,
]);

const SCHEMA_CONSTANTS = new Map<string, string>();
for (const [name, value] of Object.entries(queueSchema)) {
  if (typeof value === 'string') SCHEMA_CONSTANTS.set(name, value);
}

interface ScanContext {
  file: string;
  sourceFile: ts.SourceFile;
  constants: Map<string, string>;
}

interface TableRef {
  table: string;
  alias: string;
}

interface ScanResult {
  files: number;
  calls: number;
  violations: string[];
}

const resolveString = (node: ts.Expression, context: ScanContext): string | undefined => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      if (!ts.isIdentifier(span.expression)) return undefined;
      const resolved = context.constants.get(span.expression.text);
      if (resolved === undefined) return undefined;
      value += resolved + span.literal.text;
    }
    return value;
  }
  if (ts.isIdentifier(node)) return context.constants.get(node.text);
  return undefined;
};

const callName = (node: ts.CallExpression): string | undefined => {
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  if (ts.isPropertyAccessExpression(node.expression)) return node.expression.name.text;
  return undefined;
};

const parseTableRef = (value: string): TableRef | undefined => {
  const match = /^([A-Za-z_][\w$]*)(?:\s+as\s+([A-Za-z_][\w$]*))?$/.exec(value.trim());
  if (match === null) return undefined;
  const base = match[1];
  if (base === undefined) return undefined;
  return { table: base, alias: match[2] ?? base };
};

const chainRoot = (node: ts.Node): ts.Node => {
  let current = node;
  while (
    current.parent &&
    (ts.isPropertyAccessExpression(current.parent) ||
      ts.isCallExpression(current.parent) ||
      ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent))
  ) {
    current = current.parent;
  }
  return current;
};

const collectTableRefs = (root: ts.Node, context: ScanContext): TableRef[] => {
  const refs: TableRef[] = [];
  const visit = (node: ts.Node): void => {
    if (node !== root && ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      const wantsTable =
        name === 'db' || name === 'trx' || (name !== undefined && JOIN_METHODS.has(name));
      const argument = wantsTable ? node.arguments[0] : undefined;
      if (argument !== undefined) {
        const value = resolveString(argument, context);
        const ref = value === undefined ? undefined : parseTableRef(value);
        if (ref !== undefined) refs.push(ref);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return refs;
};

const tableRefsForCall = (call: ts.CallExpression, context: ScanContext): TableRef[] => {
  const root = chainRoot(call);
  const direct = collectTableRefs(root, context);
  if (direct.length > 0) return direct;

  let node: ts.Node | undefined = root.parent;
  while (node !== undefined) {
    if (ts.isArrowFunction(node) && node.parent && ts.isCallExpression(node.parent)) {
      const outer = collectTableRefs(chainRoot(node.parent), context);
      if (outer.length > 0) return outer;
    }
    if (ts.isStatement(node) || ts.isSourceFile(node)) return [];
    node = node.parent;
  }
  return [];
};

const findDeclaration = (name: string, sourceFile: ts.SourceFile): ts.Expression | undefined => {
  let found: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      found = node.initializer;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const findFunction = (
  name: string,
  sourceFile: ts.SourceFile,
): ts.FunctionDeclaration | ts.ArrowFunction | undefined => {
  let found: ts.FunctionDeclaration | ts.ArrowFunction | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      found = node;
      return;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer !== undefined &&
      ts.isArrowFunction(node.initializer)
    ) {
      found = node.initializer;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

const returnedObjectKeys = (
  fn: ts.FunctionDeclaration | ts.ArrowFunction,
  context: ScanContext,
  seen: Set<string>,
): string[] => {
  const body = fn.body;
  if (body === undefined) return [];
  if (!ts.isBlock(body)) return objectKeysOf(body, context, seen);
  const keys: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      keys.push(...objectKeysOf(node.expression, context, seen));
      return;
    }
    if (ts.isFunctionLike(node)) return;
    ts.forEachChild(node, visit);
  };
  visit(body);
  return keys;
};

/** Keys of an object this expression evaluates to, when the source spells them out. */
const objectKeysOf = (node: ts.Expression, context: ScanContext, seen: Set<string>): string[] => {
  if (ts.isParenthesizedExpression(node)) return objectKeysOf(node.expression, context, seen);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap((property) => {
      if (ts.isSpreadAssignment(property)) return objectKeysOf(property.expression, context, seen);
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) {
        return [];
      }
      if (ts.isComputedPropertyName(property.name)) return [];
      return [property.name.getText().replace(/^['"]|['"]$/g, '')];
    });
  }
  if (ts.isIdentifier(node)) {
    if (seen.has(node.text)) return [];
    seen.add(node.text);
    const initializer = findDeclaration(node.text, context.sourceFile);
    if (initializer !== undefined) return objectKeysOf(initializer, context, seen);
    const fn = findFunction(node.text, context.sourceFile);
    return fn === undefined ? [] : returnedObjectKeys(fn, context, seen);
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text;
    if (seen.has(name)) return [];
    seen.add(name);
    const fn = findFunction(name, context.sourceFile);
    return fn === undefined ? [] : returnedObjectKeys(fn, context, seen);
  }
  return [];
};

const stringArgs = (node: ts.Expression, context: ScanContext): string[] => {
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.flatMap((element) => stringArgs(element, context));
  }
  const value = resolveString(node, context);
  if (value !== undefined) return [value];
  return objectKeysOf(node, context, new Set());
};

const orderByColumns = (node: ts.Expression, context: ScanContext): string[] => {
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.flatMap((element) => orderByColumns(element, context));
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap((property) => {
      if (!ts.isPropertyAssignment(property)) return [];
      if (property.name.getText().replace(/^['"]|['"]$/g, '') !== 'column') return [];
      const value = resolveString(property.initializer, context);
      return value === undefined ? [] : [value];
    });
  }
  const value = resolveString(node, context);
  return value === undefined ? [] : [value];
};

const columnArguments = (
  method: string,
  node: ts.CallExpression,
  context: ScanContext,
): string[] => {
  const first = node.arguments[0];
  if (first === undefined) return [];
  if (method === 'select' || method === 'first' || method === 'pluck') {
    return node.arguments.flatMap((argument) => stringArgs(argument, context));
  }
  if (method === 'orderBy') return orderByColumns(first, context);
  if (method === 'insert' || method === 'update') return objectKeysOf(first, context, new Set());
  if (method === 'merge' || method === 'onConflict') return stringArgs(first, context);
  if (JOIN_METHODS.has(method)) {
    return node.arguments.slice(1).flatMap((argument) => stringArgs(argument, context));
  }
  return stringArgs(first, context);
};

const parseColumn = (raw: string): { prefix?: string; column: string } | undefined => {
  const withoutAlias = raw.split(/\s+as\s+/i)[0]?.trim() ?? '';
  const dot = withoutAlias.lastIndexOf('.');
  const prefix = dot === -1 ? undefined : withoutAlias.slice(0, dot);
  const column = dot === -1 ? withoutAlias : withoutAlias.slice(dot + 1);
  if (column === '' || column === '*' || !/^[A-Za-z_][\w$]*$/.test(column)) return undefined;
  return prefix === undefined ? { column } : { prefix, column };
};

const checkCall = (
  node: ts.CallExpression,
  method: string,
  context: ScanContext,
  schema: Map<string, Set<string>>,
  violations: string[],
): void => {
  const refs = tableRefsForCall(node, context).filter((ref) => schema.has(ref.table));
  if (refs.length === 0) return;
  const aliases = new Map(refs.map((ref) => [ref.alias, ref.table]));
  const tables = [...new Set(refs.map((ref) => ref.table))];
  const line = context.sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;

  for (const raw of columnArguments(method, node, context)) {
    const parsed = parseColumn(raw);
    if (parsed === undefined) continue;
    const target = parsed.prefix === undefined ? undefined : aliases.get(parsed.prefix);
    if (parsed.prefix !== undefined && target === undefined) continue;
    const candidates = target === undefined ? tables : [target];
    if (candidates.some((table) => schema.get(table)?.has(parsed.column) === true)) continue;
    violations.push(
      `${context.file}:${line} ${method}(${raw}) → ${candidates.join('|')}.${parsed.column} is not a column`,
    );
  }
};

const scanRepositoryFile = (
  file: string,
  schema: Map<string, Set<string>>,
  violations: string[],
): number => {
  const sourceFile = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const constants = new Map(SCHEMA_CONSTANTS);
  const collectConstants = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = resolveString(node.initializer, { file, sourceFile, constants });
      if (value !== undefined) constants.set(node.name.text, value);
    }
    ts.forEachChild(node, collectConstants);
  };
  collectConstants(sourceFile);
  const context: ScanContext = { file, sourceFile, constants };

  let calls = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const method = callName(node);
      if (method !== undefined && COLUMN_METHODS.has(method)) {
        calls += 1;
        checkCall(node, method, context, schema, violations);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls;
};

const scanRepositories = (schema: Map<string, Set<string>>): ScanResult => {
  const files = collectTypeScriptFiles(REPOSITORY_ROOT);
  const violations: string[] = [];
  let calls = 0;
  for (const file of files) calls += scanRepositoryFile(file, schema, violations);
  return { files: files.length, calls, violations: [...new Set(violations)].sort() };
};

describe('schema contract: repository queries name real columns', () => {
  it('every select/where/orderBy/pluck/first/insert/update identifier exists in its table', async () => {
    const database = await createTempDatabase();
    try {
      const schema = new Map<string, Set<string>>();
      for (const pair of TABLE_ROW_PAIRS) {
        schema.set(pair.table, new Set(await columnNames(database.context, pair.table)));
      }

      const result = scanRepositories(schema);

      expect(result.files).toBeGreaterThan(0);
      expect(result.calls).toBeGreaterThan(50);
      expect(result.violations, result.violations.join('\n')).toEqual([]);
    } finally {
      await database.cleanup();
    }
  });
});

describe('schema contract: the queue context projection covers its row type', () => {
  it('QUEUE_CONTEXT_COLUMNS yields exactly the QueueItemContextRow keys', async () => {
    const database = await createTempDatabase();
    try {
      const schema = new Map<string, Set<string>>();
      for (const pair of TABLE_ROW_PAIRS) {
        schema.set(pair.table, new Set(await columnNames(database.context, pair.table)));
      }

      const sourceFailures: string[] = [];
      const covered = new Set<string>();
      for (const entry of QUEUE_CONTEXT_COLUMNS) {
        if (entry === `${ITEMS}.*`) {
          for (const key of interfaceKeys('QueueItemRow')) covered.add(key);
          continue;
        }
        const selection = /^([A-Za-z_][\w$]*)\.([A-Za-z_][\w$]*)\s+as\s+([A-Za-z_][\w$]*)$/.exec(
          entry,
        );
        if (selection === null) {
          sourceFailures.push(`unreadable selection: ${entry}`);
          continue;
        }
        const [, table, column, alias] = selection;
        if (table === undefined || column === undefined || alias === undefined) continue;
        if (schema.get(table)?.has(column) !== true) {
          sourceFailures.push(`${entry} → ${table}.${column} is not a column`);
        }
        covered.add(alias);
      }

      const expected = interfaceKeys('QueueItemContextRow');
      const missing = expected.filter((key) => !covered.has(key));
      const extra = [...covered].filter((key) => !expected.includes(key));
      const details = [
        ...sourceFailures,
        ...(missing.length > 0
          ? [`row fields with no selected column: ${missing.join(', ')}`]
          : []),
        ...(extra.length > 0 ? [`selected columns with no row field: ${extra.join(', ')}`] : []),
      ];

      expect(details, details.join('\n')).toEqual([]);
    } finally {
      await database.cleanup();
    }
  });
});

/**
 * Why the table test exists, shown as a failure mode rather than described.
 *
 * `watched` is `0`/`1` in SQLite and `undefined` when a query simply does not select it. The row
 * mapper passes that through `fromBooleanFlag`, which answers `false` for anything that is not `1`:
 * the episode the user marked watched comes back unwatched, with no error anywhere. The contract
 * test above is what keeps the column in the row type and in the migration; this case is the cost
 * of it going missing.
 */
describe('why this exists: a missing column reads as a value, not as an error', () => {
  it('a read that omits `watched` turns a watched episode into an unwatched one', async () => {
    const database = await createTempDatabase();
    try {
      const knex = database.context.knex;
      const created = await knex('series').insert({
        anilist_id: 1,
        title_romaji: 'Yagate Kimi ni Naru',
        format: 'TV',
        root_folder: '/tmp/yagate',
        created_at: '2026-01-01T00:00:00.000Z',
      });
      const seriesId = extractInsertedId(created);
      await knex('episodes').insert({
        series_id: seriesId,
        season: 1,
        number: 1,
        watched: 1,
      });

      const stored = await knex('episodes').first('watched');
      expect(stored?.watched).toBe(1);

      const partial = await knex('episodes')
        .select('id', 'series_id', 'season', 'number', 'title', 'air_date', 'monitored', 'has_file')
        .first();
      const episode = mapEpisode(partial as unknown as EpisodeRow, null);

      expect(episode.watched).toBe(false);
    } finally {
      await database.cleanup();
    }
  });
});
