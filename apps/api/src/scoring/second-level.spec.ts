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
const UNKNOWN_S10 = '[Group] Show - 01 [1080p]';
const ENG_S10 = '[Group] Show - 01 [1080p][English Sub]';
const ENG_S1 = '[Group] Show - 01 [1080p][English Sub]';
/**
 * One seeder: enough to be a candidate at all. A zero-seeder row is dead and never reaches the walk
 * (T23.1), which the pool test below pins; these fixtures are about prices, not liveness.
 */
const PTBR_SEEDED = '[Group] Show - 01 [1080p][PT-BR]';
const NO_PTBR = 'Subtitles: French, Spanish';
const WITH_PTBR = 'Legendas: PT-BR';

describe('walkSecondLevel: what one page does to its row', () => {
  it('halves the multi price when the page shows no PT-BR track, and the order changes', async () => {
    // 75 (multi, 50 seeders) vs 65 (multi, 10 seeders): the first row leads by 10. Language is the
    // first key now (T26.1), so the row that can overtake a halved multi has to be a multi itself —
    // a `ptbr` one already leads, and an `eng` one could never catch up whatever its price.
    const multi = row(MULTI_S50, 'a', 50);
    const other = row(MULTI_S10, 'b', 10);
    expect(multi.scored.score).toBeGreaterThan(other.scored.score);

    const { readPage, asked } = scripted({ a: page('a', NO_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, other],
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
    // The leader's page moved the price, so the walk goes on and buys the row that now leads too;
    // its page is not in the table, which is *no evidence*, never a penalty.
    expect(asked).toEqual(['a', 'b']);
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

  it('promotes a multi row whose page names Portuguese only in the audio list', async () => {
    const multi = row(MULTI_S10, 'a', 10);
    const eng = row(ENG_S10, 'b', 10);

    // The measured `https://nyaa.si/view/1699773` page: ES/EN subtitles, PT-BR **dubbed** audio.
    const audioPtbr = [
      '- **Audios**: Spanish (Latin American), English, Japanese, Portuguese (Brazilian)',
      '- **Subtitles**: Spanish (Latin American), English, English [Forced], English [SDH]',
    ].join('\n');

    const { readPage } = scripted({ a: page('a', audioPtbr) });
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
    expect(after.scored.reasons).toContain('page_audio:ptbr');
    expect(walk.rows[0]?.key).toBe('a');
  });

  it('settles an unknown title from the page and never punishes it for a silent page', async () => {
    // The walk reads the leader (unknown, 49) which sits just above the second unknown row (39).
    // Both are `unknown`, so the language tier (T26.1) does not decide between them: the price does.
    const unknown = row(UNKNOWN_S50, 'a', 50);
    const other = row(UNKNOWN_S10, 'b', 10);

    const { readPage, asked } = scripted({ a: page('a', 'Subtitles: French') });
    const walk = await walkSecondLevel({
      candidates: [unknown, other],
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
    // 37 (eng, one seeder): even the best subtitle class it could be promoted to (24 more, the
    // distance from `eng` to `ptbr`) ends at 61, below the halved 62 — so the page is not bought.
    const eng = row(ENG_S1, 'b', 1);

    const { readPage, asked } = scripted({ a: page('a', NO_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [multi, eng],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    expect(maxPossibleGain(eng, EVIDENCE)).toBe(24);
    expect(asked).toEqual(['a']);
    expect(walk.stoppedBy).toBe('ceiling');
    expect(walk.rows.find((entry) => entry.key === 'b')?.evidenced).toBe(false);
  });

  it('does not spend a request when the leader can gain nothing from its page', async () => {
    const ptbr = row(PTBR_SEEDED, 'a', 50);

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
    const ptbr = row(PTBR_SEEDED, 'a', 50, evidence);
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

describe('walkSecondLevel: the multi sweep when the ranking has no PT-BR', () => {
  /**
   * The user's rule: when the walk ends and nothing in the ranking is PT-BR, the `multi`-titled
   * torrents the walk did not read are still worth a page read — `[Multi-Sub]` says "two or more
   * tracks", not which ones, and only the page names Portuguese.
   *
   * T26.1 moved the subtitle tier ahead of the points, so a `multi` row now leads every `eng`
   * one and the walk itself reaches the multi rows first. What leaves one unread is therefore the
   * walk's own page budget — which is what these fixtures spend: the walk buys the leader's page,
   * stops on `budget`, and the sweep takes the multi rows it never got to.
   */
  const AUDIO_ONLY = 'Audio: Japanese, 1080p, no subtitle information';
  const MULTI_SEEDED = '[Group] Show - 01 [1080p][Multi-Sub]';
  // multi50 = 75, multi10 = 65, multi1 = 57: three rows of the same class, so the tier never
  // decides between them and the prices do. All are seeded — a zero-seeder row is dead and never a
  // candidate (T23.1).
  const LEADER = MULTI_SEEDED;

  it('reads the multi page the ceiling skipped and promotes it to ptbr', async () => {
    const leader = row(LEADER, 'a', 50);
    const multi = row(MULTI_SEEDED, 'b', 10);
    expect([...[leader, multi]].sort(rank)[0]?.key).toBe('a');

    const { readPage, asked } = scripted({
      a: page('a', AUDIO_ONLY),
      b: page('b', WITH_PTBR),
    });
    const walk = await walkSecondLevel({
      candidates: [leader, multi],
      rank,
      readPage,
      budget: 1,
      evidence: EVIDENCE,
    });

    // The walk spent its one page on the leader (which halved it, 75 → 62); the sweep then bought
    // the multi row the budget left unread, and its page named Portuguese.
    expect(walk.stoppedBy).toBe('budget');
    expect(asked).toEqual(['a', 'b']);
    expect(walk.pageReads).toBe(2);
    expect(walk.multiSweep).toEqual({ keys: ['b'], stoppedBy: 'found_ptbr' });

    const promoted = walk.rows.find((entry) => entry.key === 'b')!;
    expect(promoted.parsed.subs).toBe('ptbr');
    expect(promoted.scored.reasons).toContain('page_subs:ptbr');
    expect(promoted.scored.score).toBe(
      multi.scored.score +
        (weightFor(PROFILE, 'subs', 'ptbr') - weightFor(PROFILE, 'subs', 'multi')),
    );
    // …and it takes the lead, which is the whole point of the promotion.
    expect(walk.rows[0]?.key).toBe('b');
  });

  it('leaves the ranking alone when the multi pages name no Portuguese either', async () => {
    const leader = row(LEADER, 'a', 50);
    const multi = row(MULTI_SEEDED, 'b', 1);

    const { readPage, asked } = scripted({
      a: page('a', AUDIO_ONLY),
      b: page('b', NO_PTBR),
    });
    const walk = await walkSecondLevel({
      candidates: [leader, multi],
      rank,
      readPage,
      budget: 1,
      evidence: EVIDENCE,
    });

    expect(asked).toEqual(['a', 'b']);
    expect(walk.multiSweep).toEqual({ keys: ['b'], stoppedBy: 'exhausted' });
    expect(walk.rows[0]?.key).toBe('a');
    const halved = walk.rows.find((entry) => entry.key === 'b')!;
    expect(halved.parsed.subs).toBe('multi');
    expect(halved.scored.reasons).toContain('page_no_ptbr:multi_half');
  });

  it('does not sweep when a PT-BR row is already in the ranking', async () => {
    const leader = row(LEADER, 'a', 50);
    const ptbr = row(PTBR_SEEDED, 'b', 1);
    const multi = row(MULTI_SEEDED, 'c', 1);

    const { readPage, asked } = scripted({
      a: page('a', AUDIO_ONLY),
      b: page('b', WITH_PTBR),
      c: page('c', WITH_PTBR),
    });
    const walk = await walkSecondLevel({
      candidates: [leader, ptbr, multi],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    expect(asked).not.toContain('c');
    expect(walk.multiSweep).toBeNull();
  });

  it('does not let a rejected PT-BR row stand in for the ones it is looking for', async () => {
    // The gate that rejected this row (`title_mismatch`) is exactly why it was never a candidate, so
    // the sweep must still run and still find the multi row's Portuguese page.
    const leader = row(LEADER, 'a', 50);
    const multi = row(MULTI_SEEDED, 'b', 10);
    const rejectedPtbr = row('[Group] Different Title - 01 [1080p][PT-BR]', 'r', 1);
    expect(rejectedPtbr.scored.verdict).toBe('rejected');

    const { readPage, asked } = scripted({
      a: page('a', AUDIO_ONLY),
      b: page('b', WITH_PTBR),
      r: page('r', WITH_PTBR),
    });
    const walk = await walkSecondLevel({
      candidates: [leader, multi, rejectedPtbr],
      rank,
      readPage,
      budget: 1,
      evidence: EVIDENCE,
    });

    expect(asked).toEqual(['a', 'b']);
    expect(walk.multiSweep).toEqual({ keys: ['b'], stoppedBy: 'found_ptbr' });
    expect(walk.rows[0]?.parsed.subs).toBe('ptbr');
  });

  it('does not sweep when the caller asked for no page reads at all', async () => {
    const leader = row(LEADER, 'a', 50);
    const multi = row(MULTI_SEEDED, 'b', 1);

    const { readPage, asked } = scripted({ a: page('a', AUDIO_ONLY), b: page('b', WITH_PTBR) });
    const walk = await walkSecondLevel({
      candidates: [leader, multi],
      rank,
      readPage,
      budget: 0,
      evidence: EVIDENCE,
    });

    expect(asked).toEqual([]);
    expect(walk.multiSweep).toBeNull();
  });

  it('caps the sweep with its own budget and stops on the first promotion', async () => {
    const leader = row(LEADER, 'a', 50);
    const first = row(MULTI_SEEDED, 'b', 10);
    const second = row(MULTI_SEEDED, 'c', 1);

    const capped = scripted({
      a: page('a', AUDIO_ONLY),
      b: page('b', NO_PTBR),
      c: page('c', WITH_PTBR),
    });
    const cappedWalk = await walkSecondLevel({
      candidates: [leader, first, second],
      rank,
      readPage: capped.readPage,
      budget: 1,
      multiSweepBudget: 1,
      evidence: EVIDENCE,
    });
    expect(capped.asked).toEqual(['a', 'b']);
    expect(cappedWalk.multiSweep?.stoppedBy).toBe('budget');
    expect(cappedWalk.multiSweep?.keys).toHaveLength(1);

    const found = scripted({
      a: page('a', AUDIO_ONLY),
      b: page('b', WITH_PTBR),
      c: page('c', WITH_PTBR),
    });
    const foundWalk = await walkSecondLevel({
      candidates: [leader, first, second],
      rank,
      readPage: found.readPage,
      budget: 1,
      evidence: EVIDENCE,
    });
    // One Portuguese release is the answer; the remaining multi rows are not bought.
    expect(found.asked).toEqual(['a', 'b']);
    expect(foundWalk.multiSweep?.stoppedBy).toBe('found_ptbr');
    expect(foundWalk.rows[0]?.parsed.subs).toBe('ptbr');
  });

  it('treats a failed sweep page as no evidence and goes on to the next multi row', async () => {
    const leader = row(LEADER, 'a', 50);
    const failing = row(MULTI_SEEDED, 'b', 50);
    const promoting = row(MULTI_SEEDED, 'c', 10);

    const { readPage, asked } = scripted({
      a: page('a', AUDIO_ONLY),
      b: new Error('HTTP 503'),
      c: page('c', WITH_PTBR),
    });
    const walk = await walkSecondLevel({
      candidates: [leader, failing, promoting],
      rank,
      readPage,
      budget: 1,
      evidence: EVIDENCE,
    });

    expect(asked).toEqual(['a', 'b', 'c']);
    expect(walk.pages.has('b')).toBe(false);
    expect(walk.rows.find((entry) => entry.key === 'b')?.evidenced).toBe(false);
    expect(walk.multiSweep?.stoppedBy).toBe('found_ptbr');
    expect(walk.rows[0]?.parsed.subs).toBe('ptbr');
  });
});

/**
 * T23.1 — the candidate pool. A release nobody seeds is not a candidate, so the walk must not spend
 * a page read on it: the dead row here out-scores the live one and would otherwise be the leader
 * whose page is bought first.
 */
describe('walkSecondLevel — a zero-seeder row is not a candidate (T23.1)', () => {
  it('skips a dead leader without spending its page and reads the seeded row instead', async () => {
    const dead = row(MULTI_S10, 'dead', 0); // 57 points, but nobody seeds it
    const alive = row(ENG_S10, 'alive', 10); // 55 points
    expect(dead.scored.score).toBeGreaterThan(alive.scored.score);

    const { readPage, asked } = scripted({
      dead: page('dead', WITH_PTBR),
      alive: page('alive', 'Audio: Japanese, 1080p, no subtitle information'),
    });

    const walk = await walkSecondLevel({
      candidates: [dead, alive],
      rank,
      readPage,
      budget: 5,
      evidence: EVIDENCE,
    });

    // The dead leader's page was never requested, and the live row's page is the only read.
    expect(asked).toEqual(['alive']);
    expect(walk.pageReads).toBe(1);
    expect(walk.walked).toEqual(['alive']);
    expect(walk.rows.map((entry) => entry.key)).toEqual(['alive']);
  });
});
