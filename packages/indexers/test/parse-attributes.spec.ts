import { describe, expect, it } from 'vitest';

import { resolveSubsClass } from '../src/parse/attributes.js';
import { DEFAULT_VALUE_SETS } from '../src/values.js';

/**
 * Unit coverage for the subtitle-class decision: the title first, the feed category upgrades only
 * the fallback, and the release page settles it when the profile has no description criterion.
 */

const base = {
  category: null,
  page: { subs: null, reasons: [] },
  values: DEFAULT_VALUE_SETS,
};

describe('resolveSubsClass', () => {
  it('keeps the class the title stated', () => {
    expect(resolveSubsClass({ ...base, attributes: { subs: 'ptbr' }, title: 'Show' })).toEqual({
      detected: 'ptbr',
      subs: 'ptbr',
    });
  });

  it('upgrades the fallback class from a raw feed category', () => {
    expect(
      resolveSubsClass({
        ...base,
        attributes: { subs: 'unknown' },
        title: 'Show',
        category: 'Anime - Raw',
      }),
    ).toEqual({ detected: 'unknown', subs: 'raw' });
  });

  it('does not override a class the title already stated', () => {
    expect(
      resolveSubsClass({
        ...base,
        attributes: { subs: 'ptbr' },
        title: 'Show',
        category: 'Anime - Raw',
      }),
    ).toEqual({ detected: 'ptbr', subs: 'ptbr' });
  });

  it('lets the release page settle a fallback class', () => {
    expect(
      resolveSubsClass({
        ...base,
        attributes: { subs: 'unknown' },
        title: 'Show',
        page: { subs: 'ptbr', reasons: ['page_subs:ptbr'] },
      }),
    ).toEqual({ detected: 'unknown', subs: 'ptbr' });
  });

  it('detects the class from the title when the attribute map has none', () => {
    expect(resolveSubsClass({ ...base, attributes: {}, title: 'Show [PT-BR]' })).toEqual({
      detected: 'ptbr',
      subs: 'ptbr',
    });
  });
});
