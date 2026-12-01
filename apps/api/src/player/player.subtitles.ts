import type { PlaybackSubtitleDto, PlaybackSubtitleTrackDto } from './dto/playback.dto.js';
import type { PlayerSubtitleInfo, PlayerSubtitleTrack } from './player.port.js';

/**
 * The subtitle answer's pure half: the DTOs and the track predicate.
 *
 * `ptbr` is the player engine's verdict; the track itself is resolved here with the *same*
 * predicate the engine uses (`_is_portuguese`): language tag **and** stream title split into whole
 * tokens. A file whose Portuguese track is tagged `und` and titled "Português" is therefore found
 * by the tracker too — the tag alone used to send the player to the first (English) track (T41).
 */

/** No subtitle to serve, with the T41 fields present instead of absent. */
export const noSubtitle = (): PlaybackSubtitleDto => ({
  state: 'none',
  source: 'none',
  translated: false,
  track: null,
});

/** The synthetic track a stored `queue_item_translations` delivery stands for (T41). */
export const translatedTrack = (): PlaybackSubtitleTrackDto => ({
  ordinal: 0,
  index: null,
  lang: 'pt-BR',
  title: 'Português',
  source: 'translated',
});

/** The verdict of one player probe, with the chosen track (T41). */
export const subtitleFromInfo = (info: PlayerSubtitleInfo): PlaybackSubtitleDto => {
  if (!info.ptbr) return noSubtitle();
  return {
    state: 'ptbr',
    source: 'embedded',
    translated: false,
    track: chosenTrack(info, 'embedded'),
  };
};

/** The PT-BR track the verdict names, or the engine's default when no title/tag matched. */
export const chosenTrack = (
  info: PlayerSubtitleInfo,
  source: 'embedded' | 'translated',
): PlaybackSubtitleTrackDto | null => {
  const tracks = info.tracks;
  const portuguese = tracks.filter(isPortugueseTrack);
  const fallback =
    info.defaultOrdinal !== undefined && info.defaultOrdinal !== null
      ? tracks[info.defaultOrdinal]
      : undefined;
  const chosen = portuguese.find((track) => track.default === true) ?? portuguese[0] ?? fallback;
  if (chosen === undefined) return null;

  const ordinal = tracks.indexOf(chosen);
  return {
    ordinal: ordinal < 0 ? 0 : ordinal,
    index: Number.isInteger(chosen.index) ? chosen.index : null,
    lang: chosen.lang,
    title: chosen.title,
    source,
  };
};

/**
 * The engine's Portuguese predicate, reproduced so both sides agree on the same track.
 *
 * Whole tokens only: `pt`, `ptbr`, `por`, `pob`, `pb`, `bra` as the language, or a title token
 * starting with `portug`/`brazil`/`brasil`. A bare prefix test on the tag is exactly the defect
 * that left a `por` track unrecognised by the bundle.
 */
export const isPortugueseTrack = (track: PlayerSubtitleTrack): boolean => {
  const tokens = `${track.lang} ${track.title}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== '');
  if (tokens.some((token) => PT_LANG_PREFERENCE.has(token))) return true;
  return tokens.some((token) => PT_TITLE_WORDS.some((word) => token.includes(word)));
};

const PT_LANG_PREFERENCE = new Set(['pt', 'ptbr', 'por', 'pob', 'pb', 'bra']);
const PT_TITLE_WORDS = ['portug', 'brazil', 'brasil'] as const;

/** The translator's success value is `ok`; `done` is accepted for the contract's own wording. */
export const isTranslationDone = (translation: { status: string } | null): boolean => {
  const status = translation?.status.trim().toLowerCase() ?? '';
  return status === 'ok' || status === 'done';
};
