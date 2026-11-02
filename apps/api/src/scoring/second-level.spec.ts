import {
  DEFAULT_SCORE_PROFILE,
  halveWeightFor,
  mergeScoreProfile,
  weightFor,
} from '@ravileal/anime-tracker-indexers';
import type {
  AttributeSet,
  RawRelease,
  ReleaseDescription,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import { describe, expect, it } from 'vitest';
import {
  applyPageEvidence,
  levelOneRow,
  maxPossibleGain,
  rankSecondLevel,
  walkSecondLevel,
} from './second-level.js';
import type { SecondLevelEvidence, SecondLevelRow } from './second-level.js';

/**
 * The second level as the spec states it (T17.2): a walk with an injected reader, proving *which*
 * pages are bought, what a page's evidence does to one row, and how the walk stops. The reader is a
 * scripted table of URL → page, so nothing here touches the network.
 */

const ALIAS = 'Show';

const PROFILE: SeriesScoreProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
  aliases: [ALIAS],
});

const EVIDENCE: SecondLevelEvidence = {
  values: PROFILE.values,
  profile: PROFILE,
  season: 1,
  episode: 1,
};

/** A description-only criterion a user can build on the rules screen (T14.1). */
const HARDSUB: AttributeSet = {
  id: 'hardsub',
  label: 'Hardsub',
  keyPrefix: 'hardsub',
  source: 'description',
  values: [
    { id: 'hard', label: 'Embutida', patterns: [], tokens: ['hardsub'], weight: 9 },
    { id: 'none', label: 'Sem sinal', patterns: [], weight: 0 },
  ],
};

const withHardsub = (base: SeriesScoreProfile = PROFILE): SeriesScoreProfile =>
  mergeScoreProfile(base, { values: { sets: [...base.values.sets, HARDSUB] } });

const rawOf = (title: string, guid: string, seeders: number): RawRelease => ({
  indexer: 'nyaa',
  title,
  guid,
  link: '',
  torrentUrl: null,
  infoHash: null,
  size: 1_000_000_000,
  seeders,
  leechers: null,
  category: null,
  trusted: false,
  publishedAt: null,
  raw: {},
});

const page = (url: string, text: string, files: string[] = []): ReleaseDescription => ({
  url,
  text,
  files,
});

/** One level-1 row: the title-only parse and score, exactly as both callers build it. */
const row = (
  title: string,
  guid: string,
  seeders: number,
  evidence: SecondLevelEvidence = EVIDENCE,
): SecondLevelRow<string> =>
  levelOneRow({
    key: guid,
    id: 0,
    fetchedAt: '',
    candidate: guid,
    raw: rawOf(title, guid, seeders),
    evidence,
  });

/** A reader that answers from a table and records every URL it was asked for, in order. */
const scripted = (pages: Readonly<Record<string, ReleaseDescription | null | Error>>) => {
  const asked: string[] = [];
  const readPage = async (
    candidate: SecondLevelRow<string>,
  ): Promise<ReleaseDescription | null> => {
    asked.push(candidate.raw.guid);
    const answer = pages[candidate.raw.guid];
    if (answer === undefined || answer === null) return null;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { asked, readPage };
};

/**
 * The ranking the grab uses (`rankReleasesForEpisode` → `compareReleases`). Imported from the module
 * under test, so the spec proves the walk is wired to that one comparator, not to a local copy.
 */
const rank = rankSecondLevel;

const MULTI_S10 = '[Group] Show - 01 [1080p][Multi-Sub]';
const MULTI_S50 = '[Group] Show - 01 [1080p][Multi-Sub]';
const UNKNOWN_S50 = '[Group] Show - 01 [1080p]';
const ENG_S10 = '[Group] Show - 01 [1080p][English Sub]';
const PTBR_S0 = '[Group] Show - 01 [1080p][PT-BR]';
const NO_PTBR = 'Subtitles: French, Spanish';
const WITH_PTBR = 'Legendas: PT-BR';

describe('walkSecondLevel: what one page does to its row', () => {
  it('halves the multi price when the page shows no PT-BR track, and the order changes', async () => {
    // 65 (multi, 10 seeders) vs 57 (ptbr, no seeders): the multi row leads by 8.
    const multi = row(MULTI_S10, 'a', 10);
    const ptbr = row(PTBR_S0, 'b', 0);
    expect(multi.scored.score).toBeGreaterThan(ptbr.scored.score);

    const { readPage, asked } = scripted({ a: page('a', NO_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, ptbr],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    const after = walk.rows.find((entry) => entry.key === 'a')!;
    expect(after.scored.score).toBe(multi.scored.score - halveWeightFor(PROFILE, 'subs', 'multi'));
    expect(after.scored.score).toBe(multi.scored.score - 13);
    expect(after.scored.reasons).toContain('page_no_ptbr:multi_half');
    // The class itself is untouched: the halving is a per-row price, never a new value.
    expect(after.parsed.subs).toBe('multi');
    expect(walk.rows[0]?.key).toBe('b');
    expect(asked).toEqual(['a']);
  });

  it('promotes a multi row to ptbr, at the full ptbr weight, and it stays leader', async () => {
    const multi = row(MULTI_S10, 'a', 10);
    const eng = row(ENG_S10, 'b', 10);

    const { readPage } = scripted({ a: page('a', WITH_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, eng],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    const after = walk.rows.find((entry) => entry.key === 'a')!;
    expect(after.parsed.subs).toBe('ptbr');
    expect(after.scored.score).toBe(
      multi.scored.score +
        (weightFor(PROFILE, 'subs', 'ptbr') - weightFor(PROFILE, 'subs', 'multi')),
    );
    expect(after.scored.reasons).toContain('page_subs:ptbr');
    expect(walk.rows[0]?.key).toBe('a');
  });

  it('settles an unknown title from the page and never punishes it for a silent page', async () => {
    // The walk reads the leader (unknown, 49) which sits just above the English row (45).
    const unknown = row(UNKNOWN_S50, 'a', 50);
    const eng = row(ENG_S10, 'b', 10);

    const { readPage, asked } = scripted({ a: page('a', 'Subtitles: French') });
    const walk = await walkSecondLevel({
      candidates: [unknown, eng],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    // One foreign track leaves the class `unknown`, so nothing moved: the walk stops there and the
    // next row is never bought.
    expect(walk.rows[0]?.key).toBe('a');
    expect(walk.rows[0]?.scored.score).toBe(unknown.scored.score);
    expect(walk.stoppedBy).toBe('unchanged');
    expect(asked).toEqual(['a']);
  });

  it('halves only once, however many times the same page is applied', () => {
    const multi = row(MULTI_S10, 'a', 10);
    const pageOf = page('a', NO_PTBR);

    const once = applyPageEvidence(multi, pageOf, EVIDENCE);
    const twice = applyPageEvidence(once, pageOf, EVIDENCE);

    expect(twice.scored.score).toBe(once.scored.score);
    expect(
      twice.scored.reasons.filter((reason) => reason === 'page_no_ptbr:multi_half'),
    ).toHaveLength(1);
  });
});

describe('walkSecondLevel: the walk orders itself around the leader', () => {
  it('lets a promoted second candidate overtake the leader (compared to the leader, not the neighbour)', async () => {
    // Leader: multi, 50 seeders (75). Second: unknown, 50 seeders (49) — below the leader, and the
    // only row whose page can put it above.
    const multi = row(MULTI_S50, 'a', 50);
    const unknown = row(UNKNOWN_S50, 'b', 50);
    expect([...[multi, unknown]].sort(rank)[0]?.key).toBe('a');

    const { readPage, asked } = scripted({
      a: page('a', NO_PTBR),
      b: page('b', WITH_PTBR),
    });
    const walk = await walkSecondLevel({
      candidates: [multi, unknown],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    expect(walk.rows[0]?.key).toBe('b');
    expect(walk.rows[0]?.parsed.subs).toBe('ptbr');
    expect(asked).toEqual(['a', 'b']);
  });

  it('cuts on the ceiling before buying a page that cannot reach the leader', async () => {
    const multi = row(MULTI_S50, 'a', 50); // 75 → 62 after its page
    const ptbr = row(PTBR_S0, 'b', 0); // 57, and nothing a page could add

    const { readPage, asked } = scripted({ a: page('a', NO_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, ptbr],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    expect(maxPossibleGain(ptbr, EVIDENCE)).toBe(0);
    expect(asked).toEqual(['a']);
    expect(walk.stoppedBy).toBe('ceiling');
    expect(walk.rows.find((entry) => entry.key === 'b')?.evidenced).toBe(false);
  });

  it('does not spend a request when the leader can gain nothing from its page', async () => {
    const ptbr = row(PTBR_S0, 'a', 50);

    const { readPage, asked } = scripted({ a: page('a', WITH_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [ptbr],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    expect(asked).toEqual([]);
    expect(walk.pageReads).toBe(0);
    expect(walk.stoppedBy).toBe('ceiling');
  });

  it('treats a failed page as no evidence and keeps walking for the others', async () => {
    const multi = row(MULTI_S50, 'a', 50);
    const unknown = row(UNKNOWN_S50, 'b', 50);

    const { readPage, asked } = scripted({ a: new Error('HTTP 503'), b: page('b', WITH_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, unknown],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    const failed = walk.rows.find((entry) => entry.key === 'a')!;
    expect(failed.scored.score).toBe(multi.scored.score);
    expect(failed.evidenced).toBe(false);
    expect(walk.pages.has('a')).toBe(false);
    // …and the next candidate is still examined, and can still win.
    expect(asked).toEqual(['a', 'b']);
    expect(walk.rows[0]?.key).toBe('b');
    expect(walk.stoppedBy).toBe('exhausted');
  });

  it('never reads more pages than the budget', async () => {
    const multi = row(MULTI_S50, 'a', 50);
    const unknown = row(UNKNOWN_S50, 'b', 50);

    const { readPage, asked } = scripted({ a: page('a', NO_PTBR), b: page('b', WITH_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, unknown],
      rank,
      readPage,
      budget: 1,
      evidence: EVIDENCE,
    });

    expect(asked).toHaveLength(1);
    expect(walk.pageReads).toBe(1);
    expect(walk.stoppedBy).toBe('budget');
  });

  it('reads nothing with a zero budget', async () => {
    const multi = row(MULTI_S50, 'a', 50);

    const { readPage, asked } = scripted({ a: page('a', NO_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi],
      rank,
      readPage,
      budget: 0,
      evidence: EVIDENCE,
    });

    expect(asked).toEqual([]);
    expect(walk.stoppedBy).toBe('budget');
    expect(walk.rows[0]?.scored.score).toBe(multi.scored.score);
  });
});

describe('walkSecondLevel: any description criterion buys the page', () => {
  it('reads the leader for a hardsub criterion even though its subtitle class cannot improve', async () => {
    // The user's complaint: a criterion whose source is `description` must trigger the read even
    // when the title already states PT-BR (so the subtitle class has nothing to gain).
    const profile = withHardsub();
    const evidence: SecondLevelEvidence = {
      values: profile.values,
      profile,
      season: 1,
      episode: 1,
    };
    const ptbr = row(PTBR_S0, 'a', 50, evidence);
    expect(maxPossibleGain(ptbr, evidence)).toBe(9);

    const { readPage, asked } = scripted({
      a: page('a', 'Legendas: PT-BR\nHardsub, vídeo com legendas embutidas', []),
    });
    const walk = await walkSecondLevel({
      candidates: [ptbr],
      rank,
      readPage,
      budget: 5,
      evidence,
    });

    expect(asked).toEqual(['a']);
    expect(walk.rows[0]?.scored.reasons).toContain('hardsub:hard');
    expect(walk.rows[0]?.scored.score).toBe(ptbr.scored.score + 9);
  });

  it('prices a description criterion the page answers and leaves the class alone', async () => {
    // The page says nothing about subtitle languages but does say "hardsub": the criterion answers,
    // the subtitle class does not move, and the row earns the 9 the criterion is worth.
    const profile = withHardsub();
    const evidence: SecondLevelEvidence = {
      values: profile.values,
      profile,
      season: 1,
      episode: 1,
    };
    const eng = row(ENG_S10, 'a', 10, evidence);

    const { readPage } = scripted({ a: page('a', 'Hardsub, legendas embutidas no vídeo') });
    const walk = await walkSecondLevel({
      candidates: [eng],
      rank,
      readPage,
      budget: 5,
      evidence,
    });

    expect(walk.rows[0]?.parsed.subs).toBe('eng');
    expect(walk.rows[0]?.scored.reasons).toContain('hardsub:hard');
    expect(walk.rows[0]?.scored.score).toBe(eng.scored.score + 9);
  });
});
