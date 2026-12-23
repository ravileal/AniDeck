/**
 * Franchise-specific season subtitle search terms for Nyaa.
 *
 * These are UNIQUE identifiers that only match releases of a specific franchise's season.
 * Generic terms like "Season 2", "S02", "2nd Season" are EXCLUDED because they match
 * any anime's second season.
 *
 * Only add terms that are EXCLUSIVE to the franchise (subtitle, episode range, unique word).
 * The search is OR logic: base title OR franchise-specific term.
 *
 * Source: AniList season titles + episode ranges unique to the franchise.
 */
export interface FranchiseSeasonTerms {
  /** Map of season number -> array of unique subtitle terms */
  readonly seasonTerms: ReadonlyMap<number, readonly string[]>;
}

/** Known franchises with unique season identifiers (subtitle, episode range, etc.) */
export const FRANCHISE_SEASON_TERMS: ReadonlyMap<string, FranchiseSeasonTerms> = new Map([
  // Dragon Ball Z (AniList season 2 = DBZ, 291 episodes)
  [
    'dragon ball z',
    {
      seasonTerms: new Map([
        [1, ['1-291', '291 episodes']], // AniList season 1 = DBZ (but DB is separate)
      ]),
    },
  ],

  // Sword Art Online (S1=SAO, S2=SAO II, S3=Alicization, S4=War of Underworld)
  [
    'sword art online',
    {
      seasonTerms: new Map([
        [3, ['Alicization', 'Alicization Lycoris']],
        [4, ['War of Underworld', 'War of Underworld -Alicization-']],
      ]),
    },
  ],

  // That Time I Got Reincarnated as a Slime (S2 subtitle unique)
  [
    'that time i got reincarnated as a slime',
    {
      seasonTerms: new Map([
        [2, ['Season 2', 'The Magic Empire']],
        [3, ['Season 3', 'Saint-Demon Clash']],
      ]),
    },
  ],

  // Food Wars (subtitles unique)
  [
    'food wars',
    {
      seasonTerms: new Map([
        [2, ['The Second Plate']],
        [3, ['The Third Plate']],
        [4, ['The Fourth Plate']],
        [5, ['The Fifth Plate']],
      ]),
    },
  ],

  // Overlord (subtitles unique)
  [
    'overlord',
    {
      seasonTerms: new Map([
        [2, ['The Dark Warrior']],
        [3, ['The Holy Kingdom']],
        [4, ['The Sacred Kingdom']],
      ]),
    },
  ],

  // Re:Zero (subtitles unique)
  [
    're:zero',
    {
      seasonTerms: new Map([
        [2, ['The Frozen Bond', 'Part 2']],
        [3, ['The Counterattack']],
      ]),
    },
  ],

  // Shield Hero
  [
    'the rising of the shield hero',
    {
      seasonTerms: new Map([
        [2, ['Season 2', 'The Rising of the Shield Hero 2']],
        [3, ['Season 3', 'The Rising of the Shield Hero 3']],
      ]),
    },
  ],

  // My Hero Academia (unique subtitles per season)
  [
    'my hero academia',
    {
      seasonTerms: new Map([
        [2, ['Heroes Rising']],
        [3, ['Heroes Rising', 'Two Heroes']], // movies
        [4, ['World Heroes Mission']],
        [5, ['My Hero Academia 5']],
        [6, ['My Hero Academia 6']],
        [7, ['My Hero Academia 7']],
      ]),
    },
  ],

  // Attack on Titan (subtitles unique)
  [
    'attack on titan',
    {
      seasonTerms: new Map([
        [2, ['Attack on Titan 2', 'Season 2']],
        [3, ['Attack on Titan 3', 'Season 3']],
        [4, ['The Final Season', 'Final Season']],
      ]),
    },
  ],

  // Demon Slayer (arcs)
  [
    'demon slayer',
    {
      seasonTerms: new Map([
        [2, ['Mugen Train', 'Entertainment District']],
        [3, ['Swordsmith Village']],
        [4, ['Hashira Training']],
      ]),
    },
  ],

  // Jujutsu Kaisen
  [
    'jujutsu kaisen',
    {
      seasonTerms: new Map([[2, ['Shibuya Incident']]]),
    },
  ],

  // Spy x Family
  [
    'spy x family',
    {
      seasonTerms: new Map([[2, ['Season 2']]]),
    },
  ],

  // Chainsaw Man
  [
    'chainsaw man',
    {
      seasonTerms: new Map([[2, ['Chainsaw Man 2']]]),
    },
  ],
]);

/**
 * Normalize a title for franchise lookup: lowercase, trim, remove punctuation.
 */
function normalizeFranchiseTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[™®©]/g, '')
    .replace(/[.:;!?]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Get the known franchise key for a title, if any.
 */
export function getFranchiseKey(title: string): string | null {
  const normalized = normalizeFranchiseTitle(title);
  for (const [key] of FRANCHISE_SEASON_TERMS) {
    if (normalized.includes(key)) return key;
  }
  return null;
}

/**
 * Get unique season subtitle terms for a franchise and season.
 * Returns empty array if no unique terms are known.
 */
export function getFranchiseSeasonTerms(franchiseKey: string, season: number): readonly string[] {
  const franchise = FRANCHISE_SEASON_TERMS.get(franchiseKey);
  if (!franchise) return [];
  const terms = franchise.seasonTerms.get(season);
  return terms ?? [];
}

/**
 * Generate additional search terms for a franchise's specific season.
 * These are ADDITIVE (OR logic) - they don't replace the base title search.
 */
export function buildFranchiseSeasonSearchTerms(title: string, season: number): readonly string[] {
  const franchiseKey = getFranchiseKey(title);
  if (!franchiseKey) return [];

  const terms = getFranchiseSeasonTerms(franchiseKey, season);
  // Filter out terms that are already contained in the base title (case-insensitive)
  const baseLower = title.toLowerCase();
  return terms.filter((term) => !baseLower.includes(term.toLowerCase()));
}
