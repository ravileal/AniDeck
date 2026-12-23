import { describe, expect, it } from 'vitest';
import {
  getFranchiseKey,
  getFranchiseSeasonTerms,
  buildFranchiseSeasonSearchTerms,
  FRANCHISE_SEASON_TERMS,
  buildFranchiseSeasonSearchTerms as buildTerms,
} from '../src/nyaa-season-terms.js';
import { searchTerms } from '../src/nyaa-query.js';

describe('nyaa-season-terms — franchise-specific season terms', () => {
  describe('getFranchiseKey', () => {
    it('finds Dragon Ball Z', () => {
      expect(getFranchiseKey('Dragon Ball Z')).toBe('dragon ball z');
      expect(getFranchiseKey('Dragon Ball Z 1-291')).toBe('dragon ball z');
    });

    it('finds Sword Art Online', () => {
      expect(getFranchiseKey('Sword Art Online')).toBe('sword art online');
      expect(getFranchiseKey('Sword Art Online Alicization')).toBe('sword art online');
      expect(getFranchiseKey('Sword Art Online War of Underworld')).toBe('sword art online');
    });

    it('finds Slime', () => {
      expect(getFranchiseKey('That Time I Got Reincarnated as a Slime')).toBe(
        'that time i got reincarnated as a slime',
      );
    });

    it('returns null for unknown franchises', () => {
      expect(getFranchiseKey('Unknown Anime')).toBeNull();
      expect(getFranchiseKey('')).toBeNull();
    });
  });

  describe('getFranchiseSeasonTerms', () => {
    it('returns DBZ season 1 terms', () => {
      const terms = getFranchiseSeasonTerms('dragon ball z', 1);
      expect(terms).toContain('1-291');
      expect(terms).toContain('291 episodes');
    });

    it('returns DBZ season 2 terms (AniList franchise season)', () => {
      const terms = getFranchiseSeasonTerms('dragon ball z', 2);
      expect(terms).toContain('1-291');
      expect(terms).toContain('291 episodes');
    });

    it('returns SAO S3 terms', () => {
      const terms = getFranchiseSeasonTerms('sword art online', 3);
      expect(terms).toContain('Alicization');
      expect(terms).toContain('Alicization Lycoris');
    });

    it('returns SAO S4 terms', () => {
      const terms = getFranchiseSeasonTerms('sword art online', 4);
      expect(terms).toContain('War of Underworld');
    });

    it('returns empty for unknown season', () => {
      expect(getFranchiseSeasonTerms('dragon ball z', 5)).toEqual([]);
    });

    it('returns empty for unknown franchise', () => {
      expect(getFranchiseSeasonTerms('unknown', 1)).toEqual([]);
    });
  });

  describe('buildFranchiseSeasonSearchTerms', () => {
    it('returns DBZ S1 terms', () => {
      const terms = buildFranchiseSeasonSearchTerms('Dragon Ball Z', 1);
      expect(terms).toContain('1-291');
      expect(terms).toContain('291 episodes');
    });

    it('returns SAO S3 terms', () => {
      const terms = buildFranchiseSeasonSearchTerms('Sword Art Online', 3);
      expect(terms).toContain('Alicization');
    });

    it('returns SAO S4 terms', () => {
      const terms = buildFranchiseSeasonSearchTerms('Sword Art Online', 4);
      expect(terms).toContain('War of Underworld');
    });

    it('returns empty for unknown franchise', () => {
      const terms = buildFranchiseSeasonSearchTerms('Unknown Anime', 1);
      expect(terms).toEqual([]);
    });

    it('filters out terms already in title', () => {
      // Title already contains "Alicization" - should not duplicate
      const terms = buildFranchiseSeasonSearchTerms('Sword Art Online Alicization', 3);
      expect(terms).not.toContain('Alicization');
    });
  });

  describe('searchTerms integration', () => {
    it('includes franchise terms for DBZ S1', () => {
      const terms = searchTerms('Dragon Ball Z', 1);
      // Base terms: title, S01, Multi
      expect(terms).toContain('Dragon Ball Z');
      expect(terms).toContain('Dragon Ball Z S01');
      expect(terms).toContain('Dragon Ball Z Multi');
      // Franchise terms
      expect(terms).toContain('1-291');
      expect(terms).toContain('291 episodes');
    });

    it('includes franchise terms for SAO S3', () => {
      const terms = searchTerms('Sword Art Online', 3);
      expect(terms).toContain('Sword Art Online');
      expect(terms).toContain('Sword Art Online S03');
      expect(terms).toContain('Sword Art Online Multi');
      // Franchise terms
      expect(terms).toContain('Alicization');
      expect(terms).toContain('Alicization Lycoris');
    });

    it('includes franchise terms for SAO S4', () => {
      const terms = searchTerms('Sword Art Online', 4);
      expect(terms).toContain('War of Underworld');
    });

    it('includes franchise terms for Slime S2', () => {
      const terms = searchTerms('That Time I Got Reincarnated as a Slime', 2);
      expect(terms).toContain('Season 2');
      expect(terms).toContain('The Magic Empire');
    });

    it('no franchise terms for unknown anime', () => {
      const terms = searchTerms('Unknown Anime', 1);
      expect(terms).toEqual(['Unknown Anime', 'Unknown Anime S01', 'Unknown Anime Multi']);
    });

    it('no franchise terms when season not provided', () => {
      const terms = searchTerms('Dragon Ball Z', undefined);
      expect(terms).toEqual(['Dragon Ball Z', 'Dragon Ball Z Multi']);
    });

    it('no standalone "Alicization" term when already in title', () => {
      // Title already contains "Alicization" - should not add standalone "Alicization"
      // but "Alicization Lycoris" is a different unique term and should be added
      const terms = searchTerms('Sword Art Online Alicization', 3);
      const standaloneAlicization = terms.filter(
        (t) =>
          t.toLowerCase() === 'alicization' || t.toLowerCase() === 'sword art online alicization', // base title
      ).length;
      // Only the base title should match "alicization" exactly (no standalone "Alicization" term added)
      expect(terms.filter((t) => t.toLowerCase() === 'alicization').length).toBe(0);
      // "Alicization Lycoris" is a different unique term and should be added
      expect(terms).toContain('Alicization Lycoris');
    });

    it('season term SXX still generated', () => {
      const terms = searchTerms('Dragon Ball Z', 1);
      expect(terms).toContain('Dragon Ball Z S01');
    });

    it('multi-sub term still generated', () => {
      const terms = searchTerms('Dragon Ball Z', 1);
      expect(terms).toContain('Dragon Ball Z Multi');
    });
  });

  describe('FRANCHISE_SEASON_TERMS map', () => {
    it('contains expected franchises', () => {
      expect(FRANCHISE_SEASON_TERMS.has('dragon ball z')).toBe(true);
      expect(FRANCHISE_SEASON_TERMS.has('sword art online')).toBe(true);
      expect(FRANCHISE_SEASON_TERMS.has('that time i got reincarnated as a slime')).toBe(true);
      expect(FRANCHISE_SEASON_TERMS.has('food wars')).toBe(true);
      expect(FRANCHISE_SEASON_TERMS.has('overlord')).toBe(true);
      expect(FRANCHISE_SEASON_TERMS.has('re:zero')).toBe(true);
    });

    it('each franchise has valid season terms', () => {
      for (const [key, franchise] of FRANCHISE_SEASON_TERMS) {
        for (const [season, terms] of franchise.seasonTerms) {
          expect(Number.isInteger(season)).toBe(true);
          expect(season).toBeGreaterThan(0);
          expect(terms.length).toBeGreaterThan(0);
          for (const term of terms) {
            expect(typeof term).toBe('string');
            expect(term.length).toBeGreaterThan(0);
          }
        }
      }
    });
  });
});
