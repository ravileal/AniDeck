import { describe, expect, it } from 'vitest';
import type { CoverageVerdict } from '../../src/queue/pack-coverage.js';
import { classifyCoverage, coverageReason } from '../../src/queue/pack-coverage.js';
import type { TorrentFile } from '../../src/queue/transmission.port.js';
import { selectedFileIndices } from '../../src/queue/transmission.wanted.js';
import type { EpisodeFileTarget } from '../../src/queue/transmission.wanted.js';
import { isUnlabeledBatch } from '../../src/releases/releases.parsed.js';

/**
 * Pack Coverage & Fallback (plan `2026-12-22-pack-coverage-fallback`, task 2): the pure
 * classifier that reads a torrent's REAL file list against the episodes a queue row asked for.
 * Every rule of the approved design gets a case here: single covered, missing, the `vN` version
 * rule (resolved and unresolved), the disjointness of the three buckets, the folder-leak guard,
 * season scoping, the measured DBZ shape (291 files, E08 absent, E18 duplicated as `v2`) and the
 * `coverageReason` strings. Measured with positive AND negative assertions on every verdict.
 */

const file = (index: number, name: string): TorrentFile => ({
  index,
  name,
  size: 1_000_000,
  bytesCompleted: 0,
  wanted: true,
});

const seasonTarget = (season: number, episodes: number[]): EpisodeFileTarget => ({
  season,
  episodes,
});

const range = (start: number, end: number): number[] =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index);

/**
 * The measured production shape (release 1147, `[King Cold] Dragon Ball Z 1-291`): 291 files,
 * 290 unique episodes, E08 absent, E18 duplicated as a `v2` re-encode — the same list the
 * `pack-missing-e08-duplicate-e18` preset of `tests/fake-transmission/scenario.mjs` serves.
 */
const dbzFiles = (): TorrentFile[] => {
  const folder = '[King Cold] Dragon Ball Z 1-291 [BD 1080p]';
  const files: TorrentFile[] = [];
  for (const episode of range(1, 291)) {
    if (episode === 8) continue;
    const code = `S01E${String(episode).padStart(2, '0')}`;
    files.push(file(files.length, `${folder}/Dragon Ball Z - ${code}.mkv`));
    if (episode === 18) files.push(file(files.length, `${folder}/Dragon Ball Z - S01E18v2.mkv`));
  }
  return files;
};

/** Every bucket pairwise disjoint — an episode can never sit in two verdicts at once. */
const expectDisjoint = (verdict: CoverageVerdict): void => {
  const covered = new Set(verdict.covered);
  const missing = new Set(verdict.missing);
  const ambiguous = new Set(verdict.ambiguous.map((entry) => entry.episode));
  for (const episode of verdict.covered) {
    expect(missing.has(episode)).toBe(false);
    expect(ambiguous.has(episode)).toBe(false);
  }
  for (const episode of verdict.missing) {
    expect(covered.has(episode)).toBe(false);
    expect(ambiguous.has(episode)).toBe(false);
  }
};

/**
 * The measured production shape of release 1145 (spec 65): 39 files using the `.NNN.` marker,
 * `Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv`, inside their own folder.
 */
const pack1145Files = (): TorrentFile[] => {
  const folder = '[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio';
  return range(1, 39).map((episode) =>
    file(
      episode - 1,
      `${folder}/Dragon Ball Z.${String(episode).padStart(3, '0')}.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv`,
    ),
  );
};

describe('classifyCoverage', () => {
  it('covers every target when the pack holds exactly one file per episode', () => {
    const files = [
      file(0, 'Show/Show - S01E01.mkv'),
      file(1, 'Show/Show - S01E02.mkv'),
      file(2, 'Show/Show - S01E03.mkv'),
    ];
    const verdict = classifyCoverage(files, [seasonTarget(1, [1, 2, 3])]);
    expect(verdict.covered).toEqual([1, 2, 3]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBeNull();
    expectDisjoint(verdict);
  });

  it('marks the episode no file names as missing and the reason names it', () => {
    const files = [file(0, 'Show - S01E01.mkv'), file(1, 'Show - S01E03.mkv')];
    const verdict = classifyCoverage(files, [seasonTarget(1, [1, 2, 3])]);
    expect(verdict.covered).toEqual([1, 3]);
    expect(verdict.missing).toEqual([2]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:2');
    expectDisjoint(verdict);
  });

  it('misses every target episode when the file list is empty', () => {
    const verdict = classifyCoverage([], [seasonTarget(1, [1, 2])]);
    expect(verdict.covered).toEqual([]);
    expect(verdict.missing).toEqual([1, 2]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:1');
  });

  it('answers a clean verdict when the row asks for nothing', () => {
    const verdict = classifyCoverage([file(0, 'Show - S01E01.mkv')], []);
    expect(verdict).toEqual({ covered: [], missing: [], ambiguous: [] });
    expect(coverageReason(verdict)).toBeNull();
  });

  it('resolves a version duplicate to the highest version and stays covered', () => {
    const files = [file(4, 'Show - S01E01.mkv'), file(9, 'Show - S01E01v2.mkv')];
    const verdict = classifyCoverage(files, [seasonTarget(1, [1])]);
    expect(verdict.covered).toEqual([1]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBeNull();
  });

  it('never lets a duplicate cover a DIFFERENT missing episode', () => {
    const files = [file(0, 'Show - S01E01.mkv'), file(1, 'Show - S01E01v2.mkv')];
    const verdict = classifyCoverage(files, [seasonTarget(1, [1, 2])]);
    expect(verdict.covered).toEqual([1]);
    expect(verdict.missing).toEqual([2]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:2');
    expectDisjoint(verdict);
  });

  it('resolves v2 + v3 without the unsuffixed original, and v10 over v9 numerically', () => {
    const withoutOriginal = classifyCoverage(
      [file(0, 'Show - S01E01v2.mkv'), file(1, 'Show - S01E01v3.mkv')],
      [seasonTarget(1, [1])],
    );
    expect(withoutOriginal.covered).toEqual([1]);
    expect(withoutOriginal.ambiguous).toEqual([]);

    const numeric = classifyCoverage(
      [file(0, 'Show - S01E02v9.mkv'), file(1, 'Show - S01E02v10.mkv')],
      [seasonTarget(1, [2])],
    );
    expect(numeric.covered).toEqual([2]);
    expect(numeric.ambiguous).toEqual([]);
  });

  it('marks two distinct files for one episode ambiguous with chosen null', () => {
    const files = [file(3, 'Show - S01E03.mkv'), file(42, 'Show - S01E03 [BD].mkv')];
    const verdict = classifyCoverage(files, [seasonTarget(1, [3])]);
    expect(verdict.covered).toEqual([]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.ambiguous).toEqual([{ season: 1, episode: 3, indices: [3, 42], chosen: null }]);
    expect(coverageReason(verdict)).toBe('pack_ambiguous_episode:3');
    expectDisjoint(verdict);
  });

  it('marks two files with the identical basename ambiguous (a version tie)', () => {
    const files = [file(0, 'Folder A/Show - S01E04.mkv'), file(1, 'Folder B/Show - S01E04.mkv')];
    const verdict = classifyCoverage(files, [seasonTarget(1, [4])]);
    expect(verdict.covered).toEqual([]);
    expect(verdict.ambiguous).toEqual([{ season: 1, episode: 4, indices: [0, 1], chosen: null }]);
    expect(coverageReason(verdict)).toBe('pack_ambiguous_episode:4');
  });

  it('marks a version duplicate with a different extension ambiguous', () => {
    const files = [file(0, 'Show - S01E05.mkv'), file(1, 'Show - S01E05v2.avi')];
    const verdict = classifyCoverage(files, [seasonTarget(1, [5])]);
    expect(verdict.covered).toEqual([]);
    expect(verdict.ambiguous).toEqual([{ season: 1, episode: 5, indices: [0, 1], chosen: null }]);
  });

  it('never lets a folder name leak an episode into every file', () => {
    const folder = '[Group] Show S01E08 Complete';
    const files = [
      file(0, `${folder}/Show - S01E01.mkv`),
      file(1, `${folder}/Show - S01E02.mkv`),
      file(2, `${folder}/Show - S01E03.mkv`),
    ];
    const verdict = classifyCoverage(files, [seasonTarget(1, range(1, 8))]);
    expect(verdict.covered).toEqual([1, 2, 3]);
    expect(verdict.missing).toEqual([4, 5, 6, 7, 8]);
    expect(verdict.covered).not.toContain(8);
    expect(verdict.ambiguous).toEqual([]);
    expectDisjoint(verdict);
  });

  it('never lets a .NNN. folder name leak an episode into every file', () => {
    const folder = '[Group] Show.005.Complete';
    const files = [file(0, `${folder}/Show - S01E01.mkv`), file(1, `${folder}/Show - S01E02.mkv`)];
    const verdict = classifyCoverage(files, [seasonTarget(1, [5])]);
    expect(verdict.covered).toEqual([]);
    expect(verdict.missing).toEqual([5]);
  });

  it('classifies the 1145 .001..039 dot-number pack: episodes 5, 6 and 11 are covered', () => {
    const files = pack1145Files();
    expect(files).toHaveLength(39);
    const verdict = classifyCoverage(files, [seasonTarget(2, [5, 6, 11])]);
    expect(verdict.covered).toEqual([5, 6, 11]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBeNull();
    expectDisjoint(verdict);
  });

  it('selects the right .NNN. file indices of the 1145 pack and reports absent episodes', () => {
    const files = pack1145Files();
    const selection = selectedFileIndices(files, [seasonTarget(2, [5, 6, 11])]);
    expect(selection.missing).toEqual([]);
    expect(selection.indices).toEqual([4, 5, 10]);
    expect(selection.indices.map((index) => files[index]?.name)).toEqual([
      expect.stringContaining('.005.'),
      expect.stringContaining('.006.'),
      expect.stringContaining('.011.'),
    ]);

    const absent = selectedFileIndices(files, [seasonTarget(2, [40])]);
    expect(absent.indices).toEqual([]);
    expect(absent.missing).toEqual([40]);
  });

  it('classifies per season: another season never covers the target season', () => {
    const files = [file(0, 'Show - S02E05.mkv'), file(1, 'Show - S01E05.mkv')];
    const seasonTwo = classifyCoverage(files, [seasonTarget(2, [5])]);
    expect(seasonTwo.covered).toEqual([5]);
    expect(seasonTwo.missing).toEqual([]);

    const seasonOne = classifyCoverage([file(0, 'Show - S02E05.mkv')], [seasonTarget(1, [5])]);
    expect(seasonOne.covered).toEqual([]);
    expect(seasonOne.missing).toEqual([5]);
    expect(coverageReason(seasonOne)).toBe('pack_missing_episode:5');
  });

  it('classifies the DBZ shape: 291 files, E08 missing, E18 resolved by the version rule', () => {
    const files = dbzFiles();
    expect(files).toHaveLength(291);
    const verdict = classifyCoverage(files, [seasonTarget(1, range(1, 291))]);
    expect(verdict.missing).toEqual([8]);
    expect(verdict.covered).not.toContain(8);
    expect(verdict.covered).toHaveLength(290);
    expect(verdict.covered).toContain(18);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:8');
    expectDisjoint(verdict);
  });

  it('keeps verdicts deterministic and leaves the inputs untouched', () => {
    const files = [
      file(0, 'Show - S01E01.mkv'),
      file(1, 'Show - S01E02.mkv'),
      file(2, 'Show - S01E02v2.mkv'),
      file(3, 'Show - S01E04.mkv'),
      file(4, 'Show - S01E04 [BD].mkv'),
    ];
    const targets = [seasonTarget(1, [1, 2, 3, 4])];
    const filesBefore = JSON.stringify(files);
    const targetsBefore = JSON.stringify(targets);
    const first = classifyCoverage(files, targets);
    const second = classifyCoverage(files, targets);
    expect(second).toEqual(first);
    expect(JSON.stringify(files)).toBe(filesBefore);
    expect(JSON.stringify(targets)).toBe(targetsBefore);
  });
});

describe('coverageReason', () => {
  it('is null when every episode is covered', () => {
    const verdict = classifyCoverage([file(0, 'Show - S01E01.mkv')], [seasonTarget(1, [1])]);
    expect(coverageReason(verdict)).toBeNull();
  });

  it('names the lowest missing episode when several are missing', () => {
    const verdict = classifyCoverage([], [seasonTarget(1, [7, 4])]);
    expect(verdict.missing).toEqual([4, 7]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:4');
  });

  it('names the ambiguous episode when only duplicates fail', () => {
    const verdict = classifyCoverage(
      [file(0, 'Show - S01E06.mkv'), file(1, 'Show - S01E06 [BD].mkv')],
      [seasonTarget(1, [6])],
    );
    expect(coverageReason(verdict)).toBe('pack_ambiguous_episode:6');
  });

  it('prefers the missing episode over the ambiguous one', () => {
    const files = [
      file(0, 'Show - S01E06.mkv'),
      file(1, 'Show - S01E06 [BD].mkv'),
      file(2, 'Show - S01E07.mkv'),
    ];
    const verdict = classifyCoverage(files, [seasonTarget(1, [6, 7, 8])]);
    expect(verdict.missing).toEqual([8]);
    expect(verdict.ambiguous).toHaveLength(1);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:8');
  });

  it('is null for a clean empty verdict', () => {
    expect(coverageReason({ covered: [], missing: [], ambiguous: [] })).toBeNull();
  });
});

// =====================================================================================
// Approach 2: an explicitly unlabeled whole-series batch has no declared season. When
// its real file list carries at most ONE distinct Sxx label, that label is not
// foreign-season evidence; explicitly labeled releases and multi-label lists stay strict.
// =====================================================================================

/** Exact production release 1147 shape: 291 files, S01E01..S01E291, E08 absent, E18 duplicate
 * by two distinct names (`S01E18` + `S01E018`) — not a vN version pair. */
const dbzProductionFiles = (): TorrentFile[] => {
  const folder = '[King Cold] Dragon Ball Z 1-291 [BD 1080p]';
  const files: TorrentFile[] = [];
  for (const episode of range(1, 291)) {
    if (episode === 8) continue;
    files.push(
      file(
        files.length,
        `${folder}/[King Cold] Dragon Ball Z S01E${String(episode).padStart(2, '0')}.mkv`,
      ),
    );
    if (episode === 18) {
      files.push(file(files.length, `${folder}/[King Cold] Dragon Ball Z S01E018.mkv`));
    }
  }
  return files;
};

describe('classifyCoverage — unlabeled whole-series batch (Approach 2)', () => {
  it('covers present season-2 episodes of the production DBZ S01 batch and never invents a missing present episode', () => {
    const files = dbzProductionFiles();
    expect(files).toHaveLength(291);
    const verdict = classifyCoverage(files, [seasonTarget(2, [1, 2, 7, 9])], {
      unlabeledBatch: true,
    });
    expect(verdict.covered).toEqual([1, 2, 7, 9]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBeNull();
    expectDisjoint(verdict);
  });

  it('still marks genuinely absent E08 missing and never marks a present episode missing', () => {
    const verdict = classifyCoverage(dbzProductionFiles(), [seasonTarget(2, [1, 8])], {
      unlabeledBatch: true,
    });
    expect(verdict.covered).toEqual([1]);
    expect(verdict.missing).toEqual([8]);
    expect(verdict.ambiguous).toEqual([]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:8');
    expectDisjoint(verdict);
  });

  it('classifies the production E18 distinct-name duplicate ambiguous for a season-2 request', () => {
    const files = dbzProductionFiles();
    const verdict = classifyCoverage(files, [seasonTarget(2, [18])], { unlabeledBatch: true });
    expect(verdict.covered).toEqual([]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.ambiguous).toHaveLength(1);
    expect(verdict.ambiguous[0]).toMatchObject({ season: 2, episode: 18, chosen: null });
    expect(verdict.ambiguous[0]?.indices).toHaveLength(2);
    expect(coverageReason(verdict)).toBe('pack_ambiguous_episode:18');
    expectDisjoint(verdict);
  });

  it('stays strict without the unlabeled-batch context (pinned default semantics)', () => {
    const verdict = classifyCoverage(dbzProductionFiles(), [seasonTarget(2, [1, 2, 7, 9])]);
    expect(verdict.covered).toEqual([]);
    expect(verdict.missing).toEqual([1, 2, 7, 9]);
    expect(coverageReason(verdict)).toBe('pack_missing_episode:1');
  });

  it('keeps a mixed S01/S02 file list strict even with the unlabeled-batch flag', () => {
    const files = [
      file(0, 'Show/Season 01/Show - S01E01.mkv'),
      file(1, 'Show/Season 01/Show - S01E02.mkv'),
      file(2, 'Show/Season 02/Show - S02E01.mkv'),
    ];
    const covered = classifyCoverage(files, [seasonTarget(2, [1])], { unlabeledBatch: true });
    expect(covered.covered).toEqual([1]);
    expect(covered.missing).toEqual([]);

    const leaked = classifyCoverage(files, [seasonTarget(2, [1, 2])], { unlabeledBatch: true });
    expect(leaked.covered).toEqual([1]);
    expect(leaked.missing).toEqual([2]);
    expect(leaked.missing).not.toContain(1);
    expect(coverageReason(leaked)).toBe('pack_missing_episode:2');
  });

  it('never relaxes a single-label list for an explicitly labeled foreign season (flag absent)', () => {
    const verdict = classifyCoverage([file(0, 'Show - S01E05.mkv')], [seasonTarget(2, [5])], {
      unlabeledBatch: false,
    });
    expect(verdict.covered).toEqual([]);
    expect(verdict.missing).toEqual([5]);
  });
});

describe('isUnlabeledBatch', () => {
  it('is true only for a seasonless multi-episode pack/batch', () => {
    expect(
      isUnlabeledBatch({
        resolution: '1080p',
        season: null,
        isSeasonPack: true,
        isBatch: true,
        episodes: range(1, 291),
      }),
    ).toBe(true);
    expect(isUnlabeledBatch({ season: null, isSeasonPack: true, episodes: range(1, 291) })).toBe(
      true,
    );
    expect(isUnlabeledBatch({ season: 2, isSeasonPack: true, episodes: range(1, 291) })).toBe(
      false,
    );
    expect(isUnlabeledBatch({ season: null, isSeasonPack: true, episodes: [8] })).toBe(false);
    expect(isUnlabeledBatch({ season: null, episodes: range(1, 291) })).toBe(false);
    expect(isUnlabeledBatch({ season: null, isBatch: false, episodes: range(1, 291) })).toBe(false);
    expect(isUnlabeledBatch(null)).toBe(false);
  });
});
