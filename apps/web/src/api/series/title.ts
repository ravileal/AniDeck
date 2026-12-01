/**
 * The one-line summary of a title, as the gallery card and the search row print it (T14.2).
 *
 * `format · year · episodes` comes from fields both `SeriesDTO` and `AnimeMetadataDTO` carry, so
 * the same helper serves the library, the add dialog and the TV shelf.
 */

/** Fields shared by `SeriesDTO` and `AnimeMetadataDTO` that build the one-line summary. */
export interface TitleMeta {
  format: string | null;
  year: number | null;
  episodesTotal: number | null;
}

const mediaFormatOf = (format: string | null): string =>
  format === null || format.trim() === '' ? 'Formato desconhecido' : format;

/**
 * `format · year · episodes`, e.g. `TV · 2018 · 13 episódios`. Missing values are spelled out
 * instead of printed as `null`: the card and the search row are the only place the user sees
 * AniList's incomplete records.
 */
export const titleMetaLabel = ({ format, year, episodesTotal }: TitleMeta): string => {
  const mediaFormat = mediaFormatOf(format);
  const releaseYear = year === null ? 'ano desconhecido' : String(year);
  const episodes =
    episodesTotal === null
      ? 'episódios desconhecidos'
      : `${episodesTotal} ${episodesTotal === 1 ? 'episódio' : 'episódios'}`;
  return [mediaFormat, releaseYear, episodes].join(' · ');
};

/**
 * The same three facts in the short form a poster card shows under the title: `TV · 2018 · 13 eps`.
 * Only the gallery uses it; the detail screen and the add dialog keep the spelled-out
 * `titleMetaLabel`, because there the words have room. The separator stays a plain `·` — the kit
 * turns it into a real dot on the card's line.
 */
export const titleMetaCardLabel = ({ format, year, episodesTotal }: TitleMeta): string => {
  const mediaFormat = mediaFormatOf(format);
  const releaseYear = year === null ? 'ano desconhecido' : String(year);
  const episodes =
    episodesTotal === null
      ? 'episódios desconhecidos'
      : `${episodesTotal} ${episodesTotal === 1 ? 'ep' : 'eps'}`;
  return [mediaFormat, releaseYear, episodes].join(' · ');
};

/**
 * Cover fallback: the first letter of up to two words (`Yagate Kimi ni Naru` → `YK`). Empty titles
 * become `?` so the placeholder never renders an empty box.
 */
export const titleInitials = (title: string): string => {
  const words = title
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('');
  return initials === '' ? '?' : initials.toUpperCase();
};
