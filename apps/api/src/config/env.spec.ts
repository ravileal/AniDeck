import { describe, expect, it } from 'vitest';
import { assertHttpUrl, isHttpUrl, readCorsOrigins, readInteger, readText } from './env.js';

describe('config env coercion', () => {
  it('reads a trimmed value and treats a blank one as unset', () => {
    expect(readText({ NAME: '  spaced  ' }, 'NAME', 'fallback')).toBe('spaced');
    expect(readText({ NAME: '   ' }, 'NAME', 'fallback')).toBe('fallback');
    expect(readText({}, 'NAME', 'fallback')).toBe('fallback');
  });

  it('coerces an integer inside the range and keeps the default otherwise', () => {
    const problems: string[] = [];
    const spec = { key: 'N', fallback: 7, min: 1, max: 100 };

    expect(readInteger({ N: '42' }, problems, spec)).toBe(42);
    expect(readInteger({}, problems, spec)).toBe(7);
    expect(readInteger({ N: '0' }, problems, spec)).toBe(7);
    expect(readInteger({ N: 'nope' }, problems, spec)).toBe(7);
    expect(problems).toEqual([
      'N must be an integer between 1 and 100 (got "0")',
      'N must be an integer between 1 and 100 (got "nope")',
    ]);
  });

  it('normalises origins, de-duplicates them and rejects a path', () => {
    const problems: string[] = [];
    const origins = readCorsOrigins(
      { CORS_ORIGINS: 'http://A.example:80/, https://b.example, https://B.example/' },
      problems,
    );
    expect(origins).toEqual(['http://a.example', 'https://b.example']);
    expect(problems).toEqual([]);

    const bad: string[] = [];
    expect(readCorsOrigins({ CORS_ORIGINS: 'http://x.example/path' }, bad)).toEqual([]);
    expect(bad).toHaveLength(1);
  });

  it('reads `*` and an empty value as "any origin"', () => {
    expect(readCorsOrigins({ CORS_ORIGINS: '*' }, [])).toEqual([]);
    expect(readCorsOrigins({}, [])).toEqual([]);
  });

  it('accepts only absolute http(s) URLs and names the variable when it rejects one', () => {
    expect(isHttpUrl('https://anilist.example/graphql')).toBe(true);
    expect(isHttpUrl('ftp://anilist.example')).toBe(false);
    expect(isHttpUrl('not a url')).toBe(false);

    const problems: string[] = [];
    assertHttpUrl('nope', problems, 'HUB_URL');
    expect(problems).toEqual(['HUB_URL must be an absolute http(s) URL (got "nope")']);
  });
});
