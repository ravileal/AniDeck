import { describe, expect, it } from 'vitest';

import { fetchReleaseDescription, parseDescriptionPage } from '../src/description.js';
import {
  descriptionSearchText,
  hasDescriptionCriteria,
  needsDescription,
  parseRelease,
} from '../src/parse.js';
import { validateScoreProfile } from '../src/profile.js';
import {
  DEFAULT_SEEDER_TIERS,
  DEFAULT_VALUE_SETS,
  DEFAULT_SCORING_CATEGORIES,
  DESCRIPTION_TOKENS,
  createScoringValueSets,
  descriptionTokenMatches,
  matchAttributeSet,
} from '../src/values.js';
import type { AttributeSet, ScoringValueSets } from '../src/values.js';
import { fakeFetch } from './helpers.js';

/**
 * Coverage for the two-level rules (T14.1): a criterion that reads the release page instead of the
 * feed title, the closed token vocabulary it may use, and the gate that keeps the extra request
 * limited to releases the title could not settle.
 */

const subsDescSet: AttributeSet = {
  id: 'subsDesc',
  label: 'Legendas (descrição)',
  keyPrefix: 'subsdesc',
  source: 'description',
  values: [
    { id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 },
    { id: 'multi', label: 'Multi', patterns: [], tokens: ['multi'], weight: 10 },
    { id: 'raw', label: 'Raw', patterns: [], tokens: ['raw'], weight: -100 },
    { id: 'eng', label: 'Inglês', patterns: [], tokens: ['eng'], weight: 4 },
    { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
  ],
};

const withDescriptionSet = (): ScoringValueSets =>
  createScoringValueSets([...DEFAULT_VALUE_SETS.sets, subsDescSet], DEFAULT_SEEDER_TIERS);

const page = (text: string, files: readonly string[] = []) => ({
  url: 'https://nyaa.si/view/1',
  text,
  files,
});

describe('description token vocabulary', () => {
  it.each([
    ['ptbr', 'Legendas: PT-BR'],
    ['ptbr', 'Legenda em Português'],
    ['ptbr', 'Portuguese subtitles included'],
    ['eng', 'English subs'],
    ['multi', 'Multi-Subs'],
    ['multi', 'MultiSub'],
    ['raw', 'Sem legenda'],
    ['raw', 'No subtitles'],
    ['hardsub', 'Legenda embutida'],
    ['hardsub', '内嵌简繁'],
    ['softsub', 'Legendas soltas'],
    ['softsub', '外挂字幕'],
  ] as const)('reads %s out of %j', (token, text) => {
    expect(descriptionTokenMatches(token, text)).toBe(true);
  });

  it.each([
    ['ptbr', 'English subs only'],
    ['raw', 'Dual audio'],
    ['hardsub', 'softsub'],
  ] as const)('does not read %s out of %j', (token, text) => {
    expect(descriptionTokenMatches(token, text)).toBe(false);
  });

  it('publishes the closed list the screen offers', () => {
    expect(DESCRIPTION_TOKENS).toEqual(['ptbr', 'eng', 'multi', 'raw', 'hardsub', 'softsub']);
  });
});

describe('matchAttributeSet', () => {
  it('matches the first value whose token the text states', () => {
    expect(matchAttributeSet(subsDescSet, 'Legendas: PT-BR e inglês')?.id).toBe('ptbr');
  });

  it('falls back to the last tokenless value when nothing is stated', () => {
    expect(matchAttributeSet(subsDescSet, 'Sinopse sem informação de legendas')?.id).toBe(
      'unknown',
    );
  });

  it('keeps a title criterion reading patterns', () => {
    const subs = DEFAULT_VALUE_SETS.sets.find((set) => set.id === 'subs')!;
    expect(matchAttributeSet(subs, '[Group] Show - 01 [PT-BR]')?.id).toBe('ptbr');
  });
});

describe('parseRelease with a description criterion', () => {
  const title = '[Group] Show - 01 [1080p][HEVC]';

  it('leaves the description criterion unread without a page', () => {
    const parsed = parseRelease(title, withDescriptionSet());
    expect(parsed.attributes?.['subsDesc']).toBeNull();
    expect(parsed.described).toBe(false);
  });

  it('fills the criterion from the page text', () => {
    const parsed = parseRelease(title, withDescriptionSet(), null, page('Legendas: PT-BR'));
    expect(parsed.attributes?.['subsDesc']).toBe('ptbr');
    expect(parsed.attributes?.['subs']).toBe('unknown');
    expect(parsed.described).toBe(true);
  });

  it('reads the file names the page lists', () => {
    const parsed = parseRelease(
      title,
      withDescriptionSet(),
      null,
      page('Sinopse em inglês', ['[Group] Show - 01.ptbr.ass']),
    );
    expect(parsed.attributes?.['subsDesc']).toBe('ptbr');
  });

  it('does not overwrite a title criterion with the description', () => {
    const values = withDescriptionSet();
    const parsed = parseRelease(
      '[Group] Show - 01 [Multi-Subs]',
      values,
      null,
      page('Legendas: PT-BR'),
    );
    expect(parsed.attributes?.['subs']).toBe('multi');
  });

  it('answers null for the criterion when the page states nothing', () => {
    const parsed = parseRelease(title, withDescriptionSet(), null, page(''));
    expect(parsed.attributes?.['subsDesc']).toBe('unknown');
  });
});

describe('needsDescription', () => {
  const values = withDescriptionSet();

  it('is false when the profile has no description criterion', () => {
    expect(needsDescription(parseRelease('[Group] Show - 01', DEFAULT_VALUE_SETS))).toBe(false);
  });

  it('is true only while the title leaves the subtitle class at its fallback', () => {
    expect(needsDescription(parseRelease('[Group] Show - 01', values), values)).toBe(true);
    expect(needsDescription(parseRelease('[Group] Show - 01 [PT-BR]', values), values)).toBe(false);
    expect(needsDescription(parseRelease('[Group] Show - 01 [Raw]', values), values)).toBe(false);
  });

  it('reports whether the profile has a page criterion at all', () => {
    expect(hasDescriptionCriteria(values)).toBe(true);
    expect(hasDescriptionCriteria(DEFAULT_VALUE_SETS)).toBe(false);
  });
});

describe('validation of a description criterion', () => {
  const body = (sets: unknown[]) => ({
    values: { sets },
    categories: [...DEFAULT_SCORING_CATEGORIES],
  });

  it('accepts the shipped shape and keeps the source', () => {
    const profile = validateScoreProfile(body([{ ...subsDescSet }]));
    const set = profile.values.sets.find((candidate) => candidate.id === 'subsDesc')!;
    expect(set.source).toBe('description');
    expect(set.values[0]!.tokens).toEqual(['ptbr']);
    expect(profile.weights['subsdescPtbr' as keyof typeof profile.weights]).toBe(12);
  });

  it('rejects a free regex on a description criterion', () => {
    expect(() =>
      validateScoreProfile(
        body([
          {
            ...subsDescSet,
            values: [{ id: 'ptbr', patterns: ['/pt-br/i'], weight: 1 }, ...subsDescSet.values],
          },
        ]),
      ),
    ).toThrow(/unexpected_patterns/);
  });

  it('rejects an unknown token', () => {
    expect(() =>
      validateScoreProfile(
        body([
          {
            ...subsDescSet,
            values: [{ id: 'ptbr', patterns: [], tokens: ['klingon'], weight: 1 }],
          },
        ]),
      ),
    ).toThrow(/unknown_token:klingon/);
  });

  it('rejects tokens on a title criterion', () => {
    expect(() =>
      validateScoreProfile(
        body([
          {
            id: 'subs',
            label: 'Legendas',
            values: [
              { id: 'ptbr', patterns: [], tokens: ['ptbr'], weight: 1 },
              { id: 'unknown', patterns: [], weight: 0 },
            ],
          },
        ]),
      ),
    ).toThrow(/unexpected_tokens/);
  });

  it('rejects an unknown source', () => {
    expect(() => validateScoreProfile(body([{ ...subsDescSet, source: 'torrent' }]))).toThrow(
      /invalid_source:torrent/,
    );
  });

  it('rejects a tokenless value that is not the last one', () => {
    expect(() =>
      validateScoreProfile(
        body([
          {
            ...subsDescSet,
            values: [
              { id: 'ptbr', label: 'PT-BR', patterns: [], weight: 12 },
              { id: 'unknown', patterns: [], weight: 0 },
            ],
          },
        ]),
      ),
    ).toThrow(/expected_tokens/);
  });
});

describe('descriptionSearchText', () => {
  it('joins the text and the file names', () => {
    expect(descriptionSearchText(page('Legendas', ['a.ass']))).toBe('Legendas\na.ass');
  });

  it('is null without a page', () => {
    expect(descriptionSearchText(null)).toBeNull();
  });
});

describe('release page extraction', () => {
  const html = `<!doctype html><html><body>
    <div class="panel"><div class="panel-body">
      <div id="torrent-description" class="torrent-description markdown">
        <p>Sinopse do episódio</p>
        <div class="nested">Legendas: PT-BR<br>Softsub</div>
      </div>
    </div></div>
    <div class="torrent-file-list"><ul>
      <li><i class="fa fa-file"></i>   [Group] Show - 01.ass   <span class="file-size">12 KiB</span></li>
      <li><i class="fa fa-file"></i>   [Group] Show - 01.mkv   <span class="file-size">1 GiB</span></li>
    </ul></div>
    <div class="panel-body">English-translated</div>
  </body></html>`;

  it('reads the description container, not the page chrome', () => {
    const description = parseDescriptionPage('https://nyaa.si/view/1', html)!;
    expect(description.text).toContain('Sinopse do episódio');
    expect(description.text).toContain('Legendas: PT-BR');
    expect(description.text).toContain('Softsub');
    expect(description.text).not.toContain('English-translated');
    expect(description.files).toEqual(['[Group] Show - 01.ass', '[Group] Show - 01.mkv']);
  });

  it('says nothing for a site it cannot read', () => {
    expect(parseDescriptionPage('https://tokyotosho.info/details.php?id=1', html)).toBeNull();
  });

  it('fetches through the injectable HTTP layer', async () => {
    const { fetchImpl, calls } = fakeFetch([{ match: 'https://nyaa.si/view/1', body: html }]);
    const description = await fetchReleaseDescription('https://nyaa.si/view/1', { fetchImpl });
    expect(calls).toHaveLength(1);
    expect(description?.files).toHaveLength(2);
  });

  it('never requests a page it cannot read', async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const description = await fetchReleaseDescription('https://example.com/1', { fetchImpl });
    expect(description).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
