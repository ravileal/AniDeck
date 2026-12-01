import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mediaLinkPath } from './media-link.js';
import { buildTargetPath, sanitizeSegment } from './naming.js';

/**
 * The media view is the only place the importer is allowed to name a file: the library keeps the
 * torrent's own name (in-place, seedable) and this root carries the canonical Sonarr name Plex and
 * Jellyfin can parse. The naming half is pure, so it is proved here; the filesystem half lives in
 * `media-link.fs.spec.ts` and the import wiring in `test/importer/media-view.spec.ts`.
 */

const series = { romaji: 'Sousou no Frieren' };
const episode = { season: 1, episode: 3, title: 'A Aventura' };

describe('mediaLinkPath', () => {
  it('builds <root>/<romaji>/<romaji> - SxxExx - <title>.<ext>', () => {
    expect(mediaLinkPath('/media-links', series, episode, '.mkv')).toBe(
      path.join('/media-links', 'Sousou no Frieren', 'Sousou no Frieren - S01E03 - A Aventura.mkv'),
    );
  });

  it('pads the episode to two digits and lets a longer number grow', () => {
    expect(mediaLinkPath('/media-links', series, { ...episode, episode: 105 }, '.mkv')).toBe(
      path.join(
        '/media-links',
        'Sousou no Frieren',
        'Sousou no Frieren - S01E105 - A Aventura.mkv',
      ),
    );
  });

  it('pads a long season without truncating it', () => {
    expect(mediaLinkPath('/media-links', series, { ...episode, season: 10 }, '.mkv')).toContain(
      'S10E03',
    );
  });

  it('sanitises exactly like naming.ts', () => {
    const tricky = {
      romaji: 'Kaguya-sama: Love is War?',
      episode: { season: 1, episode: 3, title: 'I Will Confess/Notice' },
    };

    expect(mediaLinkPath('/media-links', { romaji: tricky.romaji }, tricky.episode, '.mkv')).toBe(
      path.join(
        '/media-links',
        sanitizeSegment(tricky.romaji),
        `${sanitizeSegment(tricky.romaji)} - S01E03 - I Will Confess-Notice.mkv`,
      ),
    );
    expect(
      mediaLinkPath('/media-links', series, { ...episode, title: 'A/B:C' }, '.mkv'),
    ).not.toMatch(/[:?*"<>|]/);
  });

  it('accepts the extension with or without a leading dot', () => {
    expect(mediaLinkPath('/media-links', series, episode, 'mkv')).toBe(
      mediaLinkPath('/media-links', series, episode, '.mkv'),
    );
  });

  it('agrees with buildTargetPath about the file name, only the root differs', () => {
    expect(mediaLinkPath('/media-links', series, episode, '.mkv')).toBe(
      buildTargetPath({
        libraryRoot: '/media-links',
        seriesTitleRomaji: series.romaji,
        season: episode.season,
        episodeNumber: episode.episode,
        title: episode.title,
        extension: 'mkv',
      }),
    );
  });
});
