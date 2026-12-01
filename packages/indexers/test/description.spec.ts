import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DESCRIPTION_PARSER_VERSION,
  MAX_DESCRIPTION_CHARS,
  descriptionIndexerFor,
  extractFileNames,
  extractReleaseFiles,
  fetchReleaseDescription,
  parseDescriptionPage,
  parseFileSize,
  supportsDescription,
} from '../src/description.js';
import {
  descriptionSearchText,
  descriptionSubtitleVerdict,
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
 * The committed page captures (`test/fixtures/pages/`, see its README): one real Nyaa view page and
 * one real TokyoTosho details page, captured 2026-12-01 with only `<head>` chrome, navigation, ads
 * and side panels trimmed. Every assertion about a real page reads these files instead of a
 * hand-trimmed snippet, so a change the sites make to their markup fails here.
 */
const PAGES_DIR = fileURLToPath(new URL('./fixtures/pages/', import.meta.url));

function pageCapture(name: string): string {
  return readFileSync(`${PAGES_DIR}${name}`, 'utf8');
}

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

describe('the release page settles the subtitle language (T15.1)', () => {
  /** The measured KAF page (`https://nyaa.si/view/2104695`), trimmed to the lines that matter. */
  const kafPage = {
    url: 'https://nyaa.si/view/2104695',
    text: [
      '⟪  Sousou No Frieren (Saison 1)  ⟫',
      '🎧 MULTi VF/VOSTFR • 🎥 1080p • 🖥️ HEVC x265 10bits • 🔊 AAC 2.0',
      '🎬 Qualité (Source) : BluRay 1080p (PMR)',
      '🔉 Codec Audio : AAC à 296/128 kbps',
      '💬 Sous-titres : Français (Aoi-Project)',
    ].join('\n'),
    files: [
      'Sousou.No.Frieren.S01E01.MULTi.1080p.BluRay.x265-KAF.mkv',
      'Sousou.No.Frieren.S01E02.MULTi.1080p.BluRay.x265-KAF.mkv',
    ],
  };

  it('keeps the measured KAF pack unknown, naming the French track', () => {
    const parsed = parseRelease(
      'Sousou.No.Frieren.S01.MULTi.1080p.BluRay.x265-KAF',
      DEFAULT_VALUE_SETS,
      'Anime - Non-English-translated',
      kafPage,
    );

    expect(parsed.subs).not.toBe('ptbr');
    expect(parsed.subs).not.toBe('multi');
    expect(parsed.subs).toBe('unknown');
    expect(parsed.reasons).toEqual(['page_subs:fr']);
    expect(parsed.described).toBe(true);
  });

  it('promotes an undecided title to ptbr when the page declares Portuguese', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p][HEVC]',
      DEFAULT_VALUE_SETS,
      null,
      page('Sinopse\nLegendas: PT-BR e Inglês'),
    );

    expect(parsed.subs).toBe('ptbr');
    expect(parsed.reasons).toEqual(['page_subs:ptbr']);
  });

  it("reads the spec's short Portuguese declaration too", () => {
    expect(
      parseRelease('[Group] Show - 01', DEFAULT_VALUE_SETS, null, page('Legendas: PT')).subs,
    ).toBe('ptbr');
  });

  it('reads a ptbr subtitle file name the prose never mentions', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Sinopse do episódio', ['[Group] Show - 01.ptbr.ass']),
    );

    expect(parsed.subs).toBe('ptbr');
    expect(parsed.reasons).toEqual(['page_subs:ptbr']);
  });

  it('makes two declared languages without PT multi', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Sous-titres : Français, Español'),
    );

    expect(parsed.subs).toBe('multi');
    expect(parsed.reasons).toEqual(['page_subs:multi:fr+es']);
  });

  it('never reads one foreign language as ptbr or multi', () => {
    const spanish = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Subtítulos: Español'),
    );

    expect(spanish.subs).toBe('unknown');
    expect(spanish.reasons).toEqual(['page_subs:es']);
  });

  it('ignores audio languages: only a subtitle line is a subtitle claim', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Audio : Français, English, Deutsch\nSinopse do episódio'),
    );

    expect(parsed.subs).toBe('unknown');
    expect(parsed.reasons).toBeUndefined();
  });

  it('keeps the title-only class when the page is unreadable or silent', () => {
    const undecided = parseRelease('[Group] Show - 01 [1080p][PT-BR]', DEFAULT_VALUE_SETS);

    expect(undecided.subs).toBe('ptbr');
    expect(undecided.reasons).toBeUndefined();
    expect(
      parseRelease('[Group] Show - 01', DEFAULT_VALUE_SETS, null, page('Sinopse')).reasons,
    ).toBe(undefined);
  });

  it('does not overwrite a class the title already stated', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p][PT-BR]',
      DEFAULT_VALUE_SETS,
      null,
      page('Sous-titres : Français'),
    );

    expect(parsed.subs).toBe('ptbr');
    // The evidence is still recorded: the page said something the title did not.
    expect(parsed.reasons).toEqual(['page_subs:fr']);
  });

  it('leaves the class to the profile when it carries a page criterion', () => {
    const values = withDescriptionSet();
    const parsed = parseRelease('[Group] Show - 01 [1080p]', values, null, page('Legendas: PT-BR'));

    expect(parsed.subs).toBe('unknown');
    expect(parsed.attributes?.['subsDesc']).toBe('ptbr');
  });
});

describe('a subtitle sentence counts only the languages its clause marks as subtitles (T17.3)', () => {
  /**
   * The measured LostYears page (`https://nyaa.si/view/1872517`, `… [Dual Audio]`). The task quotes
   * it elided as `A dual-audio remux … along with English audio from CR …`; this is the page's own
   * sentence with its markdown links stripped (`of 9volt's release`, `from JPBD`).
   */
  const lostYearsLine =
    "A dual-audio remux of 9volt's release along with English audio from CR and Japanese audio from JPBD with an accompanying signs & songs subtitle track.";

  it('does not price a dual-audio sentence as two subtitle languages', () => {
    // One signs & songs track, in English: neither language is a subtitle claim of its own line.
    expect(descriptionSubtitleVerdict(page(lostYearsLine))).toEqual({ subs: null, reasons: [] });

    const parsed = parseRelease(
      "[LostYears] Frieren Beyond Journey's End - Season 1 (S01) (WEB 1080p x265 10-bit AAC Opus) [Dual Audio]",
      DEFAULT_VALUE_SETS,
      'Anime - English-translated',
      page(lostYearsLine),
    );

    expect(parsed.subs).toBe('unknown');
    expect(parsed.reasons).toBeUndefined();
  });

  it('reads a language its own clause ties to subtitles', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Dual audio, English subtitles'),
    );

    expect(parsed.subs).toBe('eng');
    expect(parsed.reasons).toEqual(['page_subs:en']);
  });

  it('reads a subtitle list whose keyword comes first', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Subtitles: English, Portuguese (BR)'),
    );

    expect(parsed.subs).toBe('ptbr');
    expect(parsed.reasons).toEqual(['page_subs:ptbr']);
  });

  it('reads a subtitle list whose keyword comes last', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Portuguese and Spanish subtitles'),
    );

    expect(parsed.subs).toBe('ptbr');
    expect(parsed.reasons).toEqual(['page_subs:ptbr']);
  });

  it('keeps an audio language out of the subtitle claim', () => {
    const pt = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('English audio, Portuguese subtitles'),
    );

    // The English track is audio: it must not turn a PT-BR page into `multi`.
    expect(pt.subs).toBe('ptbr');
    expect(pt.reasons).toEqual(['page_subs:ptbr']);

    // Without PT the class shows the bug: one Spanish track is not `multi:en+es`.
    const es = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('English audio, Spanish subtitles'),
    );

    expect(es.subs).toBe('unknown');
    expect(es.reasons).toEqual(['page_subs:es']);
  });

  it('answers nothing for a subtitle line that names no language', () => {
    expect(descriptionSubtitleVerdict(page('Signs & songs subtitle track'))).toEqual({
      subs: null,
      reasons: [],
    });
  });

  it('still reads a subtitle file name the prose never mentions', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p]',
      DEFAULT_VALUE_SETS,
      null,
      page('Sinopse do episódio', ['[Group] Show - 01.eng.srt']),
    );

    expect(parsed.subs).toBe('eng');
    expect(parsed.reasons).toEqual(['page_subs:en']);
  });
});

describe('a subtitle header governs the lines under it (T18.4)', () => {
  /** The cached page of `https://nyaa.si/view/1912977`, as the release stores it. */
  const eraiText = [
    '- `Video Info:`',
    '**Japanese** ([Erai-raws]_NF_AVC) | **AVC** | **High@L4** | **1440x1080** | **6803 kbps** | **29.970 FPS**',
    '- `Audio Info:`',
    '**Japanese** (NF_AAC) | **AAC** | **2.0** | **254 kbps**',
    '- `Subtitles Info:`',
    '**English** (NF_English), ASS',
    '**Portuguese** (NF_Portuguese(Brazil)), ASS',
    '**Spanish** (NF_Spanish(Latin_America)), ASS',
    '- `Chapters:` **Yes**',
  ].join('\n');

  it('reads the language lines of a `Subtitles Info:` section as subtitle claims', () => {
    expect(descriptionSubtitleVerdict(page(eraiText))).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:ptbr'],
    });
  });

  it('ends the section at `Audio Info:`, so an audio language adds nothing', () => {
    const text = [
      'Subtitles Info:',
      '**Portuguese** (NF_Portuguese(Brazil)), ASS',
      'Audio Info:',
      '**Japanese** (NF_AAC), AAC',
    ].join('\n');

    expect(descriptionSubtitleVerdict(page(text))).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:ptbr'],
    });
  });

  it('answers nothing for a page whose only languages sit under `Audio Info:`', () => {
    const text = ['Audio Info:', '**Japanese** (NF_AAC), AAC', '**English** (NF_AAC), AAC'].join(
      '\n',
    );

    expect(descriptionSubtitleVerdict(page(text))).toEqual({ subs: null, reasons: [] });
  });

  it('keeps the T17.3 dual-audio sentence at its current verdict', () => {
    const sentence =
      "A dual-audio remux of 9volt's release along with English audio from CR and Japanese audio from JPBD with an accompanying signs & songs subtitle track.";

    expect(descriptionSubtitleVerdict(page(sentence))).toEqual({ subs: null, reasons: [] });
  });
});

describe('a Portuguese audio track names the language too (measured page)', () => {
  /**
   * The cached page of `https://nyaa.si/view/1699773` (`[Multi-Dub] [Multi-Sub]`, the release the
   * user pointed at): Portuguese exists **only** in the audio list, and the subtitle list carries
   * Spanish and English. Before this rule the page answered `multi:es+en`, so the row kept the
   * halved multi price while its torrent did carry a PT-BR track.
   */
  const zigzagText = [
    'Hunter.X.Hunter.2011.S01.1080p.NF.WEB-DL.AAC2.0.H.264-ZigZag',
    '- **Source**: netflix.com',
    '- **Audios**: Spanish (Latin American), English, Japanese, Portuguese (Brazilian)',
    '- **Subtitles**: Spanish (Latin American), English, English [Forced], English [SDH]',
  ].join('\n');

  it('answers ptbr when only the audio list names Portuguese', () => {
    expect(descriptionSubtitleVerdict(page(zigzagText))).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:multi:es+en', 'page_audio:ptbr'],
    });
  });

  it('keeps the subtitle class a multi title already stated, with the page reasons recorded', () => {
    const parsed = parseRelease(
      '[ZigZag] Hunter x Hunter (2011) S01E01 [1080p][Multi-Sub]',
      DEFAULT_VALUE_SETS,
      'Anime - Non-English-translated',
      page(zigzagText),
    );

    // The promotion to `ptbr` is the level-2 price (`applyPageEvidence`), not the parse.
    expect(parsed.subs).toBe('multi');
    expect(parsed.reasons).toEqual(['page_subs:multi:es+en', 'page_audio:ptbr']);
  });

  it('settles the class from ptbr audio alone when the title said nothing', () => {
    const parsed = parseRelease(
      '[Group] Show - 01 [1080p][Multi-Dub]',
      DEFAULT_VALUE_SETS,
      null,
      page('- **Audios**: Japanese, Portuguese (Brazilian)'),
    );

    expect(parsed.subs).toBe('ptbr');
    expect(parsed.reasons).toEqual(['page_audio:ptbr']);
  });

  it('keeps an audio section of foreign tracks at `null`', () => {
    const text = ['Audio Info:', '**Japanese** (NF_AAC), AAC', '**English** (NF_AAC), AAC'].join(
      '\n',
    );

    expect(descriptionSubtitleVerdict(page(text))).toEqual({ subs: null, reasons: [] });
  });

  it('does not read a Portuguese synopsis under an audio header as a track', () => {
    const text = ['Audio Info:', '**Japanese** (NF_AAC), AAC', 'Sinopse em português.'].join('\n');

    expect(descriptionSubtitleVerdict(page(text))).toEqual({ subs: null, reasons: [] });
  });

  it('reads `dublado em português` in prose as an audio claim', () => {
    expect(descriptionSubtitleVerdict(page('Legendado, dublado em português'))).toEqual({
      subs: 'ptbr',
      reasons: ['page_audio:ptbr'],
    });
  });
});

describe('every indexer page this module reads (T18.5)', () => {
  /**
   * The captured Erai-raws page (`https://www.tokyotosho.info/details.php?id=1752243`), trimmed to
   * its details table. The release note is the `Comment:` cell; the rows around it are the trap: the
   * torrent name says `[Multiple Subtitle]`, `Filesize:`/`Tracker:` are page chrome, and the
   * `Website:` row is a pointer, never evidence.
   */
  const tokyotoshoHtml = pageCapture('tokyotosho-details-1752243.html');

  /**
   * What the capture's `Website:` row points at today: Erai-raws' own anime-list page. The row is
   * read as a pointer (T33.1), so a page that moved its `Website:` target changes this value and
   * nothing else — the release note still comes from the `Comment:` cell alone.
   */
  const WEBSITE_REFERENCE =
    'https://www.erai-raws.info/anime-list/slime-taoshite-300-nen-shiranai-uchi-ni-level-max-ni-nattemashita/';

  const tokyotosho = (
    html: string = tokyotoshoHtml,
    url = 'https://www.tokyotosho.info/details.php?id=1752243',
  ) => parseDescriptionPage(url, html);

  it('reads the TokyoTosho Comment cell and nothing else', () => {
    const description = tokyotosho();

    expect(description).not.toBeNull();
    expect(description?.text).toContain('[POR-BR]');
    expect(description?.text).not.toContain('Slime Taoshite');
    expect(description?.text).not.toContain('[Multiple Subtitle]');
    expect(description?.text).not.toContain('Filesize:');
    expect(description?.text).not.toContain('Tracker:');
    expect(description?.files).toEqual([]);
  });

  it('lists the page its Website row points at without reading it as evidence (T33.1)', () => {
    const description = tokyotosho();

    expect(description?.references).toEqual([WEBSITE_REFERENCE]);
    expect(description?.text).toContain('[POR-BR]');
    expect(description?.text).not.toContain('nyaa.si');
  });

  it('answers null for a details page with no Comment row', () => {
    expect(tokyotosho(tokyotoshoHtml.replace('Comment:', 'Authorized'))).toBeNull();
  });

  it('answers null for an empty Comment cell', () => {
    const empty = tokyotoshoHtml.replace(
      /<li class="detailsright">Subtitles:[\s\S]*?<\/li>/,
      '<li class="detailsright"><span class="s"> </span></li>',
    );

    expect(tokyotosho(empty)).toBeNull();
  });

  it('supports both TokyoTosho spellings and keeps other hosts out', () => {
    expect(supportsDescription('https://www.tokyotosho.info/details.php?id=1')).toBe(true);
    expect(supportsDescription('https://tokyotosho.info/details.php?id=1')).toBe(true);
    expect(supportsDescription('https://example.com/details.php?id=1')).toBe(false);
  });

  it('settles the measured comment line as ptbr', () => {
    expect(descriptionSubtitleVerdict(tokyotosho())).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:ptbr'],
    });
  });

  it.each(['Legendas: POR-BR', 'Legendas: POR-Br', 'Legendas: POR BR'])(
    'reads %j as Portuguese',
    (text) => {
      expect(descriptionSubtitleVerdict(page(text))).toEqual({
        subs: 'ptbr',
        reasons: ['page_subs:ptbr'],
      });
    },
  );

  it('keeps the PT-BR spelling unchanged', () => {
    expect(descriptionSubtitleVerdict(page('Legendas: PT-BR'))).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:ptbr'],
    });
  });

  it('reads bracketed language tokens inside a subtitle clause', () => {
    expect(descriptionSubtitleVerdict(page('Subtitles: [ENG][SPA]'))).toEqual({
      subs: 'multi',
      reasons: ['page_subs:multi:en+es'],
    });
    expect(descriptionSubtitleVerdict(page('Subtitles: [POR-BR]'))).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:ptbr'],
    });
    expect(descriptionSubtitleVerdict(page('Subtitles: [SPA-LA]'))).toEqual({
      subs: 'unknown',
      reasons: ['page_subs:es'],
    });
  });

  it('adds nothing for bracket groups that are not a language', () => {
    expect(descriptionSubtitleVerdict(page('Subtitles: [1080p][Multi-Sub]'))).toEqual({
      subs: null,
      reasons: [],
    });
    expect(descriptionSubtitleVerdict(page('Subtitles: [1080p][x265]'))).toEqual({
      subs: null,
      reasons: [],
    });
    expect(descriptionSubtitleVerdict(page('Subtitles: [Erai-raws]'))).toEqual({
      subs: null,
      reasons: [],
    });
  });

  it('keeps a bracket token outside a claiming clause out of the verdict', () => {
    expect(descriptionSubtitleVerdict(page('[PT-BR]'))).toEqual({ subs: null, reasons: [] });
  });

  it('keeps an audio bracket token out of the subtitle claim', () => {
    expect(descriptionSubtitleVerdict(page('Subtitles: [ENG] audio'))).toEqual({
      subs: null,
      reasons: [],
    });
  });
});

describe('the pages a release page references (T33.1)', () => {
  const tokyotoshoHtml = (website: string | null, comment: string) => `<!doctype html><html><body>
    <div class="details"><ul>
      <li class="detailsleft">Torrent Name:</li>
      <li class="detailsright"><a href="https://ddl.erai-raws.info/x.torrent">[Erai-raws] Show - 01 [1080p][Multiple Subtitle]</a></li>
      <li class="detailsleft">Filesize:</li>
      <li class="detailsright">16.17GB</li>
      ${
        website === null
          ? ''
          : `<li class="detailsleft shade">Website:</li>
      <li class="detailsright shade">${website}</li>`
      }
      <li class="detailsleft">Comment:</li>
      <li class="detailsright">${comment}</li>
      <li class="detailsleft shade">Tracker:</li>
      <li class="detailsright shade">http://nyaa.tracker.wf:7777/announce</li>
    </ul></div>
  </body></html>`;

  const parsed = (website: string | null, comment: string) =>
    parseDescriptionPage(
      'https://www.tokyotosho.info/details.php?id=2119381',
      tokyotoshoHtml(website, comment),
    );

  const link = (url: string) => `<a href="${url}">${url}</a>`;

  it('keeps the Website link and every link in the Comment cell, in order and entity-decoded', () => {
    const description = parsed(
      link('https://nyaa.si/view/2168765'),
      'Erai release missed by TT <a href="https://nyaa.si/view/1?x=1&amp;y=2">here</a>',
    );

    expect(description?.references).toEqual([
      'https://nyaa.si/view/2168765',
      'https://nyaa.si/view/1?x=1&y=2',
    ]);
    // A pointer is not evidence: `text` still holds the Comment cell alone.
    expect(description?.text).toBe('Erai release missed by TT here');
  });

  it('keeps the same URL twice as one entry', () => {
    const url = 'https://nyaa.si/view/2168765';
    const description = parsed(link(url), `Also ${link(url)}`);

    expect(description?.references).toEqual([url]);
  });

  it('says [] when there is no Website row and no link in the comment', () => {
    const description = parsed(null, 'Erai release missed by TT');

    expect(description).not.toBeNull();
    expect(description?.references).toEqual([]);
  });

  it('caps the pointers at three', () => {
    const description = parsed(
      link('https://nyaa.si/view/1'),
      [2, 3, 4].map((id) => link(`https://nyaa.si/view/${id}`)).join(' '),
    );

    expect(description?.references).toEqual([
      'https://nyaa.si/view/1',
      'https://nyaa.si/view/2',
      'https://nyaa.si/view/3',
    ]);
  });

  it('says [] for a Nyaa page whose chrome carries links', () => {
    const html = `<div class="panel-body"><a href="https://group.example/">Group site</a></div>
      <div id="torrent-description" class="torrent-description"><p>Sinopse</p></div>`;

    expect(parseDescriptionPage('https://nyaa.si/view/1', html)?.references).toEqual([]);
  });
});

describe('descriptionIndexerFor (T33.1)', () => {
  it.each([
    ['https://nyaa.si/view/2168765', 'nyaa'],
    ['https://www.nyaa.si/view/2168765', 'nyaa'],
    ['https://tokyotosho.info/details.php?id=1', 'tokyotosho'],
    ['https://www.tokyotosho.info/details.php?id=1', 'tokyotosho'],
  ] as const)('maps %s to %s', (url, indexer) => {
    expect(descriptionIndexerFor(url)).toBe(indexer);
  });

  it('answers null for a host this module cannot read or for garbage', () => {
    expect(descriptionIndexerFor('https://onalrie.app/torrent/1')).toBeNull();
    expect(descriptionIndexerFor('not a url')).toBeNull();
  });
});

describe('needsDescription on the measured rows (T15.1)', () => {
  it('asks for the page when the title only carries the audio tag MULTi', () => {
    const values = withDescriptionSet();

    expect(needsDescription(parseRelease('[Group] Show - 01 [MULTi]', values), values)).toBe(true);
    expect(
      needsDescription(
        parseRelease('Sousou.No.Frieren.S01.MULTi.1080p.BluRay.x265-KAF', values),
        values,
      ),
    ).toBe(true);
    expect(needsDescription(parseRelease('[Group] Show - 01 [Multi-Sub]', values), values)).toBe(
      false,
    );
  });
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

/**
 * The captured Nyaa view page (T36.x): `https://nyaa.si/view/1998395`, the `[SavI0r]` pack the RSS
 * capture lists first. It carries the two blocks the extractor walks — the release-note container and
 * the `File list` panel with one `<li>` per episode — plus a note long enough to sit at the cap.
 */
describe('the captured Nyaa view page', () => {
  const URL = 'https://nyaa.si/view/1998395';
  const html = pageCapture('nyaa-view-1998395.html');
  const description = parseDescriptionPage(URL, html)!;

  it('reads the release note from the description container, and nothing of the chrome', () => {
    expect(description.text.startsWith('# Yagate Kimi ni Naru (Bloom Into You)')).toBe(true);
    expect(description.text).toContain('Portuguese (Brazil)');
    expect(description.text).toContain('Media Info');
    expect(description.text).not.toContain('File list');
    expect(description.text).not.toContain('View torrent');
    expect(description.text.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
  });

  it('lists the 13 episode files with the size the page prints for each', () => {
    expect(description.files).toHaveLength(13);
    expect(description.files[0]).toBe(
      "[SavI0r] Yagate Kimi ni Naru (Bloom Into You) - S01E01 - I Can't Reach the Star [BD][1080p][AV1][OPUS][Dual Audio].mkv",
    );
    expect(description.files.at(-1)).toContain('S01E13 - To the Last Stop');
    expect(description.fileSizes?.[description.files[0]!]).toBe(222_298_112);
    expect(Object.keys(description.fileSizes ?? {})).toHaveLength(13);
    // A Nyaa page's only outbound link is the group's own site: it is not a page this module reads.
    expect(description.references).toEqual([]);
  });

  it('settles the captured page as ptbr', () => {
    expect(descriptionSubtitleVerdict(description)).toEqual({
      subs: 'ptbr',
      reasons: ['page_subs:ptbr'],
    });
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
    expect(parseDescriptionPage('https://example.com/details.php?id=1', html)).toBeNull();
  });

  it('reads the size of each file a page lists', () => {
    expect(extractReleaseFiles(html)).toEqual([
      { name: '[Group] Show - 01.ass', size: 12288 },
      { name: '[Group] Show - 01.mkv', size: 1073741824 },
    ]);
    expect(extractFileNames(html)).toEqual(['[Group] Show - 01.ass', '[Group] Show - 01.mkv']);
    expect(parseDescriptionPage('https://nyaa.si/view/1', html)?.fileSizes).toEqual({
      '[Group] Show - 01.ass': 12288,
      '[Group] Show - 01.mkv': 1073741824,
    });
    // Binary `*iB` units and decimal `B/KB/MB/GB/TB` units, comma as decimal separator.
    expect(parseFileSize('1.3 GiB')).toBe(1395864371);
    expect(parseFileSize('12 KiB')).toBe(12288);
    expect(parseFileSize('1.4 GB')).toBe(1400000000);
    expect(parseFileSize('1,4 GB')).toBe(1400000000);
  });

  it('reads the size a page prints in parentheses', () => {
    const live = `<div class="torrent-file-list"><ul>
      <li><i class="fa fa-file"></i>[BD_Subs] Yagate Kimi ni Naru - S01E01 (BD 1080p x265 FLAC)[A1CDD3C3].mkv <span class="file-size">(1.0 GiB)</span></li>
      <li><i class="fa fa-file"></i>[BD_Subs] Yagate Kimi ni Naru - S01E02 (BD 1080p x265 FLAC)[B2D4E5F6].mkv <span class="file-size">(12 KiB)</span></li>
    </ul></div>`;

    expect(extractReleaseFiles(live)).toEqual([
      {
        name: '[BD_Subs] Yagate Kimi ni Naru - S01E01 (BD 1080p x265 FLAC)[A1CDD3C3].mkv',
        size: 1073741824,
      },
      {
        name: '[BD_Subs] Yagate Kimi ni Naru - S01E02 (BD 1080p x265 FLAC)[B2D4E5F6].mkv',
        size: 12288,
      },
    ]);
    expect(extractFileNames(live)).toEqual([
      '[BD_Subs] Yagate Kimi ni Naru - S01E01 (BD 1080p x265 FLAC)[A1CDD3C3].mkv',
      '[BD_Subs] Yagate Kimi ni Naru - S01E02 (BD 1080p x265 FLAC)[B2D4E5F6].mkv',
    ]);
  });

  it('answers null for a size it cannot read', () => {
    expect(parseFileSize('unknown')).toBeNull();
    expect(parseFileSize('')).toBeNull();
    expect(parseFileSize('0 B')).toBeNull();
    expect(parseFileSize('(unknown)')).toBeNull();
    expect(parseFileSize('((1.0 GiB))')).toBeNull();
    expect(parseFileSize('(1.0 GiB) extra')).toBeNull();
    expect(parseFileSize('(1.0 GiB')).toBeNull();
    expect(parseFileSize('1.0 GiB)')).toBeNull();
    expect(parseFileSize('(1.0 GiB) x')).toBeNull();

    const empty = `<ul>
      <li><i class="fa fa-file"></i>   [Group] Show - 02.mkv   <span class="file-size"></span></li>
    </ul>`;
    expect(extractReleaseFiles(empty)).toEqual([{ name: '[Group] Show - 02.mkv', size: null }]);
  });

  it('answers an empty record when the page lists no sizes', () => {
    const withoutSizes = `<div id="torrent-description"><p>Sem lista de arquivos</p></div>`;
    expect(parseDescriptionPage('https://nyaa.si/view/2', withoutSizes)?.fileSizes).toEqual({});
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

describe('a long description keeps both ends (T35.3)', () => {
  /**
   * The measured iAHD page (`https://nyaa.si/view/1280496`). Its MediaInfo dump is 4 410
   * characters and states `Text #2 / Title : Dialogue` after the old prefix cut, so only a
   * two-sided window can read the track that matters.
   */
  const dump = (() => {
    const head = [
      'General',
      'Unique ID : 12345678901234567890123456789012',
      'Complete name : The.Pet.Girl.of.Sakurasou.S01.1080p.Blu-Ray.10-Bit.Dual-Audio.DTS-HD.x265-iAHD.mkv',
      'Format : Matroska',
      'File size : 12.4 GiB',
    ].join('\n');
    const tracks = [
      'Video',
      'ID : 1',
      'Format : HEVC',
      'Format/Info : High Efficiency Video Coding',
      'Width : 1 920 pixels',
      'Height : 1 080 pixels',
      'Bit depth : 10 bits',
      'Writing library : x265',
      'Audio #1',
      'ID : 2',
      'Format : DTS',
      'Format/Info : Digital Theater Systems',
      'Language : Japanese',
      'Default : Yes',
      'Forced : No',
      'Text #1',
      'ID : 3',
      'Format : ASS',
      'Title : Signs / Songs',
      'Language : English',
      'Default : Yes',
      'Forced : No',
      'Text #2',
      'ID : 4',
      'Format : ASS',
      'Title : Dialogue',
      'Language : English',
      'Default : No',
      'Forced : No',
      'Menu',
    ].join('\n');
    const fillerLine = 'Synopsis and release notes for the measured page.';
    const gap = 4410 - head.length - tracks.length - 2;
    const filler = fillerLine.repeat(Math.ceil(gap / fillerLine.length)).slice(0, gap);
    return `${head}\n${filler}\n${tracks}`;
  })();

  const html = `<div id="torrent-description">${dump}</div>`;

  it('keeps the MediaInfo subtitle tracks at the end inside the same cap', () => {
    const description = parseDescriptionPage('https://nyaa.si/view/1280496', html)!;

    expect(dump).toHaveLength(4410);
    expect(description.text.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    expect(description.text).toContain('Text #2');
    expect(description.text).toContain('Title : Dialogue');
    expect(description.text).toContain('\n…\n');
  });

  it('returns a dump shorter than the cap unchanged', () => {
    const short = ['Text #1', 'Language : English'].join('\n');
    const description = parseDescriptionPage(
      'https://nyaa.si/view/1280496',
      `<div id="torrent-description">${short}</div>`,
    )!;

    expect(description.text).toBe(short);
  });

  it('bumps the parser version so a prefix-capped row is re-read', () => {
    expect(DESCRIPTION_PARSER_VERSION).toBe(4);
  });
});
