/**
 * Assembling an object from a table of readers, with the table as the only place a field's rule
 * lives.
 *
 * The obvious way — `Object.fromEntries` over the rows — answers an index-signature record, so the
 * assembled object had to be forced back to its interface with a double cast: a lie nothing can
 * check, and the one place a missing field would go unnoticed. TypeScript cannot count a loop, so
 * it cannot know the object carries every key; these helpers therefore *prove* it at runtime and
 * hand the compiler a type predicate (a check) instead of an assertion (a promise).
 */

/** The table's own keys, in declaration order, so the assembled object reads like the table. */
const keysOf = <T>(table: { readonly [K in keyof T]: unknown }): (keyof T)[] =>
  Object.keys(table) as (keyof T)[];

/** Every key answered: `undefined` is the one thing a row may not return. */
const isWhole = <T>(
  table: { readonly [K in keyof T]: unknown },
  value: { readonly [K in keyof T]?: unknown },
): value is T => keysOf(table).every((key) => value[key] !== undefined);

/**
 * One row read per key: the result is typed by the rows themselves, and a table that skips a key of
 * its own interface fails here instead of handing out a half-filled object.
 */
export const readTable = <T, A extends readonly unknown[]>(
  table: { readonly [K in keyof T]: (...args: A) => T[K] },
  ...args: A
): T => {
  const read: Partial<T> = {};
  for (const key of keysOf(table)) read[key] = table[key](...args);
  if (!isWhole(table, read)) throw new Error('field table did not fill every key');
  return read;
};

/**
 * A table row whose leaf may answer `null`: the reader, then whether an object missing that leaf is
 * no object at all — the flag mirrors the contract field that cannot be `null`.
 */
export type TableRow<T, K extends keyof T, A extends readonly unknown[]> = readonly [
  (...args: A) => T[K] | null,
  null extends T[K] ? boolean : true,
];

/** `readTable` for those rows: a required row that answered `null` answers `null` for the object. */
export const readRequiredTable = <T, A extends readonly unknown[]>(
  table: { readonly [K in keyof T]: TableRow<T, K, A> },
  ...args: A
): T | null => {
  const leaves: { [K in keyof T]?: T[keyof T] | null } = {};
  for (const key of keysOf(table)) leaves[key] = table[key][0](...args);
  const answered = keysOf(table).every((key) => !table[key][1] || leaves[key] !== null);
  return answered && isWhole(table, leaves) ? leaves : null;
};
