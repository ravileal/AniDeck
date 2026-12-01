/**
 * Reading the api's source as data, for the contract specs.
 *
 * `AppTopic` is a type, so it does not exist at runtime, and the payload interfaces are erased —
 * but the topology spec has to compare both against `infra/sandbox/events.json`. The TypeScript
 * parser (`typescript` is already a dev dependency) is used here to read the declarations
 * verbatim: a union of string literals, an interface's property names, a controller's route. No
 * regex over TypeScript where the AST has the answer, except for the `as AppTopic` casts, whose
 * only stable shape is the literal.
 *
 * Everything takes a repo-relative path, so a spec reads like the file it is about.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** Repo root, found by walking up from this file until `pnpm-workspace.yaml` appears. */
export const repoRoot = (): string => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try {
      if (statSync(join(dir, 'pnpm-workspace.yaml')).isFile()) return dir;
    } catch {
      // Keep walking: the root is above this directory.
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('could not find the repo root (pnpm-workspace.yaml)');
    dir = parent;
  }
};

/** Absolute path of a repo-relative path. */
export const fromRoot = (relative: string): string => join(repoRoot(), relative);

/** Text of a repo-relative file. */
export const readText = (relative: string): string => readFileSync(fromRoot(relative), 'utf8');

/** Parsed JSON of a repo-relative file. */
export const readJson = <T>(relative: string): T => JSON.parse(readText(relative)) as T;

const sourceFile = (relative: string): ts.SourceFile =>
  ts.createSourceFile(fromRoot(relative), readText(relative), ts.ScriptTarget.Latest, true);

/** Every `.ts` under `apps/api/src` (specs excluded), as repo-relative paths. */
const apiSources = (): string[] => {
  const files: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(fromRoot(relative), { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) files.push(child);
    }
  };
  walk('apps/api/src');
  return files.sort();
};

/** One property of an interface, as it is declared. */
export interface DeclaredField {
  /** Wire name; a computed key (`narrow_to_episodes`) is resolved through its constant. */
  readonly name: string;
  readonly optional: boolean;
  readonly typeText: string;
}

const unwrap = (node: ts.Node): ts.Node => {
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return unwrap(node.expression);
  return node;
};

/** The string a `const` initializer produces, when it is a literal or a template of literals. */
const constantText = (node: ts.Node, scope: ts.SourceFile): string | null => {
  const unwrapped = unwrap(node);
  if (ts.isStringLiteral(unwrapped)) return unwrapped.text;
  if (ts.isIdentifier(unwrapped)) {
    const declaration = findConst(scope, unwrapped.text);
    return declaration === null ? null : constantText(declaration, scope);
  }
  if (ts.isTemplateExpression(unwrapped)) {
    let text = unwrapped.head.text;
    for (const span of unwrapped.templateSpans) {
      const part = constantText(span.expression, scope);
      if (part === null) return null;
      text += part + span.literal.text;
    }
    return text;
  }
  return null;
};

const findConst = (scope: ts.SourceFile, name: string): ts.Node | null => {
  let found: ts.Node | null = null;
  const visit = (node: ts.Node): void => {
    if (found !== null) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer !== undefined
    ) {
      found = node.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return found;
};

const nameOf = (name: ts.PropertyName, scope: ts.SourceFile): string => {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    const text = constantText(name.expression, scope);
    if (text === null) throw new Error(`could not resolve the computed key ${name.getText(scope)}`);
    return text;
  }
  throw new Error(`unsupported property name ${name.getText(scope)}`);
};

/** The fields an interface in a repo-relative file declares, in declaration order. */
export const interfaceFields = (relative: string, interfaceName: string): DeclaredField[] => {
  const scope = sourceFile(relative);
  let answer: DeclaredField[] | null = null;

  const visit = (node: ts.Node): void => {
    if (answer !== null) return;
    if (ts.isInterfaceDeclaration(node) && node.name.text === interfaceName) {
      answer = node.members.flatMap((member) => {
        if (!ts.isPropertySignature(member)) return [];
        return [
          {
            name: nameOf(member.name, scope),
            optional: member.questionToken !== undefined,
            typeText: member.type?.getText(scope) ?? 'unknown',
          },
        ];
      });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);

  if (answer === null) throw new Error(`interface ${interfaceName} not found in ${relative}`);
  return answer;
};

/** Member names of the `AppTopic` string-literal union in the pinned event-hub package. */
export const appTopics = (): string[] => {
  const relative = 'packages/event-hub/src/types.ts';
  const scope = sourceFile(relative);
  let topics: string[] | null = null;

  const visit = (node: ts.Node): void => {
    if (topics !== null) return;
    if (ts.isTypeAliasDeclaration(node) && node.name.text === 'AppTopic') {
      const union = ts.isUnionTypeNode(node.type) ? node.type.types : [node.type];
      topics = union.flatMap((entry) =>
        ts.isLiteralTypeNode(entry) && ts.isStringLiteral(entry.literal)
          ? [entry.literal.text]
          : [],
      );
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);

  if (topics === null) throw new Error('AppTopic union not found');
  return topics;
};

/**
 * Topics the api names with an `as AppTopic` cast.
 *
 * `AppTopic` is frozen at the version the package pins, so the three topics added after it are
 * asserted at their use site. The cast is the api's own statement that it handles the topic, which
 * is exactly what the topology spec needs.
 */
export const topicCasts = (): string[] => {
  const pattern = /['"]([a-z][a-z0-9._-]*)['"]\s+as\s+AppTopic/g;
  const found = new Set<string>();
  for (const relative of apiSources()) {
    for (const match of readText(relative).matchAll(pattern)) {
      if (match[1] !== undefined) found.add(match[1]);
    }
  }
  return [...found].sort();
};

/** One `@Controller` of the api, and whether the class answers a POST (directly or inherited). */
export interface ControllerRoute {
  readonly file: string;
  readonly path: string;
  readonly posts: boolean;
}

/** Every `@Controller('...')` under `apps/api/src`. */
export const controllerRoutes = (): ControllerRoute[] => {
  const routes: ControllerRoute[] = [];
  for (const relative of apiSources()) {
    const text = readText(relative);
    const path = /@Controller\(\s*['"]([^'"]+)['"]\s*\)/.exec(text)?.[1];
    if (path === undefined) continue;
    routes.push({
      file: relative,
      path: path.replace(/^\/+/, ''),
      posts: /@Post\(/.test(text) || /extends\s+SubscriberController/.test(text),
    });
  }
  return routes.sort((left, right) => left.path.localeCompare(right.path));
};

/** True when `path` is a file this module can read — used by specs to assert a fixture exists. */
export const exists = (relative: string): boolean => {
  try {
    return statSync(resolve(fromRoot(relative))).isFile();
  } catch {
    return false;
  }
};
