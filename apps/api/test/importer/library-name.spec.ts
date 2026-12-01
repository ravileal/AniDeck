import path from 'node:path';
import { parseRelease } from '@ravileal/anime-tracker-indexers';
import { describe, expect, it } from 'vitest';
import { mediaLinkPath } from '../../src/importer/media-link.js';
import { planImport } from '../../src/importer/map.js';

/**
 * Characterization of the incompatibility this feature exists for.
 *
 * The library holds the torrent's own names because that is what keeps the torrent seeding: a raw
 * group prefix, a codec tag, a CRC, sometimes a batch range and no season at all. Plex and Jellyfin
 * read `Show - S01E03 - Title.ext` and nothing else, so every one of these files is invisible or
 * mis-numbered in the media server. The media view is the only place a canonical name is written,
 * and this table makes that difference executable instead of a paragraph in a task description.
 */

/** What Plex/Jellyfin actually key on: `S{ss}E{ee}` inside a ` - `-delimited file name. */
const CANONICAL = / - S\d{2,}E\d{2,} - /;

interface ReleaseRow {
  /** The file name the downloader wrote into the library (in-place import). */
  readonly inPlaceName: string;
  readonly romaji: string;
  readonly season: number;
  readonly episode: number;
}

const ROWS: readonly ReleaseRow[] = [
  {
    inPlaceName: '[Erai-raws] Mono - 01 (1920x1080 V_MPEG4 ISO AVC) [D4505F66].mkv',
    romaji: 'Mono',
    season: 1,
    episode: 1,
  },
  {
    inPlaceName: '[SubsPlease] Sousou no Frieren - 03 (1080p) [ABCD1234].mkv',
    romaji: 'Sousou no Frieren',
    season: 1,
    episode: 3,
  },
  {
    inPlaceName: '[Erai-raws] InuYasha - 167 [1080p][Multiple Subtitle][ABC123].mkv',
    romaji: 'InuYasha',
    season: 1,
    episode: 167,
  },
  {
    // A batch release: one file covering 01-03, which names no single episode for the media server.
    inPlaceName: '[SubsPlease] Sousou no Frieren - 01-03 (1080p) [ABCD1234].mkv',
    romaji: 'Sousou no Frieren',
    season: 1,
    episode: 1,
  },
];

const libraryRoot = '/animes';
const mediaRoot = '/media-links';

const linkFor = (row: ReleaseRow): string =>
  mediaLinkPath(
    mediaRoot,
    { romaji: row.romaji },
    { season: row.season, episode: row.episode, title: 'A Aventura' },
    path.extname(row.inPlaceName),
  );

describe('in-place name vs media-link name', () => {
  it.each(ROWS)('$inPlaceName becomes parseable SxxExx', (row) => {
    const linkPath = linkFor(row);

    expect(CANONICAL.test(path.basename(linkPath))).toBe(true);
    expect(path.basename(linkPath)).toBe(
      `${row.romaji} - S${String(row.season).padStart(2, '0')}E${String(row.episode).padStart(2, '0')} - A Aventura.mkv`,
    );

    const parsed = parseRelease(path.basename(linkPath));
    expect(parsed.season).toBe(row.season);
    expect(parsed.episodes).toEqual([row.episode]);
  });

  it.each(ROWS)('$inPlaceName is not parseable by a media server', (row) => {
    expect(CANONICAL.test(row.inPlaceName)).toBe(false);
    // The torrent's name carries no season, so a media server cannot even pick a season folder;
    // the season lives in the plan (or the queue row), never in the file name.
    expect(parseRelease(row.inPlaceName).season).toBeNull();
  });

  it('keeps the media view outside the library, so the seedable file is never the one renamed', () => {
    const plan = planImport({
      files: [{ path: path.join(libraryRoot, 'Mono', ROWS[0]!.inPlaceName), size: 1 }],
      seriesTitleRomaji: 'Mono',
      season: 1,
      isSeasonPack: false,
      libraryRoot,
      keepSourceName: true,
    });
    const [planned] = plan.episodes;

    // In-place: the plan's target IS the torrent file, untouched.
    expect(planned?.targetPath).toBe(path.join(libraryRoot, 'Mono', ROWS[0]!.inPlaceName));
    const linkPath = linkFor(ROWS[0]!);
    expect(linkPath.startsWith(mediaRoot)).toBe(true);
    expect(linkPath.startsWith(libraryRoot)).toBe(false);
  });

  it('collapses the two numbering schemes of one episode onto one canonical name', () => {
    // ` - 01` and ` - 01v2` are the same episode; the media view must not grow a second file.
    const first = mediaLinkPath(
      mediaRoot,
      { romaji: 'Mono' },
      { season: 1, episode: 1, title: 'A Aventura' },
      '.mkv',
    );
    const second = mediaLinkPath(
      mediaRoot,
      { romaji: 'Mono' },
      { season: 1, episode: 1, title: 'A Aventura' },
      '.mkv',
    );

    expect(second).toBe(first);
    expect(parseRelease('Mono - 01v2 (1080p).mkv').episodes).toEqual([1]);
  });

  it('a batch range names a span, which is why it cannot be one episode file', () => {
    const batch = parseRelease(ROWS[3]!.inPlaceName);

    expect(batch.episodes).toEqual([1, 2, 3]);
    expect(CANONICAL.test(ROWS[3]!.inPlaceName)).toBe(false);
  });
});
