import type { TvSeriesDetail } from '../../tvSeriesApi';

/**
 * The words on the left column: the facts line under the title, the genre chips, the score, and the
 * paragraph under them.
 *
 * Everything here reads the tracked row and prints it; nothing is invented. A screen that describes
 * a plot it was never told is the one bug a viewer cannot detect from the sofa, so the synopsis is
 * either the api's `description` or a paragraph built from facts the api *does* carry.
 */

const FORMAT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  TV: 'TV',
  TV_SHORT: 'TV curta',
  MOVIE: 'Filme',
  ONA: 'ONA',
  OVA: 'OVA',
  SPECIAL: 'Especial',
  MUSIC: 'Clipe',
});

export const formatLabel = (format: string | null): string => {
  const raw = (format ?? '').trim();
  if (raw === '') return 'formato desconhecido';
  return FORMAT_LABELS[raw.toUpperCase()] ?? raw;
};

const AIRING_LABELS: Readonly<Record<string, string>> = Object.freeze({
  RELEASING: 'em exibição',
  FINISHED: 'finalizada',
  NOT_YET_RELEASED: 'ainda não estreou',
  CANCELLED: 'cancelada',
  HIATUS: 'em hiato',
});

export const airingLabel = (airingStatus: string | null): string | null => {
  const raw = (airingStatus ?? '').trim().toUpperCase();
  if (raw === '') return null;
  return AIRING_LABELS[raw] ?? null;
};

/** How many episodes the screen counts: the season it really holds, else AniList's total. */
const episodeTotal = (detail: TvSeriesDetail): number =>
  detail.episodes.length > 0 ? detail.episodes.length : (detail.episodesTotal ?? 0);

/**
 * The facts line under the title: `2026 · TV · 13 episódios · Troyca`.
 *
 * The spec asked for `ano · estúdio · nº de EPS`; the studio used to be the one fact the api did not
 * carry, so the slot held the format instead. Now it does: `studios[0]` is the main studio AniList
 * flagged, and it joins the line only when it exists — an entry with no studio keeps the three facts
 * it always had rather than printing a placeholder. The episode count prefers what the season really
 * holds over AniList's total, because that is the list the viewer is about to walk.
 */
export function seriesMetaLine(detail: TvSeriesDetail): string {
  const total = episodeTotal(detail);
  const year = detail.year === null ? 'ano desconhecido' : String(detail.year);
  const episodes =
    total === 0 ? 'nenhum episódio' : `${total} ${total === 1 ? 'episódio' : 'episódios'}`;
  return [year, formatLabel(detail.format), episodes, mainStudio(detail.studios)]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** How many genre chips the screen prints: the row reads as a glance, not as a taxonomy. */
export const MAX_GENRE_CHIPS = 4;

/**
 * The studio the metadata line names: the first of `studios`, which the api orders main-first.
 * Trims and drops blanks so a padded name never leaves a ` · ` with nothing after it.
 */
export function mainStudio(studios: readonly string[] | null | undefined): string | null {
  for (const candidate of studios ?? []) {
    const name = candidate.trim();
    if (name !== '') return name;
  }
  return null;
}

/**
 * The genre chips: AniList's order, blanks and repeats dropped, capped at `MAX_GENRE_CHIPS`.
 *
 * The cap is a display rule, not a data rule — the api answers every genre it has, and the tenth one
 * is what makes the row wrap under the synopsis and lose the "at a glance" reading Plex has. Nothing
 * is translated: a genre the screen has no Portuguese for is still a better chip than a gap.
 */
export function genreChips(genres: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const chips: string[] = [];
  for (const candidate of genres ?? []) {
    const genre = candidate.trim();
    if (genre === '' || seen.has(genre)) continue;
    seen.add(genre);
    chips.push(genre);
    if (chips.length === MAX_GENRE_CHIPS) break;
  }
  return chips;
}

/**
 * The score badge: `★ 8.2` for AniList's 79, or `null` when the entry is unrated.
 *
 * AniList's `averageScore` is 0–100 and the badge shows it on the 0–10 scale a viewer reads at a
 * glance. `null` (and anything outside 0–100, which is not a score) paints no badge at all: an
 * unrated show is not a `★ 0.0`.
 */
export function scoreBadge(averageScore: number | null | undefined): string | null {
  if (typeof averageScore !== 'number' || !Number.isFinite(averageScore)) return null;
  if (averageScore < 0 || averageScore > 100) return null;
  return `★ ${(averageScore / 10).toFixed(1)}`;
}

/** What kind of thing the entry is, in the room's own words. */
const kindOf = (format: string | null): string => {
  switch ((format ?? '').trim().toUpperCase()) {
    case 'MOVIE':
      return 'um filme';
    case 'TV':
    case 'TV_SHORT':
      return 'uma série de TV';
    case 'ONA':
      return 'uma animação original';
    case 'OVA':
      return 'um OVA';
    case 'SPECIAL':
      return 'um especial';
    default:
      return 'uma série';
  }
};

/** `21/11`, in the viewer's own calendar; empty when the api sent something unparseable. */
const dateOf = (iso: string): string => {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
};

/**
 * The paragraph under the title.
 *
 * AniList's synopsis is not part of the tracked row, so there are two honest outcomes: the api sends
 * a `description` (a later version may) and it is shown verbatim, or the paragraph is built from the
 * facts the api *does* carry — release state, how much of the season is already in the library and
 * when the next episode airs.
 */
export function seriesSynopsis(detail: TvSeriesDetail): string {
  const description = (detail.description ?? '').trim();
  if (description !== '') return description;

  const sentences: string[] = [openingSentence(detail)];
  const library = librarySentence(detail);
  if (library !== null) sentences.push(library);
  const airing = nextAiringSentence(detail);
  if (airing !== null) sentences.push(airing);
  return sentences.join(' ');
}

/** `Romaji é uma série de TV de 2026, em exibição.` — the first sentence, always present. */
function openingSentence(detail: TvSeriesDetail): string {
  const year = detail.year === null ? 'ano desconhecido' : String(detail.year);
  const airing = airingLabel(detail.airingStatus);
  return `${detail.titleRomaji} é ${kindOf(detail.format)} de ${year}${airing === null ? '' : `, ${airing}`}.`;
}

/** How much of the season is already in the library, or `null` when the api counts no episodes. */
function librarySentence(detail: TvSeriesDetail): string | null {
  const total = episodeTotal(detail);
  if (total <= 0) return null;
  const ready = detail.episodes.filter((episode) => episode.hasFile).length;
  if (ready === total) {
    return total === 1
      ? 'O episódio está na biblioteca.'
      : `A temporada inteira está na biblioteca, ${total} episódios.`;
  }
  if (ready === 0) return `Nenhum dos ${total} episódios está na biblioteca.`;
  return `${ready} de ${total} episódios ${ready === 1 ? 'está' : 'estão'} na biblioteca.`;
}

/** When the next episode airs, in the room's own calendar, or `null` when it is not dated. */
function nextAiringSentence(detail: TvSeriesDetail): string | null {
  const nextAt = detail.nextEpisodeAt;
  if (typeof nextAt !== 'string' || nextAt === '') return null;
  const day = dateOf(nextAt);
  if (day === '') return null;
  const subject =
    detail.nextEpisodeNumber === null
      ? 'O próximo episódio'
      : `O episódio ${detail.nextEpisodeNumber}`;
  return `${subject} estreia em ${day}.`;
}
