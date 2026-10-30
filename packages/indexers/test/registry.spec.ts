import { describe, expect, it } from 'vitest';

import { fakeFetch, readFixture } from './helpers.js';

import { IMPLEMENTED_IDS, RESEARCH_ONLY, getIndexers } from '../src/registry.js';

describe('getIndexers', () => {
  it('returns both implemented adapters by default', () => {
    expect(getIndexers().map((adapter) => adapter.id)).toEqual(['nyaa', 'tokyotosho']);
    expect([...IMPLEMENTED_IDS]).toEqual(['nyaa', 'tokyotosho']);
  });

  it('honours an explicit subset and order', () => {
    const adapters = getIndexers(['tokyotosho']);
    expect(adapters).toHaveLength(1);
    expect(adapters[0]?.id).toBe('tokyotosho');
    expect(adapters[0]?.displayName).toBe('TokyoTosho');
  });

  it('collapses duplicates and blank names', () => {
    expect(getIndexers(['nyaa', 'nyaa', ' ']).map((adapter) => adapter.id)).toEqual(['nyaa']);
  });

  it('passes options through to the adapters', async () => {
    const { fetchImpl } = fakeFetch([
      { match: 'c=1_2', body: readFixture('nyaa-1_2-yagate-kimi-ni-naru.xml') },
    ]);
    const [nyaa] = getIndexers(['nyaa'], { fetchImpl });
    await expect(
      nyaa?.search({ title: 'Yagate Kimi ni Naru', categories: ['1_2'] }),
    ).resolves.toHaveLength(12);
  });

  it('refuses research-only indexers with the measured blocker', () => {
    expect(() => getIndexers(['anidex'])).toThrow(/research-only/);
    expect(() => getIndexers(['anidex'])).toThrow(/DDoS-Guard/);
    expect(() => getIndexers(['animetosho'])).toThrow(/error page/);
  });

  it('refuses unknown indexers instead of silently searching less', () => {
    expect(() => getIndexers(['prowlarr'])).toThrow(/unknown indexer "prowlarr"/);
  });

  it('documents both blocked indexers verbatim from the plan (F4/F5)', () => {
    expect(RESEARCH_ONLY.map((entry) => entry.id)).toEqual(['anidex', 'animetosho']);
    const anidex = RESEARCH_ONLY[0];
    expect(anidex?.blocker).toContain('902-byte page, 0 items');
    expect(anidex?.evidence).toBe('curl https://anidex.info/rss/?q=...');
    expect(RESEARCH_ONLY[1]?.evidence).toBe('curl https://animetosho.org/feed/?q=...');
  });
});
