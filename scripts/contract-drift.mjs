#!/usr/bin/env node
/**
 * Contract drift — report only.
 *
 * The web re-declares, by hand, the shapes `apps/api` answers (`apps/web/src/api/types/*`). Nothing
 * in the build compares the two: the web never imports the api types (it must not pull Nest or
 * Node-only code into the bundle), so a field added on one side and forgotten on the other compiles
 * and ships. This meter is the same reasoning as `scripts/check-player-contract.sh` (compare the
 * two sides of a contract instead of trusting them), applied inside the repo.
 *
 * It measures three things:
 *
 *   1. **DTO drift.** For every exported interface/type whose name ends in `Dto` under
 *      `apps/api/src` (the `dto/` directories and `*.dto.ts` files hold most of them; the header
 *      shape of every controller method is added too), find the web type with the same name
 *      ignoring the `DTO`/`Dto` suffix, then compare the property sets through the TypeScript
 *      checker: name, optionality, nullability, primitive/array/union element sets, and nested
 *      objects at least one level deep (default two, `--max-depth`). A web field the api never
 *      sends, an api field the web omits when it is always sent, and an optionality disagreement
 *      are each drift. Types the checker cannot flatten — `any`, a type parameter, a union of
 *      object types, an index signature, an intersection — are reported as `unresolved`, never as
 *      a pass.
 *   2. **Route drift.** Every HTTP route the api declares (`@Controller` + `@Get`/`@Post`/…
 *      decorators, inherited ones included, including controllers that live in
 *      `*.subscriber.ts`) against `docs/contracts.md`: routes the api declares and the doc never
 *      names, and routes the doc documents with an explicit verb the api does not declare.
 *   3. **Web call sites.** Every `/api/v1…`, `/health` and `/config` path literal the web builds
 *      (template substitutions become `:param`), against the api's declared paths. A path the web
 *      calls and the api does not declare is drift; the verb is not compared at the call site
 *      because the client's `get`/`send` wrapper owns it.
 *
 * Usage:
 *   node scripts/contract-drift.mjs [--json] [--strict] [--update] [--max-depth=<n>] [--root=<dir>]
 *
 * Report mode: findings never change the exit code, and the output is frozen as it was before the
 * baseline existed. `--strict` is the ratchet: it exits 1 only for a finding the committed baseline
 * (`contracts-drift-baseline.json`) does not already carry — a new divergence is invisible no more,
 * and the 57 divergences measured when the ratchet landed do not turn the gate red every run.
 * `--update` rewrites the baseline and is **shrink-only**: a finding the baseline never had is
 * refused (printed id by id) and nothing is written, because recording it has to be a person's
 * decision, visible in the commit that fixed or accepted the drift.
 *
 * `unresolved` findings never fail and are never recorded: a blind spot is not a proven drift, and
 * the meter must not fail a gate on what it admits it cannot see.
 *
 * What this meter cannot see (also in docs/contract-drift.md):
 *
 *   - Runtime facts. A field can exist on both sides and still be `null` on the wire, sent with a
 *     different name by a hand-written mapper (`{...}` spread, `JSON.stringify` of a domain row),
 *     or dropped by a serialiser interceptor. Nothing here executes a request.
 *   - Mappers that build the body without a declared return type. `scripts/contract-drift.mjs`
 *     compares the *declared* DTO interfaces, not the object literals a service returns; a mapper
 *     whose return type is `unknown`/`any` (or absent) is only covered by the interface it claims
 *     to satisfy.
 *   - Fields whose difference does not change the structural signature: two `string` fields that
 *     mean different things, a doc comment that lies, an enum spelled out as literals on one side
 *     and as a widened `string` on the other (that one *is* flagged, as a union mismatch).
 *   - Nesting deeper than `--max-depth`, and property sets hidden behind `Pick`/`Omit`/generics
 *     (reported as `unresolved`, not compared).
 *   - Routes reachable only through Nest's `RouterModule`/dynamic prefixes, and query-string or
 *     body contracts: only the method + path is compared.
 *   - Whether the doc's prose is right. A route mentioned anywhere in `docs/contracts.md` counts as
 *     documented; the meter reads paths, not the paragraphs around them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULTS = {
  json: false,
  strict: false,
  update: false,
  maxDepth: 2,
  root: path.resolve(SCRIPT_DIR, '..'),
  contractsFile: 'docs/contracts.md',
  baselineFile: 'contracts-drift-baseline.json',
};

const API_SRC = 'apps/api/src';
const WEB_SRC = 'apps/web/src';
const WEB_MIRROR_DIR = 'apps/web/src/api';

const HTTP_METHODS = ['Get', 'Post', 'Patch', 'Put', 'Delete', 'Head', 'Options'];
/** Paths the meter owns: the api's own surface. `/api/local/*` and `/api/health` belong to the player. */
const API_PATH_PREFIXES = ['/api/v1', '/health', '/config', '/__tvdiag'];

// ---------------------------------------------------------------------------------------------
// Filesystem
// ---------------------------------------------------------------------------------------------
/**
 * Working root for the run. `--root` exists so the meter can be pointed at a fixture tree (the test
 * suite does exactly that), and every reported path is relative to it.
 */
let activeRoot = DEFAULTS.root;
const posix = (absolute) => path.relative(activeRoot, absolute).split(path.sep).join('/');

function walk(dir, accept, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.nx') continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(absolute, accept, out);
    else if (accept(absolute)) out.push(absolute);
  }
  return out.sort();
}

export const isTestFile = (file) => /\.(spec|test)\.tsx?$/.test(file);
const isTsFile = (file) => /\.tsx?$/.test(file);

/** Response DTO homes: any `dto/` directory, or a `*.dto.ts` file. Specs are not contracts. */
export function isDtoFile(relPath) {
  if (isTestFile(relPath)) return false;
  return /(^|\/)dto\/[^/]*\.ts$/.test(relPath) || /\.dto\.ts$/.test(relPath);
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------
const USAGE = `usage: node scripts/contract-drift.mjs [options]

  --json                machine readable output (stdout carries only JSON)
  --strict              exit 1 only for findings ${DEFAULTS.baselineFile} does not record
  --update              rewrite the baseline, shrink-only (refuses a finding it never had)
  --max-depth=<n>       nested object levels compared (default 2; the root object is level 0)
  --root=<dir>          repository root (default: the parent of this script)
  --help                this text

Report mode (no flags): findings are printed and the process exits 0.
${DEFAULTS.baselineFile} is committed: it is the list of drift the repo already carries.`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { ...DEFAULTS };
  let help = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--strict') {
      options.strict = true;
      continue;
    }
    if (arg === '--update') {
      options.update = true;
      continue;
    }
    const equal = arg.indexOf('=');
    const flag = equal === -1 ? arg : arg.slice(0, equal);
    const value = equal === -1 ? null : arg.slice(equal + 1);
    if (flag !== '--max-depth' && flag !== '--root')
      throw new UsageError(`unknown argument ${arg}`);
    if (!value) throw new UsageError(`${flag} needs a value`);
    if (flag === '--max-depth') {
      const depth = Number(value);
      if (!Number.isInteger(depth) || depth < 1 || depth > 8) {
        throw new UsageError('--max-depth must be an integer in 1..8');
      }
      options.maxDepth = depth;
    } else {
      options.root = path.resolve(value);
    }
  }
  if (options.strict && options.update) {
    throw new UsageError('--strict and --update ask for opposite things: one judges, one rewrites');
  }
  return { options, help };
}

// ---------------------------------------------------------------------------------------------
// TypeScript programs
// ---------------------------------------------------------------------------------------------
/**
 * Two programs, not one: the api compiles with `moduleResolution: NodeNext` (`.js` import
 * specifiers) and the web with `Bundler` (extensionless). A single program cannot satisfy both and
 * would silently fail to resolve one side's imports, which is exactly the kind of quiet emptiness
 * this meter exists to refuse.
 */
export function buildProgram(rootNames, { bundler }) {
  const options = {
    target: ts.ScriptTarget.ES2023,
    lib: ['lib.es2023.d.ts'],
    module: bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.NodeNext,
    moduleResolution: bundler ? ts.ModuleResolutionKind.Bundler : ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    experimentalDecorators: true,
    baseUrl: activeRoot,
    paths: {
      '@ravileal/anime-tracker-domain': ['packages/domain/src/index.ts'],
      '@ravileal/anime-tracker-domain/episodic-formats': [
        'packages/domain/src/episodic-formats.ts',
      ],
      '@ravileal/anime-tracker-indexers': ['packages/indexers/src/index.ts'],
      '@ravileal/anime-tracker-event-hub': ['packages/event-hub/src/index.ts'],
    },
    types: [],
  };
  return ts.createProgram(rootNames, options);
}

const lineOf = (sourceFile, node) =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const isExported = (node) => (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;

// ---------------------------------------------------------------------------------------------
// Structural signature
// ---------------------------------------------------------------------------------------------
/**
 * Flatten one type into a comparable signature. Everything the checker cannot flatten becomes
 * `{ kind: 'unresolved', why }` — the caller reports it, it never compares equal to anything.
 */
export function signatureOf(type, checker, depth, context = { seen: new Set() }) {
  if (type === undefined) return { kind: 'unresolved', why: 'no type' };
  const flags = type.flags;
  if (flags & ts.TypeFlags.Any) return { kind: 'unresolved', why: 'any' };
  if (flags & ts.TypeFlags.Unknown) return { kind: 'unresolved', why: 'unknown' };
  if (flags & ts.TypeFlags.TypeParameter) return { kind: 'unresolved', why: 'type parameter' };
  if (flags & ts.TypeFlags.Never) return { kind: 'unresolved', why: 'never' };
  if (flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return { kind: 'void' };
  if (flags & ts.TypeFlags.Null) return { kind: 'null' };

  if (type.isUnion()) return unionSignature(type, checker, depth, context);
  if (type.isIntersection()) return { kind: 'unresolved', why: 'intersection' };

  if (flags & ts.TypeFlags.StringLiteral)
    return { kind: 'literal', key: JSON.stringify(type.value), text: type.value };
  if (flags & ts.TypeFlags.NumberLiteral)
    return { kind: 'literal', key: String(type.value), text: String(type.value) };
  if (flags & ts.TypeFlags.BooleanLiteral)
    return { kind: 'literal', key: String(type.intrinsicName), text: String(type.intrinsicName) };
  if (flags & ts.TypeFlags.StringLike) return { kind: 'primitive', key: 'string', text: 'string' };
  if (flags & ts.TypeFlags.NumberLike) return { kind: 'primitive', key: 'number', text: 'number' };
  if (flags & ts.TypeFlags.BooleanLike)
    return { kind: 'primitive', key: 'boolean', text: 'boolean' };
  if (flags & ts.TypeFlags.EnumLike) return { kind: 'unresolved', why: 'enum' };

  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const [element] = checker.getTypeArguments(type);
    if (checker.isTupleType(type)) return { kind: 'unresolved', why: 'tuple' };
    return {
      kind: 'array',
      element: signatureOf(element, checker, depth, context),
      text: `${signatureOf(element, checker, depth, context).text ?? '?'}[]`,
    };
  }

  if (type.getCallSignatures().length > 0) return { kind: 'unresolved', why: 'function' };

  if (flags & ts.TypeFlags.Object) {
    const properties = type.getProperties();
    const indexKey = type.getStringIndexType() ?? type.getNumberIndexType();
    if (indexKey !== undefined && properties.length === 0) {
      return {
        kind: 'index',
        value: signatureOf(indexKey, checker, depth, context),
        text: `Record<…, ${signatureOf(indexKey, checker, depth, context).text ?? '?'}>`,
      };
    }
    if (indexKey !== undefined) return { kind: 'unresolved', why: 'object with index signature' };
    if (properties.length === 0) {
      return { kind: 'unresolved', why: 'opaque object (no properties)' };
    }
    const identity = type.aliasSymbol ?? type.getSymbol();
    if (identity && context.seen.has(identity))
      return { kind: 'unresolved', why: 'recursive type' };
    const symbolName = type.getSymbol()?.getName();
    return {
      kind: 'object',
      // `__type` is how the checker names a mapped or inline object literal; printing it would
      // read like a type name the repo never wrote.
      text: symbolName && symbolName !== '__type' ? symbolName : 'object literal',
      members: membersOf(type, checker, depth, context, identity),
    };
  }

  return { kind: 'unresolved', why: `unhandled type flag ${flags}` };
}

function unionSignature(type, checker, depth, context) {
  // `undefined` is optionality, not nullability: an optional property's type includes it, and
  // treating it as `| null` would invent a nullability drift on every defensive `field?:` pair.
  const nullable = type.types.some((member) => member.flags & ts.TypeFlags.Null);
  const members = type.types.filter(
    (member) => !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
  );
  if (members.length === 0) return { kind: 'null', nullable: true, text: 'null' };
  if (members.length === 1) {
    const single = signatureOf(members[0], checker, depth, context);
    return { ...single, nullable, text: `${single.text ?? '?'}${nullable ? ' | null' : ''}` };
  }
  const objectMembers = members.filter((member) => !isLeaf(member));
  if (objectMembers.length > 0) {
    // A union of object shapes needs discrimination to be read safely; comparing only the shared
    // fields would hide the rest, so this is reported instead of half-checked.
    return { kind: 'unresolved', why: 'union of object types', nullable };
  }
  const parts = members
    .map((member) => signatureOf(member, checker, depth, context))
    .filter((signature) => signature.kind !== 'unresolved');
  if (parts.length !== members.length) {
    return { kind: 'unresolved', why: 'union with unreadable member', nullable };
  }
  const keys = parts.map((part) => part.key ?? part.kind).sort();
  return {
    kind: 'union',
    keys,
    key: keys.join('|'),
    nullable,
    text: `${keys.join(' | ')}${nullable ? ' | null' : ''}`,
  };
}

function isLeaf(type) {
  return (
    type.flags &
    (ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.StringLiteral |
      ts.TypeFlags.NumberLiteral |
      ts.TypeFlags.BooleanLiteral |
      ts.TypeFlags.Null |
      ts.TypeFlags.Undefined)
  );
}

function membersOf(type, checker, depth, context, identity) {
  const seen = identity ? new Set([...context.seen, identity]) : context.seen;
  const members = new Map();
  for (const symbol of type.getProperties()) {
    const declaration = symbol.declarations?.[0];
    const definition = declaration ?? type.getSymbol()?.declarations?.[0];
    members.set(symbol.getName(), {
      name: symbol.getName(),
      optional: (symbol.flags & ts.SymbolFlags.Optional) !== 0,
      line: definition ? lineOf(definition.getSourceFile(), definition) : 1,
      file: definition ? posix(definition.getSourceFile().fileName) : '?',
      signature: signatureOf(
        checker.getTypeOfSymbolAtLocation(symbol, definition),
        checker,
        depth + 1,
        {
          seen,
        },
      ),
      depth,
    });
  }
  return members;
}

// ---------------------------------------------------------------------------------------------
// DTO inventory
// ---------------------------------------------------------------------------------------------
export const normalizeTypeName = (name) => name.toLowerCase().replace(/dto$/, '');
const looksLikeDto = (name) => /dto$/i.test(name);

/** Exported interfaces/type aliases of one file, with their declaration and the program that owns them. */
function declarationsOf(sourceFile) {
  const found = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) continue;
    if (!isExported(statement) || !statement.name) continue;
    found.push({ name: statement.name.text, node: statement, sourceFile });
  }
  return found;
}

/**
 * The api side. Two sources, because the repo declares wire shapes in two places:
 *
 *   - every exported `*Dto` interface/type alias under `apps/api/src` (the `dto/` dirs and
 *     `*.dto.ts` files hold the frozen contract; a few live beside their service);
 *   - every named type a controller method answers (`Promise<X>`, `X[]`, `X | null`), which is
 *     what "the response mappers it can find" means in practice: the controller's declared return
 *     type is the mapper's contract, whatever file it lives in.
 *
 * Plus every named object reachable from one of their properties, so `AnimeMetadata` behind
 * `AnimePreviewDto` and `ParsedRelease` behind `ReleaseDto.parsed` are in the pool even though
 * neither name ends in `Dto`.
 */
export function collectApiTypes(program) {
  const checker = program.getTypeChecker();
  const byName = new Map();
  const roots = [];
  for (const sourceFile of program.getSourceFiles()) {
    const relPath = posix(sourceFile.fileName);
    if (!relPath.startsWith(`${API_SRC}/`) || isTestFile(relPath)) continue;
    for (const declaration of declarationsOf(sourceFile)) {
      if (!looksLikeDto(declaration.name)) continue;
      const entry = toTypeEntry(declaration, checker, isDtoFile(relPath) ? 'dto' : 'api');
      roots.push(entry);
      addType(byName, entry);
    }
  }
  for (const declaration of collectRouteResponseTypes(program)) {
    const known = byName.get(normalizeTypeName(declaration.name));
    if (known && !known.ambiguous && known.file === posix(declaration.sourceFile.fileName))
      continue;
    const entry = toTypeEntry(declaration, checker, 'route');
    roots.push(entry);
    addType(byName, entry);
  }

  // Reachability: walk each root's signature and register every named object it names.
  const queue = [...roots];
  const visited = new Set();
  while (queue.length > 0) {
    const entry = queue.pop();
    if (visited.has(entry.key)) continue;
    visited.add(entry.key);
    for (const member of entry.signature.members?.values() ?? []) {
      const name = referableTypeName(member.signature);
      if (!name || byName.has(normalizeTypeName(name))) continue;
      const found = findDeclaration(program, name);
      if (found === null) continue;
      const child = toTypeEntry(found, checker, 'referenced');
      addType(byName, child);
      queue.push(child);
    }
  }
  return { dtoTypes: roots, byName };
}

/** Interfaces/aliases a controller method answers, unwrapped from `Promise`, arrays and `| null`. */
export function collectRouteResponseTypes(program) {
  const checker = program.getTypeChecker();
  const found = [];
  const seen = new Set();
  for (const sourceFile of program.getSourceFiles()) {
    const relPath = posix(sourceFile.fileName);
    if (!relPath.startsWith(`${API_SRC}/`) || isTestFile(relPath)) continue;
    const text = sourceFile.getFullText();
    if (!text.includes('@Controller')) continue;
    const visit = (node) => {
      if (ts.isMethodDeclaration(node)) {
        const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
        if (!decorators.some((decorator) => HTTP_METHODS.includes(decoratorName(decorator))))
          return;
        const signature = checker.getSignatureFromDeclaration(node);
        if (signature === undefined) return;
        const returnType = unwrapAnsweredType(checker, checker.getReturnTypeOfSignature(signature));
        for (const type of flattenAnsweredType(checker, returnType)) {
          const symbol = type.getSymbol();
          const declaration = symbol?.declarations?.find(
            (candidate) =>
              ts.isInterfaceDeclaration(candidate) || ts.isTypeAliasDeclaration(candidate),
          );
          if (!declaration || !symbol) continue;
          const key = `${posix(declaration.getSourceFile().fileName)}:${symbol.getName()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({
            name: symbol.getName(),
            node: declaration,
            sourceFile: declaration.getSourceFile(),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return found;
}

function unwrapAnsweredType(checker, type) {
  const awaited = checker.getAwaitedType ? (checker.getAwaitedType(type) ?? type) : type;
  return awaited;
}

/** A route answers one type, an array of it, or a union with `null`; one level is enough here. */
function flattenAnsweredType(checker, type) {
  if (type.isUnion()) {
    return type.types
      .filter((member) => !(member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)))
      .flatMap((member) => flattenAnsweredType(checker, member));
  }
  if (checker.isArrayType(type)) {
    const [element] = checker.getTypeArguments(type);
    return element ? flattenAnsweredType(checker, element) : [];
  }
  return [type];
}

function addType(byName, entry) {
  const key = normalizeTypeName(entry.name);
  const existing = byName.get(key);
  if (existing === undefined) {
    byName.set(key, { ...entry, ambiguous: false });
    return;
  }
  if (existing.name !== entry.name || existing.file !== entry.file) {
    byName.set(key, { ...existing, ambiguous: true, rivalName: entry.name });
  }
}

/** The named type a signature points at, unwrapping one array level (`AnimeRelation[]`). */
function referableTypeName(signature) {
  if (signature.kind === 'object' && signature.text !== 'object literal') return signature.text;
  if (signature.kind === 'array') return referableTypeName(signature.element);
  return null;
}

/** Find one named interface/alias anywhere in the api program (barrels resolve through the checker). */
function findDeclaration(program, typeName) {
  for (const sourceFile of program.getSourceFiles()) {
    const relPath = posix(sourceFile.fileName);
    if (!relPath.startsWith(`${API_SRC}/`) && !relPath.startsWith('packages/')) continue;
    if (isTestFile(relPath)) continue;
    for (const statement of sourceFile.statements) {
      if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) continue;
      if (statement.name?.text === typeName) {
        return { name: statement.name.text, node: statement, sourceFile };
      }
    }
  }
  return null;
}

function toTypeEntry(declaration, checker, origin) {
  const type = checker.getTypeAtLocation(declaration.node);
  const signature = signatureOf(type, checker, 0);
  const sourceFile = declaration.sourceFile;
  return {
    name: declaration.name,
    file: posix(sourceFile.fileName),
    line: lineOf(sourceFile, declaration.node.name ?? declaration.node),
    origin,
    node: declaration.node,
    sourceFile,
    signature,
    key: `${posix(sourceFile.fileName)}:${declaration.name}`,
  };
}

/** The web side: the hand-written mirrors live in `apps/web/src/api/**` and carry a `DTO` suffix. */
export function collectWebTypes(program) {
  const checker = program.getTypeChecker();
  const types = [];
  for (const sourceFile of program.getSourceFiles()) {
    const relPath = posix(sourceFile.fileName);
    if (!relPath.startsWith(`${WEB_MIRROR_DIR}/`) || isTestFile(relPath)) continue;
    for (const declaration of declarationsOf(sourceFile)) {
      if (!looksLikeDto(declaration.name)) continue;
      types.push(toTypeEntry(declaration, checker, 'web'));
    }
  }
  return types;
}

// ---------------------------------------------------------------------------------------------
// DTO comparison
// ---------------------------------------------------------------------------------------------
/**
 * Compare one api entry against one web entry. Findings are flat records with a stable `kind`:
 *
 *   field-missing   the api declares it, the web does not
 *   field-extra     the web declares it, the api does not send it
 *   optionality     one side optional, the other required
 *   nullability     one side allows `null`, the other does not
 *   type            primitive/array/union/literal sets disagree
 *   unresolved      the checker could not flatten the type (never a pass)
 *
 * Nested objects recurse through `path`, so a finding reads `EpisodeDto.download.infoHash`.
 */
export function compareDto(apiEntry, webEntry, { maxDepth }) {
  const findings = [];
  if (apiEntry.signature.kind !== 'object' || webEntry.signature.kind !== 'object') {
    return [
      unresolvedFinding({
        typeName: apiEntry.name,
        path: apiEntry.name,
        why: `root shape is ${apiEntry.signature.kind}/${webEntry.signature.kind}`,
        api: apiEntry,
        web: webEntry,
      }),
    ];
  }
  compareMembers({
    api: apiEntry,
    web: webEntry,
    apiMembers: apiEntry.signature.members,
    webMembers: webEntry.signature.members,
    prefix: '',
    depth: 0,
    maxDepth,
    findings,
  });
  return findings;
}

function compareMembers(context) {
  const { api, web, apiMembers, webMembers, prefix, depth, maxDepth, findings } = context;
  for (const [name, apiMember] of apiMembers) {
    const pathName = prefix ? `${prefix}.${name}` : name;
    const webMember = webMembers.get(name);
    if (webMember === undefined) {
      // "the api always sends" is the drift the contract cares about; a field the api type itself
      // marks optional is reported separately, because a consumer that omits it is not provably
      // broken — it just cannot see the value.
      findings.push({
        kind: apiMember.optional ? 'field-missing-optional' : 'field-missing',
        typeName: api.name,
        path: pathName,
        api: locate(api, apiMember),
        web: { file: web.file, line: web.line },
        detail: apiMember.optional
          ? `api may send \`${apiMember.signature.text ?? apiMember.signature.kind}\` (declared optional); the web declares nothing`
          : `api always sends \`${apiMember.signature.text ?? apiMember.signature.kind}\`; the web declares nothing`,
      });
      continue;
    }
    compareMemberPair({ api, web, pathName, apiMember, webMember, depth, maxDepth, findings });
  }
  for (const [name, webMember] of webMembers) {
    if (apiMembers.has(name)) continue;
    findings.push({
      kind: 'field-extra',
      typeName: api.name,
      path: `${prefix ? `${prefix}.` : ''}${name}`,
      api: { file: api.file, line: api.line },
      web: locate(web, webMember),
      detail: `the web declares \`${webMember.signature.text ?? webMember.signature.kind}\`${
        webMember.optional ? '?' : ''
      }; no api DTO declares it`,
    });
  }
}

function compareMemberPair({
  api,
  web,
  pathName,
  apiMember,
  webMember,
  depth,
  maxDepth,
  findings,
}) {
  const apiSide = locate(api, apiMember);
  const webSide = locate(web, webMember);
  if (apiMember.optional !== webMember.optional) {
    findings.push({
      kind: 'optionality',
      typeName: api.name,
      path: pathName,
      api: apiSide,
      web: webSide,
      detail: `api ${apiMember.optional ? 'optional' : 'required'}, web ${
        webMember.optional ? 'optional' : 'required'
      }`,
    });
  }
  const compared = compareSignatures(apiMember.signature, webMember.signature);
  if (compared.kind === 'unresolved') {
    findings.push(
      unresolvedFinding({
        typeName: api.name,
        path: pathName,
        why: compared.why,
        api: { file: apiSide.file, line: apiSide.line },
        web: { file: webSide.file, line: webSide.line },
      }),
    );
    return;
  }
  if (compared.kind !== 'ok') {
    findings.push({
      kind: compared.kind,
      typeName: api.name,
      path: pathName,
      api: apiSide,
      web: webSide,
      detail: `api \`${apiMember.signature.text ?? '?'}\`, web \`${webMember.signature.text ?? '?'}\``,
    });
    return;
  }
  if (depth + 1 > maxDepth) return;
  if (apiMember.signature.kind !== 'object') return;
  compareMembers({
    api,
    web,
    apiMembers: apiMember.signature.members,
    webMembers: webMember.signature.members,
    prefix: pathName,
    depth: depth + 1,
    maxDepth,
    findings,
  });
}

/** Two signatures against each other; nested objects are compared member by member by the caller. */
export function compareSignatures(api, web) {
  if (api.kind === 'unresolved') return { kind: 'unresolved', why: api.why };
  if (web.kind === 'unresolved') return { kind: 'unresolved', why: web.why };
  if (Boolean(api.nullable) !== Boolean(web.nullable)) return { kind: 'nullability' };
  if (api.kind !== web.kind) return { kind: 'type' };
  if (api.kind === 'object') return { kind: 'ok' };
  if (api.kind === 'array') return compareSignatures(api.element, web.element);
  if (api.kind === 'index') return compareSignatures(api.value, web.value);
  if (api.key !== web.key) return { kind: 'type' };
  return { kind: 'ok' };
}

function locate(entry, member) {
  return { file: member.file ?? entry.file, line: member.line ?? entry.line };
}

function unresolvedFinding({ typeName, path: pathName, why, api, web }) {
  return {
    kind: 'unresolved',
    typeName,
    path: pathName,
    api: { file: api.file, line: api.line },
    web: { file: web.file, line: web.line },
    detail: why,
  };
}

// ---------------------------------------------------------------------------------------------
// Routes: api side, docs side, web call sites
// ---------------------------------------------------------------------------------------------
const decoratorName = (decorator) => {
  const expression = decorator.expression;
  const target = ts.isCallExpression(expression) ? expression.expression : expression;
  return ts.isIdentifier(target) ? target.text : (target.getText?.() ?? '');
};

const stringArgument = (decorator) => {
  const expression = decorator.expression;
  if (!ts.isCallExpression(expression)) return '';
  const [first] = expression.arguments;
  return first && ts.isStringLiteralLike(first) ? first.text : '';
};

const joinRoute = (base, suffix) => {
  const parts = [base, suffix].map((part) => part.replace(/^\/+|\/+$/g, '')).filter(Boolean);
  return `/${parts.join('/')}`;
};

/** `:id`, `:seriesId` and `:param` all name one positional segment; the name is not the contract. */
export const normalizeRoute = (routePath) =>
  `/${routePath
    .replace(/[?#].*$/, '')
    .split('/')
    .filter(Boolean)
    .map((segment) => (/^:[^/]+$/.test(segment) ? ':param' : segment))
    .join('/')}`;

/**
 * Every HTTP route the api declares.
 *
 * The decorator is not always on the class that owns the path: `DownloadCompletedController`
 * inherits `@Post()` from `SubscriberController` in the event-hub package, and its only local
 * decorator is `@Controller('api/v1/events/download.completed')`. Reading just the local members
 * would drop four live routes, so the base class is resolved through the checker (an import alias
 * is followed, not guessed). A controller whose base cannot be resolved, and which carries no HTTP
 * decorator of its own, is returned as `unresolved` — never silently dropped.
 */
export function extractApiRoutes(files, program) {
  const checker = program?.getTypeChecker();
  const routes = [];
  const unresolved = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    // The checker only answers for nodes of its own program; when one is provided its SourceFile is
    // reused, otherwise the file is parsed on its own (syntactic extraction still works).
    const programFile = program?.getSourceFile(file);
    const sourceFile =
      programFile ??
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const visit = (node) => {
      if (ts.isClassDeclaration(node)) {
        const decorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
        const controller = decorators.find(
          (decorator) => decoratorName(decorator) === 'Controller',
        );
        if (controller !== undefined) {
          const base = stringArgument(controller);
          const local = httpMethodsOf(node, sourceFile, file);
          for (const method of local) routes.push(routeOf(method, base));
          if (local.length === 0) {
            const inherited = inheritedMethods(node, checker, sourceFile);
            for (const method of inherited.methods) routes.push(routeOf(method, base));
            if (inherited.methods.length === 0) {
              unresolved.push({
                base,
                file: posix(file),
                line: lineOf(sourceFile, controller),
                detail:
                  inherited.why ??
                  'controller declares no HTTP method and no resolvable base class',
              });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return { routes, unresolved };
}

function routeOf(method, base) {
  return {
    method: method.verb,
    path: normalizeRoute(joinRoute(base, method.suffix)),
    raw: joinRoute(base, method.suffix),
    file: method.file,
    line: method.line,
    name: method.name,
    inherited: method.inherited === true,
  };
}

function httpMethodsOf(node, sourceFile, file) {
  const methods = [];
  for (const member of node.members) {
    const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : [];
    for (const decorator of decorators) {
      const verb = decoratorName(decorator);
      if (!HTTP_METHODS.includes(verb)) continue;
      methods.push({
        verb: verb.toUpperCase(),
        suffix: stringArgument(decorator),
        file: posix(file),
        line: lineOf(sourceFile, decorator),
        name: member.name?.getText?.(sourceFile) ?? '?',
      });
    }
  }
  return methods;
}

/** One hop up the `extends` clause is what this repo needs; the reason is reported when it fails. */
function inheritedMethods(node, checker, sourceFile) {
  const clause = node.heritageClauses?.find(
    (entry) => entry.token === ts.SyntaxKind.ExtendsKeyword,
  );
  const expression = clause?.types?.[0]?.expression;
  if (expression === undefined || checker === undefined) {
    return { methods: [], why: 'controller has no HTTP method decorator and no base class' };
  }
  let symbol = checker.getSymbolAtLocation(expression);
  if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.declarations?.find((entry) => ts.isClassDeclaration(entry));
  if (declaration === undefined) {
    return {
      methods: [],
      why: `base class \`${expression.getText(sourceFile)}\` could not be resolved`,
    };
  }
  const baseFile = declaration.getSourceFile();
  const methods = httpMethodsOf(declaration, baseFile, baseFile.fileName).map((method) => ({
    ...method,
    inherited: true,
  }));
  return {
    methods,
    why: methods.length === 0 ? 'base class declares no HTTP method decorator' : null,
  };
}

const DOC_VERBS = 'GET|POST|PATCH|PUT|DELETE';
const PATH_TOKEN = String.raw`(\/api\/v1[^\s\`|,()]*|\/health|\/config|\/__tvdiag)`;

/** Strip a query string and trailing sentence punctuation the prose leaves attached. */
const cleanDocPath = (raw) =>
  normalizeRoute(
    raw
      .replace(/[`.,;:]+$/, '')
      .replace(/\?.*$/, '')
      .replace(/\\\|/g, '|'),
  );

/**
 * Three documented forms, all present in `docs/contracts.md`:
 *
 *   | GET | `/api/v1/series/:id` | `?season=` | 200 `SeriesDTO` |      the endpoint table
 *   `POST /api/v1/queue {releaseId…}`                                  inline prose / code fences
 *   `GET/PATCH/DELETE /api/v1/scoring`                                 several verbs, one path
 *
 * A path mentioned with no verb at all is kept as `verb: null`: it documents the path but cannot
 * prove one method, so it silences "undocumented path" and never invents a "missing route".
 */
export function extractDocRoutes(text) {
  const routes = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    const lineRoutes = [];
    const tableRow = new RegExp(`^\\|\\s*(${DOC_VERBS})\\s*\\|\\s*\`([^\`]+)\``).exec(line);
    if (tableRow) {
      lineRoutes.push({
        verb: tableRow[1],
        path: cleanDocPath(tableRow[2]),
        verbatim: tableRow[2],
        line: lineNo,
      });
    } else {
      const multiVerb = new RegExp(
        `(?<verbs>(?:(?:${DOC_VERBS})\\/)+(?:${DOC_VERBS}))\\s+(?<path>${PATH_TOKEN})`,
        'g',
      );
      const withVerb = new RegExp(`(?<verb>${DOC_VERBS})\\s+(?<path>${PATH_TOKEN})`, 'g');
      const matched = new Set();
      for (const match of line.matchAll(multiVerb)) {
        for (const verb of match.groups.verbs.split('/')) {
          lineRoutes.push({
            verb,
            path: cleanDocPath(match.groups.path),
            verbatim: match.groups.path,
            line: lineNo,
          });
          matched.add(match.index);
        }
      }
      for (const match of line.matchAll(withVerb)) {
        if (matched.has(match.index)) continue;
        lineRoutes.push({
          verb: match.groups.verb,
          path: cleanDocPath(match.groups.path),
          verbatim: match.groups.path,
          line: lineNo,
        });
      }
    }
    // A bare path only counts when the line named no verb for it: a table row or `POST /api/v1/x`
    // documents one method, not every method on that path.
    const stated = new Set(lineRoutes.map((route) => route.path));
    for (const match of line.matchAll(new RegExp('`' + PATH_TOKEN + '`', 'g'))) {
      const path = cleanDocPath(match[1]);
      if (stated.has(path)) continue;
      stated.add(path);
      lineRoutes.push({ verb: null, path, verbatim: match[1], line: lineNo });
    }
    routes.push(...lineRoutes);
  });
  return routes.filter((route) =>
    API_PATH_PREFIXES.some((prefix) => route.path.startsWith(prefix)),
  );
}

export function compareRoutes(apiRoutes, docRoutes) {
  const apiKeys = new Map(apiRoutes.map((route) => [`${route.method} ${route.path}`, route]));
  const apiPaths = new Map(apiRoutes.map((route) => [route.path, route]));
  const docKeys = new Map();
  const bareDocPaths = new Map();
  for (const route of docRoutes) {
    if (route.verb === null) {
      if (!bareDocPaths.has(route.path)) bareDocPaths.set(route.path, route);
      continue;
    }
    const key = `${route.verb} ${route.path}`;
    if (!docKeys.has(key)) docKeys.set(key, route);
  }

  // Three outcomes per api route: fully documented, named without its verb (the prose form), or
  // absent. The middle one is reported but does not fail: the path is documented, the doc just
  // cannot prove the method (and `GET /config` in the conventions paragraph is exactly that).
  const undocumented = [];
  const pathOnly = [];
  for (const [key, route] of apiKeys) {
    if (docKeys.has(key)) continue;
    const bare = bareDocPaths.get(route.path);
    if (bare === undefined) undocumented.push(route);
    else pathOnly.push({ ...route, docLine: bare.line });
  }
  const documentedOnly = [...docKeys.entries()]
    .filter(([key]) => !apiKeys.has(key))
    .map(([, route]) => route);
  return { undocumented, pathOnly, documentedOnly, apiPaths };
}

/** Path literals the web builds. Template substitutions become `:param`, so both sides line up. */
export function extractWebCalls(files) {
  const calls = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const record = (raw, node) => {
      const literal = raw.split('?')[0].split('#')[0];
      if (!API_PATH_PREFIXES.some((prefix) => literal.startsWith(prefix))) return;
      if (/\s/.test(literal)) return;
      calls.push({
        path: normalizeRoute(literal),
        raw,
        file: posix(file),
        line: lineOf(sourceFile, node),
      });
    };
    const visit = (node) => {
      if (ts.isStringLiteralLike(node)) record(node.text, node);
      else if (ts.isTemplateExpression(node)) {
        let raw = node.head.text.replace(/\$\{[^}]*\}/g, ':param');
        for (const span of node.templateSpans) raw += `:param${span.literal.text}`;
        record(raw, node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return calls;
}

export function compareWebCalls(webCalls, apiPaths) {
  const known = new Set(apiPaths.keys());
  const unknown = [];
  const seen = new Set();
  for (const call of webCalls) {
    if (known.has(call.path) || seen.has(`${call.path}\x00${call.file}`)) continue;
    seen.add(`${call.path}\x00${call.file}`);
    unknown.push(call);
  }
  return unknown;
}

// ---------------------------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------------------------
export function analyse({
  root = DEFAULTS.root,
  maxDepth = DEFAULTS.maxDepth,
  contractsFile = DEFAULTS.contractsFile,
} = {}) {
  activeRoot = root;
  const apiFiles = walk(path.join(root, API_SRC), isTsFile);
  const apiRoots = apiFiles.filter((file) => !isTestFile(file));
  const webMirror = walk(path.join(root, WEB_MIRROR_DIR), isTsFile).filter(
    (file) => !isTestFile(file),
  );
  const webFiles = walk(path.join(root, WEB_SRC), isTsFile).filter((file) => !isTestFile(file));

  const apiProgram = buildProgram(apiRoots, { bundler: false });
  const webProgram = buildProgram(webMirror, { bundler: true });

  const api = collectApiTypes(apiProgram);
  const webTypes = collectWebTypes(webProgram);

  const dtoFindings = [];
  const unmapped = [];
  const compared = [];
  const apiCandidates = [...api.byName.values()].filter((entry) => !entry.ambiguous);
  for (const webEntry of webTypes) {
    const key = normalizeTypeName(webEntry.name);
    const apiEntry = api.byName.get(key);
    if (apiEntry === undefined) {
      unmapped.push({
        ...unmappedEntry(webEntry, 'no api DTO with the same name'),
        ...closestTo(webEntry, apiCandidates),
      });
      continue;
    }
    if (apiEntry.ambiguous) {
      unmapped.push(
        unmappedEntry(
          webEntry,
          `ambiguous on the api side (${apiEntry.name} / ${apiEntry.rivalName})`,
        ),
      );
      continue;
    }
    const overlap = fieldOverlap(apiEntry, webEntry);
    if (overlap !== null && overlap.ratio < 0.34) {
      // Same name, unrelated shapes: comparing field by field would emit a dozen findings that
      // describe a rename, not a drift. One line points at both sides and at the type that does
      // look like this side.
      unmapped.push({
        ...unmappedEntry(
          webEntry,
          `same name as api ${apiEntry.name} but only ${overlap.shared}/${overlap.of} fields in common — ` +
            'probably two different shapes, not drift',
        ),
        ...closestTo(
          webEntry,
          apiCandidates.filter((candidate) => candidate.key !== apiEntry.key),
        ),
      });
      compared.push({
        webName: webEntry.name,
        apiName: apiEntry.name,
        file: apiEntry.file,
        overlap: overlap.ratio,
      });
      continue;
    }
    compared.push({ webName: webEntry.name, apiName: apiEntry.name, file: apiEntry.file });
    for (const finding of compareDto(apiEntry, webEntry, { maxDepth })) {
      dtoFindings.push({ ...finding, apiName: apiEntry.name, webName: webEntry.name });
    }
  }
  const nestedNames = new Map();
  for (const pair of compared) {
    const entry = api.byName.get(normalizeTypeName(pair.apiName));
    if (entry !== undefined) nestedTypeNames(entry, 0, nestedNames);
  }
  for (const entry of unmapped) {
    if (entry.closest !== undefined) continue;
    const nestedIn = nestedNames.get(normalizeTypeName(entry.webName));
    if (nestedIn !== undefined) entry.detail += `; compared as a nested member of ${nestedIn}`;
  }

  // One finding per (api field, web field) pair: a type nested in two parents (PlaybackDto inside
  // WatchEpisodeDto and on its own) would otherwise report the same drift twice.
  const unique = new Map();
  for (const finding of dtoFindings) {
    const leaf = finding.path.split('.').pop();
    const key = `${finding.kind}|${side(finding.api)}|${side(finding.web)}|${leaf}|${finding.detail}`;
    if (!unique.has(key)) unique.set(key, finding);
  }
  const uniqueFindings = [...unique.values()];

  const controllerFiles = apiRoots.filter((file) =>
    fs.readFileSync(file, 'utf8').includes('@Controller'),
  );
  const apiRouteScan = extractApiRoutes(controllerFiles, apiProgram);
  const apiRoutes = apiRouteScan.routes;
  const contractsPath = path.join(root, contractsFile);
  const docRoutes = fs.existsSync(contractsPath)
    ? extractDocRoutes(fs.readFileSync(contractsPath, 'utf8'))
    : [];
  const routeComparison = compareRoutes(apiRoutes, docRoutes);
  const webCalls = extractWebCalls(webFiles);
  const webUnknown = compareWebCalls(webCalls, routeComparison.apiPaths);

  return {
    apiTypes: api.dtoTypes.length,
    webTypes: webTypes.length,
    compared,
    unmapped,
    dtoFindings: uniqueFindings,
    apiRoutes,
    docRoutes,
    routes: {
      undocumented: routeComparison.undocumented,
      pathOnly: routeComparison.pathOnly,
      documentedOnly: routeComparison.documentedOnly,
      webUnknown,
      unresolved: apiRouteScan.unresolved,
      apiCount: apiRoutes.length,
      docCount: docRoutes.filter((route) => route.verb !== null).length,
      webCallCount: webCalls.length,
    },
  };
}

function unmappedEntry(webEntry, detail) {
  return { webName: webEntry.name, file: webEntry.file, line: webEntry.line, detail };
}

/** Share of the web type's fields the api type also declares; `null` when either side is not an object. */
function fieldOverlap(apiEntry, webEntry) {
  if (apiEntry.signature.kind !== 'object' || webEntry.signature.kind !== 'object') return null;
  const webFields = [...webEntry.signature.members.keys()];
  const shared = webFields.filter((name) => apiEntry.signature.members.has(name)).length;
  return {
    shared,
    of: webFields.length,
    ratio: webFields.length === 0 ? 0 : shared / webFields.length,
  };
}

/** Named object types reachable from `entry`, mapped to the type that declares them. */
function nestedTypeNames(entry, depth, into) {
  if (depth > 3 || entry.signature.kind !== 'object') return into;
  for (const member of entry.signature.members.values()) {
    if (member.signature.kind !== 'object') continue;
    const name = member.signature.text;
    if (name && name !== 'object literal' && !into.has(normalizeTypeName(name))) {
      into.set(normalizeTypeName(name), entry.name);
    }
    nestedTypeNames({ name, signature: member.signature }, depth + 1, into);
  }
  return into;
}

/**
 * Best field-overlap candidate for a web mirror with no same-named api type. This never compares
 * the two (a rename is a guess); it only points a reader at the type that looks like the other
 * side, which is how `SeriesDetailDTO` finds `SeriesWithEpisodesDto` and
 * `QueueHistoryTorrentDTO` finds the chain item it actually mirrors.
 */
function closestTo(webEntry, candidates) {
  const webFields = new Set(
    webEntry.signature.kind === 'object' ? [...webEntry.signature.members.keys()] : [],
  );
  if (webFields.size === 0) return {};
  let best = null;
  for (const candidate of candidates) {
    if (candidate.signature.kind !== 'object' || candidate.name === webEntry.name) continue;
    const shared = [...candidate.signature.members.keys()].filter((name) =>
      webFields.has(name),
    ).length;
    if (shared < 3) continue;
    const ratio = shared / webFields.size;
    if (best === null || ratio > best.ratio) best = { candidate, shared, ratio };
  }
  if (best === null || best.ratio < 0.6) return {};
  return {
    closest: {
      apiName: best.candidate.name,
      file: best.candidate.file,
      line: best.candidate.line,
      shared: best.shared,
      of: webFields.size,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Baseline ratchet
// ---------------------------------------------------------------------------------------------
/**
 * The identity of a finding: kind + subject, never `file:line`. A DTO finding names
 * `Type.field`; a route finding names the verb and path. Moving the declaration down a file,
 * rewording the detail or re-sorting the report must not make a known divergence look new — the
 * ratchet is about the contract, not about where it is written.
 */
export function findingKey(finding) {
  if (finding.typeName !== undefined) return `${finding.typeName}.${finding.path}:${finding.kind}`;
  if (finding.method !== undefined) return `${finding.method} ${finding.path}:${finding.kind}`;
  if (finding.verb !== undefined) return `${finding.verb} ${finding.path}:${finding.kind}`;
  return `${finding.path ?? finding.base ?? finding.file}:${finding.kind}`;
}

/**
 * Exactly the findings `--strict` judges, with their stable id. Blind spots (`unresolved`, a web
 * mirror with no api counterpart) and non-breaks (`field-missing-optional`, `path-without-verb`)
 * stay in the report but out of the ratchet: recording them would launder a question into a pass.
 */
export function failingFindings(result) {
  const entries = [];
  for (const finding of result.dtoFindings) {
    if (NON_FAILING.has(finding.kind)) continue;
    entries.push({ id: findingKey(finding), finding });
  }
  for (const finding of result.routes.undocumented)
    entries.push({ id: findingKey({ ...finding, kind: 'undocumented' }), finding });
  for (const finding of result.routes.documentedOnly)
    entries.push({ id: findingKey({ ...finding, kind: 'documented-only' }), finding });
  for (const finding of result.routes.webUnknown)
    entries.push({ id: findingKey({ ...finding, kind: 'web-path-unknown' }), finding });
  for (const finding of result.routes.unresolved)
    entries.push({ id: findingKey({ ...finding, kind: 'route-unresolved' }), finding });
  return entries;
}

export const BASELINE_VERSION = 1;
const BASELINE_NOTE =
  'Known contract drift, read by scripts/contract-drift.mjs (gate step `contracts`). Shrink-only: ' +
  '`node scripts/contract-drift.mjs --update` drops findings that no longer exist and refuses to ' +
  'record one that was not already here.';

const countOf = (entry) => (typeof entry === 'number' ? entry : (entry?.count ?? 0));

/** Read `contracts-drift-baseline.json` from `options.root`; `null` when the file is not there. */
export function loadBaseline(options = DEFAULTS) {
  const file = path.join(
    options.root ?? DEFAULTS.root,
    options.baselineFile ?? DEFAULTS.baselineFile,
  );
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${options.baselineFile} is not valid JSON: ${error.message}`);
  }
  return {
    findings: Object.fromEntries(
      Object.entries(parsed.findings ?? {}).map(([id, entry]) => [id, { count: countOf(entry) }]),
    ),
    file,
  };
}

/**
 * Measured ids against the baseline, as multisets. A known id that shows up one more time than
 * the baseline recorded is new drift: the baseline promises the count, not the name.
 */
export function compareWithBaseline(measured, baseline) {
  const parsed = typeof baseline === 'string' ? JSON.parse(baseline) : baseline;
  const recorded = new Map(
    Object.entries(parsed?.findings ?? {}).map(([id, entry]) => [id, countOf(entry)]),
  );
  const counts = new Map();
  for (const id of measured) counts.set(id, (counts.get(id) ?? 0) + 1);
  const added = [];
  for (const [id, count] of counts) {
    const known = recorded.get(id) ?? 0;
    if (count > known) added.push({ id, measured: count, recorded: known });
  }
  const removed = [...recorded.keys()].filter((id) => !counts.has(id)).sort();
  const known = [...counts.entries()].reduce(
    (total, [id, count]) => total + Math.min(count, recorded.get(id) ?? 0),
    0,
  );
  return { added, removed, known, counts };
}

/** Deterministic baseline text: ids sorted, one `{ count }` per id, trailing newline. */
export function serialiseBaseline(findings) {
  const entries = Object.entries(findings ?? {})
    .map(([id, entry]) => [id, countOf(entry)])
    .filter(([, count]) => count > 0)
    .sort(([left], [right]) => left.localeCompare(right));
  const body = Object.fromEntries(entries.map(([id, count]) => [id, { count }]));
  return `${JSON.stringify({ note: BASELINE_NOTE, version: BASELINE_VERSION, findings: body }, null, 2)}\n`;
}

function ratchetOf(options, measured) {
  const baseline = loadBaseline(options);
  const comparison = compareWithBaseline(
    measured.map((entry) => entry.id),
    baseline,
  );
  return { baseline, ...comparison };
}

function printRatchet(ratchet, options) {
  console.log('');
  if (ratchet.baseline === null) {
    console.log(
      `baseline — none found (${options.baselineFile} is missing, so every finding below counts as new)`,
    );
  } else {
    console.log(
      `baseline — ${ratchet.known} known finding(s) in ${options.baselineFile}, ${ratchet.added.length} new`,
    );
  }
  const widths = Math.max(0, ...ratchet.added.map((entry) => entry.id.length));
  for (const entry of ratchet.added) {
    console.log(
      `  new        ${entry.id.padEnd(widths)}  — ${entry.measured} instance(s), baseline knows ${entry.recorded}`,
    );
  }
  if (ratchet.removed.length > 0) {
    console.log(
      `  fixed      ${ratchet.removed.join(', ')}  — --update removes ${ratchet.removed.length} entry(ies)`,
    );
  }
}

function updateBaseline(options, measured) {
  const ratchet = ratchetOf(options, measured);
  if (ratchet.added.length > 0) {
    console.log(
      `contract-drift: refusing to update ${options.baselineFile} — it would record ` +
        `${ratchet.added.length} finding(s) that were not there`,
    );
    for (const entry of ratchet.added) {
      console.log(
        `  would add  ${entry.id}  — ${entry.measured} instance(s), baseline knows ${entry.recorded}`,
      );
    }
    console.log(
      "  the baseline is a ratchet: fix the drift, or make it a person's decision in a reviewed " +
        'edit. This command only removes.',
    );
    process.exit(1);
  }
  const next = Object.fromEntries(ratchet.counts);
  fs.writeFileSync(path.join(options.root, options.baselineFile), serialiseBaseline(next));
  for (const id of ratchet.removed) console.log(`  dropped  ${id}  — fixed`);
  console.log(
    `contract-drift: ${options.baselineFile} — ${Object.keys(next).length} finding(s) recorded, ` +
      `${ratchet.removed.length} removed`,
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------
const FINDING_ORDER = [
  'field-missing',
  'field-missing-optional',
  'field-extra',
  'optionality',
  'nullability',
  'type',
  'unresolved',
];

/** `unresolved` is a blind spot, not a proven difference; `field-missing-optional` cannot break a consumer. */
const NON_FAILING = new Set(['unresolved', 'field-missing-optional']);

export function summarise(result) {
  const dtoByKind = Object.fromEntries(FINDING_ORDER.map((kind) => [kind, 0]));
  let nested = 0;
  for (const finding of result.dtoFindings) {
    dtoByKind[finding.kind] = (dtoByKind[finding.kind] ?? 0) + 1;
    if (finding.path.includes('.')) nested += 1;
  }
  const drifting = new Set(
    result.dtoFindings
      .filter((finding) => !NON_FAILING.has(finding.kind))
      .map((finding) => finding.typeName),
  );
  const drift = result.dtoFindings.filter((finding) => !NON_FAILING.has(finding.kind));
  const routeFindings =
    result.routes.undocumented.length +
    result.routes.documentedOnly.length +
    result.routes.webUnknown.length +
    result.routes.unresolved.length;
  return {
    dto: {
      typesCompared: result.compared.length,
      typesWithFindings: drifting.size,
      findings: result.dtoFindings.length,
      drift: drift.length,
      nested,
      byKind: dtoByKind,
      unmapped: result.unmapped.length,
    },
    routes: {
      apiRoutes: result.routes.apiCount,
      documented: result.routes.docCount,
      undocumented: result.routes.undocumented.length,
      pathOnly: result.routes.pathOnly.length,
      documentedOnly: result.routes.documentedOnly.length,
      webCalls: result.routes.webCallCount,
      webUnknown: result.routes.webUnknown.length,
      unresolved: result.routes.unresolved.length,
      findings: routeFindings,
    },
    failsStrict: drift.length > 0 || routeFindings > 0,
  };
}

const side = (location) => `${location.file}:${location.line}`;

function printDtoFindings(findings) {
  if (findings.length === 0) {
    console.log('  none');
    return;
  }
  const sorted = [...findings].sort(
    (left, right) =>
      left.typeName.localeCompare(right.typeName) ||
      left.path.localeCompare(right.path) ||
      FINDING_ORDER.indexOf(left.kind) - FINDING_ORDER.indexOf(right.kind),
  );
  const width = Math.max(...sorted.map((finding) => finding.kind.length));
  for (const finding of sorted) {
    console.log(
      `  ${finding.kind.padEnd(width)}  ${finding.typeName}.${finding.path}  api ${side(finding.api)}  ` +
        `web ${side(finding.web)}  — ${finding.detail}`,
    );
  }
}

function printReport(result, options, ratchet = null) {
  const summary = summarise(result);
  console.log(
    `contract-drift: ${options.strict ? 'strict' : 'report'} mode — ${result.apiTypes} api DTO types, ` +
      `${result.webTypes} web mirror types, ${result.apiRoutes.length} api routes, ` +
      `${result.routes.webCallCount} web call sites`,
  );

  console.log('');
  console.log(
    `dto drift — ${summary.dto.findings} finding(s) across ${summary.dto.typesWithFindings} of ` +
      `${summary.dto.typesCompared} compared type(s), ${summary.dto.nested} nested`,
  );
  printDtoFindings(result.dtoFindings);

  console.log('');
  console.log(
    `routes — ${summary.routes.apiRoutes} declared in the api, ${summary.routes.documented} documented`,
  );
  if (summary.routes.findings === 0) {
    console.log('  api, docs and web call sites agree');
  }
  for (const route of result.routes.undocumented) {
    console.log(
      `  undocumented     ${route.method} ${route.path}  api ${side(route)}  — not named in ${options.contractsFile}`,
    );
  }
  for (const route of result.routes.documentedOnly) {
    console.log(
      `  documented-only  ${route.verb} ${route.path}  docs ${options.contractsFile}:${route.line}  — no such api route`,
    );
  }
  for (const call of result.routes.webUnknown) {
    console.log(
      `  web-path-unknown ${call.path}  web ${side(call)}  — the api declares no such path`,
    );
  }
  for (const route of result.routes.pathOnly) {
    console.log(
      `  documented-path  ${route.method} ${route.path}  docs ${options.contractsFile}:${route.docLine}  — ` +
        'the path is named, the verb is not',
    );
  }
  for (const controller of result.routes.unresolved) {
    console.log(
      `  route-unresolved ${controller.base}  api ${side(controller)}  — ${controller.detail}`,
    );
  }

  const unmapped = result.unmapped;
  console.log('');
  console.log(
    `unresolved — ${unmapped.length + (summary.dto.byKind.unresolved ?? 0)} blind spot(s)`,
  );
  for (const entry of unmapped) {
    const closest =
      entry.closest === undefined
        ? ''
        : `  closest ${entry.closest.apiName} ${entry.closest.file}:${entry.closest.line} ` +
          `(${entry.closest.shared}/${entry.closest.of} fields)`;
    console.log(
      `  no-api-type      ${entry.webName}  web ${entry.file}:${entry.line}  — ${entry.detail}${closest}`,
    );
  }
  for (const finding of result.dtoFindings.filter((entry) => entry.kind === 'unresolved')) {
    console.log(
      `  type-unresolved  ${finding.typeName}.${finding.path}  api ${side(finding.api)}  ` +
        `web ${side(finding.web)}  — ${finding.detail}`,
    );
  }

  console.log('');
  console.log(
    `summary: dto ${summary.dto.findings} (missing ${summary.dto.byKind['field-missing']}, ` +
      `missing-optional ${summary.dto.byKind['field-missing-optional']}, ` +
      `extra ${summary.dto.byKind['field-extra']}, optionality ${summary.dto.byKind.optionality}, ` +
      `nullability ${summary.dto.byKind.nullability}, type ${summary.dto.byKind.type}, ` +
      `unresolved ${summary.dto.byKind.unresolved}); routes ${summary.routes.findings} ` +
      `(undocumented ${summary.routes.undocumented}, documented-only ${summary.routes.documentedOnly}, ` +
      `web-unknown ${summary.routes.webUnknown}, unresolved ${summary.routes.unresolved}, ` +
      `path-without-verb ${summary.routes.pathOnly}); ` +
      `${unmapped.length} web mirror(s) without an api counterpart`,
  );
  console.log(
    `  depth ${options.maxDepth} nested level(s); missing-optional and unresolved never fail --strict ` +
      '(see docs/contract-drift.md for what this meter cannot see)',
  );
  if (ratchet !== null) {
    printRatchet(ratchet, options);
    console.log('');
    if (ratchet.added.length > 0) {
      console.log(
        `  verdict: ${ratchet.added.length} finding(s) absent from ${options.baselineFile} — exiting 1`,
      );
    } else if (summary.dto.findings + summary.routes.findings === 0) {
      console.log('  verdict: no drift found on the comparable surface');
    } else {
      console.log(`  verdict: no new drift — every finding is recorded in ${options.baselineFile}`);
    }
    return;
  }
  console.log(
    summary.failsStrict
      ? options.strict
        ? '  verdict: drift present — exiting 1'
        : '  verdict: drift present — --strict would exit 1'
      : '  verdict: no drift found on the comparable surface',
  );
}

function printJson(result, options, ratchet = null) {
  const summary = summarise(result);
  process.stdout.write(
    `${JSON.stringify(
      {
        mode: options.strict ? 'strict' : 'report',
        maxDepth: options.maxDepth,
        contracts: options.contractsFile,
        ...(ratchet === null
          ? {}
          : {
              baseline: options.baselineFile,
              ratchet: {
                known: ratchet.known,
                added: ratchet.added,
                removed: ratchet.removed,
                present: ratchet.baseline !== null,
              },
            }),
        summary: {
          dto: {
            ...summary.dto,
            typesDeclaredByApi: result.apiTypes,
            mirrorsDeclaredByWeb: result.webTypes,
          },
          routes: summary.routes,
          failsStrict: summary.failsStrict,
        },
        dtoDrift: result.dtoFindings,
        routes: {
          undocumented: result.routes.undocumented,
          pathOnly: result.routes.pathOnly,
          documentedOnly: result.routes.documentedOnly,
          webUnknown: result.routes.webUnknown,
          unresolvedControllers: result.routes.unresolved,
        },
        unresolved: {
          webTypesWithoutApi: result.unmapped,
          typeFindings: result.dtoFindings.filter((finding) => finding.kind === 'unresolved'),
        },
        compared: result.compared,
      },
      null,
      2,
    )}\n`,
  );
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`contract-drift: ${error.message}`);
    console.error(USAGE);
    process.exit(2);
  }
  if (parsed.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const { options } = parsed;
  const result = analyse(options);
  const measured = failingFindings(result);
  if (options.update) updateBaseline(options, measured);

  let ratchet = null;
  if (options.strict) {
    try {
      ratchet = ratchetOf(options, measured);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      console.error(`contract-drift: ${error.message}`);
      process.exit(1);
    }
  }

  if (options.json) printJson(result, options, ratchet);
  else printReport(result, options, ratchet);
  process.exit(options.strict && ratchet.added.length > 0 ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
