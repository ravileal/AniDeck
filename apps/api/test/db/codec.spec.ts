import { describe, expect, it } from 'vitest';
import {
  extractInsertedId,
  fromBooleanFlag,
  isUniqueViolation,
  nowIso,
  parseNullableQueueState,
  parseNumberArray,
  parseObject,
  parseQueueState,
  parseStringArray,
  parseVerdict,
  readCount,
  toBooleanFlag,
  toJsonText,
  toObjectJson,
  toStringArrayJson,
} from '../../src/db/codec.js';
import { InvalidQueueStateError } from '../../src/db/errors.js';
import {
  ACTIVE_QUEUE_STATES,
  QUEUE_STATES,
  RELEASE_VERDICTS,
  TERMINAL_QUEUE_STATES,
  isActiveQueueState,
  isQueueState,
  isReleaseVerdict,
} from '../../src/db/types.js';

describe('codec: JSON columns', () => {
  it('parses string arrays and tolerates junk', () => {
    expect(parseStringArray('["a","b"]')).toEqual(['a', 'b']);
    expect(parseStringArray('["a",1,null]')).toEqual(['a']);
    expect(parseStringArray('{"not":"an array"}')).toEqual([]);
    expect(parseStringArray('not json')).toEqual([]);
    expect(parseStringArray('')).toEqual([]);
    expect(parseStringArray(undefined)).toEqual([]);
    expect(parseStringArray(42)).toEqual([]);
  });

  it('parses objects and tolerates junk', () => {
    expect(parseObject('{"quality":"1080p"}')).toEqual({ quality: '1080p' });
    expect(parseObject('[1,2]')).toEqual({});
    expect(parseObject('"string"')).toEqual({});
    expect(parseObject('nope')).toEqual({});
    expect(parseObject('')).toEqual({});
    expect(parseObject(null)).toEqual({});
  });

  it('parses number arrays and tolerates junk', () => {
    expect(parseNumberArray('[1,2,3]')).toEqual([1, 2, 3]);
    expect(parseNumberArray('[1,"2"]')).toEqual([1]);
    expect(parseNumberArray('{"a":1}')).toEqual([]);
    expect(parseNumberArray('nope')).toEqual([]);
    expect(parseNumberArray('')).toEqual([]);
    expect(parseNumberArray(undefined)).toEqual([]);
  });

  it('encodes defaults for absent values', () => {
    expect(toJsonText(undefined)).toBe('null');
    expect(toJsonText({ a: 1 })).toBe('{"a":1}');
    expect(toStringArrayJson(undefined)).toBe('[]');
    expect(toStringArrayJson(['x'])).toBe('["x"]');
    expect(toObjectJson(undefined)).toBe('{}');
    expect(toObjectJson({ a: 1 })).toBe('{"a":1}');
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe('codec: enums and flags', () => {
  it('validates queue states', () => {
    for (const state of QUEUE_STATES) expect(isQueueState(state)).toBe(true);
    expect(isQueueState('downloaded')).toBe(false);
    expect(isQueueState(undefined)).toBe(false);
    expect(isQueueState(3)).toBe(false);
    expect(parseQueueState('importing')).toBe('importing');
    expect(() => parseQueueState('imported_ok')).toThrow(InvalidQueueStateError);
  });

  it('parses nullable transitions states', () => {
    expect(parseNullableQueueState(null)).toBeNull();
    expect(parseNullableQueueState(undefined)).toBeNull();
    expect(parseNullableQueueState('failed')).toBe('failed');
    expect(() => parseNullableQueueState('bogus')).toThrow(InvalidQueueStateError);
  });

  it('keeps only known verdicts and marks unknown ones unsure', () => {
    for (const verdict of RELEASE_VERDICTS) expect(parseVerdict(verdict)).toBe(verdict);
    expect(parseVerdict('maybe')).toBe('unsure');
    expect(parseVerdict(null)).toBe('unsure');
    expect(isReleaseVerdict('accepted')).toBe(true);
    expect(isReleaseVerdict('maybe')).toBe(false);
  });

  it('knows the active and terminal state sets', () => {
    expect([...ACTIVE_QUEUE_STATES]).toEqual(['queued', 'published', 'downloading']);
    expect([...TERMINAL_QUEUE_STATES]).toEqual(['imported', 'failed', 'cancelled', 'swapped']);
    expect(isActiveQueueState('downloading')).toBe(true);
    expect(isActiveQueueState('imported')).toBe(false);
    expect(isActiveQueueState(null)).toBe(false);
  });

  it('converts boolean columns both ways', () => {
    expect(toBooleanFlag(undefined, true)).toBe(1);
    expect(toBooleanFlag(undefined, false)).toBe(0);
    expect(toBooleanFlag(true, false)).toBe(1);
    expect(toBooleanFlag(false, true)).toBe(0);
    expect(fromBooleanFlag(1)).toBe(true);
    expect(fromBooleanFlag(0)).toBe(false);
    expect(fromBooleanFlag(null)).toBe(false);
    expect(fromBooleanFlag(undefined)).toBe(false);
  });
});

describe('codec: knex boundaries', () => {
  it('extracts row ids from every shape better-sqlite3 returns', () => {
    expect(extractInsertedId([5])).toBe(5);
    expect(extractInsertedId(['7'])).toBe(7);
    expect(extractInsertedId([6n])).toBe(6);
    expect(extractInsertedId(3)).toBe(3);
    expect(extractInsertedId(4n)).toBe(4);
    expect(() => extractInsertedId([])).toThrow(/did not return a row id/);
    expect(() => extractInsertedId({})).toThrow(/did not return a row id/);
  });

  it('reads count results defensively', () => {
    expect(readCount([{ total: '3' }])).toBe(3);
    expect(readCount([{ total: 2 }])).toBe(2);
    expect(readCount([{ total: 'abc' }])).toBe(0);
    expect(readCount([{}])).toBe(0);
    expect(readCount([])).toBe(0);
    expect(readCount(null)).toBe(0);
    expect(readCount('nope')).toBe(0);
  });

  it('recognises unique violations from code or message', () => {
    expect(isUniqueViolation({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBe(true);
    expect(isUniqueViolation({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })).toBe(true);
    expect(
      isUniqueViolation({ code: 'X', message: 'UNIQUE constraint failed: series.anilist_id' }),
    ).toBe(true);
    expect(isUniqueViolation({ code: 'SQLITE_BUSY' })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation('error')).toBe(false);
  });
});
