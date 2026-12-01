/**
 * Today's detection **and** numbers exactly (T11.1/T12.1 requirement: no score or parse changes on
 * upgrade — retired by T13.3, which re-priced the subtitle values and the seeder tiers on purpose).
 * Order is behaviour: first match wins, and the sets are in reason order.
 */

import { DEFAULT_SEEDER_TIERS } from './seeder.js';
import { createScoringValueSets } from './sets.js';
import type { AttributeRule, ScoringValueSets } from './types.js';

/**
 * Today's detection **and** numbers exactly (T11.1/T12.1 requirement: no score or parse changes on
 * upgrade — retired by T13.3, which re-priced the subtitle values and the seeder tiers on purpose).
 * Order is behaviour: first match wins, and the sets are in reason order.
 */
const DEFAULT_SUBS_VALUES: AttributeRule[] = [
  {
    id: 'ptbr',
    label: 'PT-BR',
    patterns: ['/\\b(?:pt[- ]?br|ptbr|portugu[eê]s|portuguese|brazilian)\\b/i'],
    weight: 30,
  },
  {
    id: 'multi',
    label: 'Multi',
    // A **subtitle** claim only (T15.1): `MULTi`, `MULTi-Audio`, `Dual-Audio` and `Multi-Audio` are
    // scene tags for the *audio* tracks and say nothing about subtitles, so a title that carries
    // only those falls through to `unknown` and the page pass is asked to settle it.
    patterns: [
      '/\\berai-raws\\b/i',
      '/\\b(?:multi[- ]?subs?|multisubs?|multi[- ]?subtitle[sd]?|multi[- ]?legendas?)\\b/i',
    ],
    weight: 26,
  },
  {
    id: 'raw',
    label: 'Raw',
    patterns: ['/\\[raw\\]|\\braw\\b/i'],
    weight: -100,
    // No subtitle track at all: nothing to translate, so the shipped profile prices it out of reach
    // of the four criteria's best case (+78) and of the fixed signals the defaults switch on
    // (trusted +5, category +3, episode +8, season +3): -100 + 97 stays under zero, so the release is
    // `unsure` and never downloaded. A profile that also turns on a preferred group/term or a size
    // ceiling can reach +40 with `raw` and accept it (T13.8 records the bound).
  },
  {
    id: 'eng',
    label: 'Inglês',
    patterns: [
      '/\\beng(?:lish)?\\s*(?:sub(?:s|bed|title[sd]?)?)\\b|\\bsubbed\\b/i',
      '/\\b(?:cr|crunchyroll)\\b/i',
    ],
    weight: 6,
  },
  {
    id: 'unknown',
    label: 'Sem sinal',
    patterns: [],
    weight: 0,
  },
];

const DEFAULT_RESOLUTION_VALUES: AttributeRule[] = [
  {
    id: '2160p',
    label: '2160p',
    patterns: ['/(?<!\\d)2160[pi]\\b|\\b4k\\b|\\buhd\\b/i'],
    weight: 12,
  },
  {
    id: '1080p',
    label: '1080p',
    patterns: ['/(?<!\\d)1080[pi]\\b|(?<!\\d)1920\\s*[x×]\\s*1080\\b|\\bfhd\\b/i'],
    weight: 10,
  },
  {
    id: '720p',
    label: '720p',
    patterns: ['/(?<!\\d)720[pi]\\b|(?<!\\d)1280\\s*[x×]\\s*720\\b/i'],
    weight: 5,
  },
  {
    id: '480p',
    label: '480p',
    patterns: ['/(?<!\\d)480[pi]\\b|(?<!\\d)(?:854|640|720|852)\\s*[x×]\\s*480\\b/i'],
    weight: -5,
  },
];

const DEFAULT_CODEC_VALUES: AttributeRule[] = [
  { id: 'av1', label: 'AV1', patterns: ['/\\bav1\\b/i'], weight: 6 },
  {
    id: 'h265',
    label: 'H.265',
    patterns: ['/\\b(?:h\\.?\\s?265|hevc\\d*|x265)\\b/i'],
    weight: 6,
  },
  { id: 'h264', label: 'H.264', patterns: ['/\\b(?:h\\.?\\s?264|avc|x264)\\b/i'], weight: 3 },
];

const DEFAULT_SOURCE_VALUES: AttributeRule[] = [
  {
    id: 'BD',
    label: 'Blu-ray',
    patterns: ['/\\b(?:bd|bdrip|bdremux|blu-?ray|bdmv)(?![a-z])/i'],
    weight: 8,
  },
  {
    id: 'WEB',
    label: 'WEB',
    patterns: ['/\\b(?:web|webrip|web-?dl|webdl|cr|crunchyroll)(?![a-z])/i'],
    weight: 5,
  },
  {
    id: 'DVD',
    label: 'DVD',
    patterns: ['/\\b(?:dvd|dvdrip|dvd5|dvd9)(?![a-z])/i'],
    weight: 0,
  },
  {
    id: 'TV',
    label: 'TV',
    patterns: ['/\\b(?:tv|tvrip|hdtv)(?![a-z])/i'],
    weight: 2,
  },
];

export const DEFAULT_VALUE_SETS: ScoringValueSets = createScoringValueSets(
  [
    { id: 'subs', label: 'Legendas', keyPrefix: 'subs', values: DEFAULT_SUBS_VALUES },
    {
      id: 'resolution',
      label: 'Resolução',
      keyPrefix: 'res',
      values: DEFAULT_RESOLUTION_VALUES,
    },
    { id: 'codec', label: 'Codec', keyPrefix: 'codec', values: DEFAULT_CODEC_VALUES },
    { id: 'source', label: 'Fonte', keyPrefix: 'source', values: DEFAULT_SOURCE_VALUES },
  ],
  DEFAULT_SEEDER_TIERS,
);

/** The Nyaa category ids a search may use by default (`1_3` English, `1_2` non-English). */
export const DEFAULT_SCORING_CATEGORIES: readonly string[] = ['1_3', '1_2'];
