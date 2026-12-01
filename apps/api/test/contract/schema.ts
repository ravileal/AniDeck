/**
 * The JSON Schema subset the hub contracts are written in, validated by hand.
 *
 * The repo has no schema validator (`ajv` is not a dependency, and the task that added these
 * contracts could not add one), so this module implements exactly the keywords the files under
 * `contracts/hub/` use — nothing more. That is deliberate: a contract file that reaches for an
 * unimplemented keyword throws (`unsupported keyword`) instead of passing silently, so the subset
 * cannot quietly grow past the checker.
 *
 * Supported: `$ref` into `#/$defs/*` of the same document, `type` (one name or a list),
 * `const`, `enum`, `required`, `properties`, `additionalProperties` (boolean), `items`,
 * `minItems`/`maxItems`, `minLength`/`maxLength`, `pattern`, `minimum`/`maximum`,
 * `allOf`/`anyOf`/`oneOf`/`not`, and boolean schemas (`true`/`false`). Anything else is an error.
 *
 * `validate` answers every violation it finds, as `"$.a[0].b: expected string, got number"`, so a
 * failing assertion names the field instead of printing two blobs.
 */

type Schema = unknown;

export interface Issue {
  readonly path: string;
  readonly message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SUPPORTED = new Set([
  '$schema',
  '$id',
  'title',
  'description',
  'type',
  'const',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  '$ref',
  '$defs',
]);

/** JSON's own type name for a value, with `integer` split out of `number`. */
const typeOf = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  if (isRecord(value)) return 'object';
  return typeof value;
};

const matchesType = (expected: string, value: unknown): boolean => {
  const actual = typeOf(value);
  if (expected === actual) return true;
  // An integer is a number; a number with a fraction is not an integer.
  return expected === 'number' && actual === 'integer';
};

/** `#/$defs/x` inside the same document; anything else is unsupported on purpose. */
const resolveRef = (ref: string, root: Schema): Schema => {
  const prefix = '#/$defs/';
  if (!ref.startsWith(prefix)) throw new Error(`unsupported $ref: ${ref}`);
  const name = ref.slice(prefix.length);
  if (!isRecord(root) || !isRecord(root['$defs'])) throw new Error(`$ref with no $defs: ${ref}`);
  const target = root['$defs'][name];
  if (target === undefined) throw new Error(`$ref to a missing definition: ${ref}`);
  return target;
};

const join = (path: string, key: string | number): string =>
  typeof key === 'number' ? `${path}[${key}]` : `${path}.${key}`;

const checkKeywords = (schema: Record<string, unknown>): void => {
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED.has(keyword)) throw new Error(`unsupported schema keyword: ${keyword}`);
  }
};

/** Every violation of `schema` by `value`; `root` is the document `$ref` resolves against. */
export const validate = (schema: Schema, value: unknown, root: Schema = schema): Issue[] => {
  if (schema === true) return [];
  if (schema === false) return [{ path: '$', message: 'no value is allowed here' }];
  if (!isRecord(schema)) throw new Error('schema must be an object or a boolean');
  checkKeywords(schema);

  if (typeof schema['$ref'] === 'string') {
    return validate(resolveRef(schema['$ref'], root), value, root);
  }

  const issues: Issue[] = [];
  const at = (message: string): void => {
    issues.push({ path: '$', message });
  };

  const expected = schema['type'];
  if (typeof expected === 'string' && !matchesType(expected, value)) {
    at(`expected ${expected}, got ${typeOf(value)}`);
    return issues;
  }
  if (Array.isArray(expected) && !expected.some((name) => matchesType(String(name), value))) {
    at(`expected ${expected.join(' or ')}, got ${typeOf(value)}`);
    return issues;
  }

  if ('const' in schema && JSON.stringify(schema['const']) !== JSON.stringify(value)) {
    at(`expected the constant ${JSON.stringify(schema['const'])}, got ${JSON.stringify(value)}`);
  }
  if (Array.isArray(schema['enum'])) {
    const allowed = schema['enum'].map((entry) => JSON.stringify(entry));
    if (!allowed.includes(JSON.stringify(value))) {
      at(`expected one of ${allowed.join(', ')}, got ${JSON.stringify(value)}`);
    }
  }

  if (isRecord(value)) issues.push(...objectIssues(schema, value, root));
  if (Array.isArray(value)) issues.push(...arrayIssues(schema, value, root));
  if (typeof value === 'string') issues.push(...stringIssues(schema, value));
  if (typeof value === 'number') issues.push(...numberIssues(schema, value));
  issues.push(...combinationIssues(schema, value, root));
  return issues;
};

/** `required`, `properties`, `additionalProperties`; unknown properties are legal by default. */
const objectIssues = (
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
  root: Schema,
): Issue[] => {
  const issues: Issue[] = [];
  const required = schema['required'];
  if (Array.isArray(required)) {
    for (const key of required.map(String)) {
      if (!(key in value))
        issues.push({ path: join('$', key), message: 'required field is missing' });
    }
  }

  const properties = isRecord(schema['properties']) ? schema['properties'] : {};
  for (const [key, subschema] of Object.entries(properties)) {
    if (!(key in value)) continue;
    issues.push(
      ...validate(subschema, value[key], root).map((issue) => ({
        path: join(join('$', key), issue.path.replace(/^\$\.?/, '')),
        message: issue.message,
      })),
    );
  }

  if (schema['additionalProperties'] === false) {
    for (const key of Object.keys(value)) {
      if (!(key in properties)) {
        issues.push({ path: join('$', key), message: 'field is not in the schema' });
      }
    }
  }
  return issues;
};

const arrayIssues = (schema: Record<string, unknown>, value: unknown[], root: Schema): Issue[] => {
  const issues: Issue[] = [];
  const min = schema['minItems'];
  const max = schema['maxItems'];
  if (typeof min === 'number' && value.length < min) {
    issues.push({ path: '$', message: `expected at least ${min} items, got ${value.length}` });
  }
  if (typeof max === 'number' && value.length > max) {
    issues.push({ path: '$', message: `expected at most ${max} items, got ${value.length}` });
  }
  if (schema['items'] !== undefined) {
    value.forEach((entry, index) => {
      issues.push(
        ...validate(schema['items'], entry, root).map((issue) => ({
          path: join(join('$', index), issue.path.replace(/^\$\.?/, '')),
          message: issue.message,
        })),
      );
    });
  }
  return issues;
};

const stringIssues = (schema: Record<string, unknown>, value: string): Issue[] => {
  const issues: Issue[] = [];
  const min = schema['minLength'];
  const max = schema['maxLength'];
  if (typeof min === 'number' && value.length < min) {
    issues.push({ path: '$', message: `expected at least ${min} chars, got ${value.length}` });
  }
  if (typeof max === 'number' && value.length > max) {
    issues.push({ path: '$', message: `expected at most ${max} chars, got ${value.length}` });
  }
  if (typeof schema['pattern'] === 'string' && !new RegExp(schema['pattern']).test(value)) {
    issues.push({
      path: '$',
      message: `${JSON.stringify(value)} does not match ${schema['pattern']}`,
    });
  }
  return issues;
};

const numberIssues = (schema: Record<string, unknown>, value: number): Issue[] => {
  const issues: Issue[] = [];
  const min = schema['minimum'];
  const max = schema['maximum'];
  if (typeof min === 'number' && value < min) {
    issues.push({ path: '$', message: `expected >= ${min}, got ${value}` });
  }
  if (typeof max === 'number' && value > max) {
    issues.push({ path: '$', message: `expected <= ${max}, got ${value}` });
  }
  return issues;
};

const combinationIssues = (
  schema: Record<string, unknown>,
  value: unknown,
  root: Schema,
): Issue[] => {
  const issues: Issue[] = [];
  if (Array.isArray(schema['allOf'])) {
    for (const subschema of schema['allOf']) issues.push(...validate(subschema, value, root));
  }
  if (Array.isArray(schema['anyOf'])) {
    const branches = schema['anyOf'].map((subschema) => validate(subschema, value, root));
    if (branches.every((branch) => branch.length > 0)) {
      issues.push({
        path: '$',
        message: `matches none of ${branches.length} alternatives: ${branches
          .map((branch) => branch[0]?.message ?? '?')
          .join(' | ')}`,
      });
    }
  }
  if (Array.isArray(schema['oneOf'])) {
    const failed = schema['oneOf'].filter(
      (subschema) => validate(subschema, value, root).length > 0,
    );
    const matched = schema['oneOf'].length - failed.length;
    if (matched !== 1) {
      issues.push({
        path: '$',
        message: `expected exactly one alternative to match, ${matched} did`,
      });
    }
  }
  if (schema['not'] !== undefined && validate(schema['not'], value, root).length === 0) {
    issues.push({ path: '$', message: 'value matches a schema it must not match' });
  }
  return issues;
};

/** Validates or throws with every issue on its own line: the shape a test wants. */
export const assertValid = (schema: Schema, value: unknown, what: string): void => {
  const issues = validate(schema, value);
  if (issues.length === 0) return;
  const detail = issues.map((issue) => `  ${issue.path}: ${issue.message}`).join('\n');
  throw new Error(`${what} does not honour its contract:\n${detail}`);
};

/** The same check as a boolean, for `expect(valid).toBe(true)`-style assertions. */
export const isValid = (schema: Schema, value: unknown): boolean =>
  validate(schema, value).length === 0;
