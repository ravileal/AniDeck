import { ApiError } from '../api/client';
import { episodeFailureNotice } from '../api/series';
import type { EpisodeFailureNotice } from '../api/series';
import type { PlaybackDTO, PlaybackSubtitleState } from '../api/types';
import { playbackTarget } from '../player/playbackTarget';
import type { TvDownloadSnapshot, TvEpisodeProgress, TvSeriesDetail } from './tvSeriesApi';

/**
 * Everything the TV series screen *decides*, as pure functions (T37 F5, S4).
 *
 * The screen itself is one render of two columns; what makes it right or wrong is the arithmetic
 * around it — which episode the list opens on, what a still says, which URL the player is opened
 * with, when a queued download became playable. None of that needs React, so it lives here and the
 * tests read it directly: an episode list of 167 rows is the same problem as one of 3, and the
 * `N+1`-keys style acceptance of the ring already proved how much a 10-foot screen is decided by
 * small, exact rules.
 *
 * Portuguese is the screen's language (the tracker's UI is pt-BR throughout), so every sentence a
 * viewer reads is written here rather than at the JSX edge.
 */

/** `S04E01`: the season is part of the code because one tracked item is one season (T9.15). */
const pad2 = (value: number): string => String(value).padStart(2, '0');

/** `T4 · EP06`: the heading a player bar and its waiting screen lead with (T46 §7). */
export function episodeHeading(season: number, number: number): string {
  return `T${season} · EP${pad2(number)}`;
}

/**
 * The player's label, split into the two halves the bar paints (T46 §7, player 0.4.0).
 *
 * The library paints the episode first and the series after it, in two spans of its own
 * (`.pl-title-ep` / `.pl-title-series`, the separator dimmed between them), so the host hands the
 * pair over instead of a sentence the library would have to take apart again. `series` is empty for
 * a row whose series name is unknown — the bar then shows the heading alone.
 */
export interface PlayerLabel {
  /** `T4 · EP06`: what the viewer is looking for while the episode starts. */
  episode: string;
  /** The series name, confirming they opened the right show. */
  series: string;
}

/** The player's label, episode first (T46 §7). */
export function playerLabel(
  season: number,
  number: number,
  seriesTitle: string | null,
): PlayerLabel {
  return { episode: episodeHeading(season, number), series: (seriesTitle ?? '').trim() };
}

/**
 * The same label as one line, `T4 · EP06 · Série`.
 *
 * Kept for the callers that need a sentence rather than the two spans (a log, a test, an
 * accessible name); the player bar itself takes `playerLabel`.
 */
export function playerTitle(season: number, number: number, seriesTitle: string | null): string {
  const label = playerLabel(season, number, seriesTitle);
  return label.series === '' ? label.episode : `${label.episode} · ${label.series}`;
}

export const episodeCode = (season: number, number: number): string =>
  `S${pad2(season)}E${pad2(number)}`;

/** Stable identity of an episode across synthetic and persisted rows, same as the desktop's. */
export const episodeKey = (episode: { season: number; number: number }): string =>
  `${episode.season}:${episode.number}`;

/** How much of the episode is behind the viewer, 0–100, or `null` when there is nothing to draw. */
export function progressPercent(progress: TvEpisodeProgress | null): number | null {
  if (progress === null) return null;
  const { positionSeconds, durationSeconds } = progress;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const ratio = positionSeconds / durationSeconds;
  return Math.min(100, Math.max(0, Math.round(ratio * 100)));
}

/**
 * What the still says about progress: `assistido`, `faltam 12 min`, or nothing.
 *
 * The verdict is the api's (`watched`, computed at `WATCHED_REMAINING_RATIO`) — the screen never
 * does the 15% arithmetic itself, because two implementations of the same threshold is exactly how
 * a TV and a desktop end up disagreeing about whether someone finished an episode.
 */
export function progressLabel(progress: TvEpisodeProgress | null): string | null {
  if (progress === null) return null;
  if (progress.watched) return 'assistido';
  if (!Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0) return null;
  const remaining = progress.durationSeconds - progress.positionSeconds;
  if (!Number.isFinite(remaining) || remaining <= 30) return 'faltam segundos';
  const minutes = Math.ceil(remaining / 60);
  return `faltam ${minutes} min`;
}

/**
 * Whether an episode's `airDate` is still ahead of the device clock (S2, pedido 4).
 *
 * `airDate` and not the api's `aired` flag, on purpose: the flag is computed when the row is
 * written, and a screen left open across the airing hour would keep calling an episode "Em breve"
 * for as long as nobody reloaded. An unparseable (or absent) date is *not* upcoming — a row the api
 * could not date is a row this screen has no business calling future.
 */
export function isUpcoming(airDate: string | null, now: number = Date.now()): boolean {
  if (airDate === null) return false;
  const at = Date.parse(airDate);
  return Number.isFinite(at) && at > now;
}

/** The four circles a row can wear (S2, pedido 5). */
export type EpisodeOrbVariant = 'watched' | 'progress' | 'pending' | 'soon';

/**
 * One row's circle: what replaces the old `assistido` / `faltam 12 min` / `não iniciado` text.
 *
 * `percent` is what the `conic-gradient` ring fills with — 100 for a watched episode, the watched
 * share for a started one, 0 for anything the viewer has not touched. `minutes` is the number the
 * face prints: minutes watched when the episode is in progress, total minutes when it was never
 * started and the api knows the duration. `partial` marks a landed-but-under-a-minute position
 * (2.6 s of a 24 min episode is `0` whole minutes, and a `0` on screen reads as a bug), so the face
 * prints `<1`.
 *
 * `label` is the whole sentence the screen deliberately keeps *off* the still — `title`/`aria-label`
 * carry it, which is the price of a circle a viewer can read at three metres.
 */
export interface EpisodeOrb {
  variant: EpisodeOrbVariant;
  /** 0–100, the ring's fill. */
  percent: number;
  /** The whole minutes the face prints, or `null` when the face carries a glyph instead. */
  minutes: number | null;
  /** `true` when `minutes` is `0` but the viewer has watched something (printed as `<1`). */
  partial: boolean;
  label: string;
}

export function episodeOrb(input: {
  airDate: string | null;
  progress: TvEpisodeProgress | null;
  now?: number;
}): EpisodeOrb {
  const now = input.now ?? Date.now();
  if (isUpcoming(input.airDate, now)) {
    return { variant: 'soon', percent: 0, minutes: null, partial: false, label: 'Em breve' };
  }

  const progress = input.progress;
  if (progress !== null && progress.watched) {
    return { variant: 'watched', percent: 100, minutes: null, partial: false, label: 'assistido' };
  }

  const duration = progress === null ? 0 : progress.durationSeconds;
  const total =
    Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.round(duration / 60)) : null;
  const percent = progressPercent(progress);

  if (progress !== null && percent !== null) {
    const position = Math.max(0, progress.positionSeconds);
    const minutes = Math.floor(position / 60);
    const partial = minutes === 0 && position > 0;
    if (percent === 0 && minutes === 0 && !partial) {
      // A progress row parked at zero is the api's "nothing played yet", not a started episode.
      return {
        variant: 'pending',
        percent: 0,
        minutes: total,
        partial: false,
        label: total === null ? 'não iniciado' : `não iniciado · ${total} min`,
      };
    }
    const watched = partial ? '<1' : String(minutes);
    return {
      variant: 'progress',
      percent,
      minutes,
      partial,
      label: total === null ? `${watched} min assistidos` : `${watched} de ${total} min assistidos`,
    };
  }

  return {
    variant: 'pending',
    percent: 0,
    minutes: total,
    partial: false,
    label: total === null ? 'não iniciado' : `não iniciado · ${total} min`,
  };
}

/**
 * The next episode, in the room's own calendar (S2, pedido 7):
 * `Próximo: EP 8 · terça, 21:30`.
 *
 * `Intl.DateTimeFormat` with `pt-BR` and no `timeZone` is the point: the remote's device is the only
 * clock in the house the viewer trusts, so the screen never converts to UTC or to the server's zone.
 * `-feira` is dropped because a 10-foot line reads `terça, 21:30` faster than `terça-feira, 21:30`.
 *
 * A date in the past prints nothing at all: `nextEpisodeAt` is the *next* airing, and a stale one
 * would be worse than a missing line.
 */
const WEEKDAY_TIME = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function nextEpisodeLabel(
  detail: { nextEpisodeAt: string | null; nextEpisodeNumber: number | null },
  now: number = Date.now(),
): string | null {
  const raw = detail.nextEpisodeAt;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const at = Date.parse(raw);
  if (!Number.isFinite(at) || at <= now) return null;
  const when = WEEKDAY_TIME.format(new Date(at)).replace('-feira', '');
  const prefix =
    detail.nextEpisodeNumber === null
      ? 'Próximo episódio'
      : `Próximo: EP ${detail.nextEpisodeNumber}`;
  return `${prefix} · ${when}`;
}

/** The actions a still offers, in one line, with the bullet as separator (S2, pedido 6). */
export const EPISODE_ACTION_LEGEND = 'Baixar • Assistir enquanto baixa';

/* ---------------------------------------------------------------------------
 * the sub-focus follows the control (T81)
 * ------------------------------------------------------------------------ */

/**
 * The three controls a still can lend its sub-focus to. `play` is not one of them: it is the row
 * itself, which is exactly where the sub-focus goes when no control owns it.
 */
export type EpisodeVerb = 'download' | 'cancel' | 'delete';

/** The two corners of a still: the shared action box, and the trash behind it. */
export type EpisodeSlot = 'action' | 'trash';

/** Which corner a verb is drawn in. */
export const verbSlot = (verb: EpisodeVerb): EpisodeSlot =>
  verb === 'delete' ? 'trash' : 'action';

/**
 * The verbs a row is **really painting**, in the frame about to be shown (T81).
 *
 * This is not `row.controls`: the screen draws fewer controls than the row declares. A removal owns
 * the whole row and gives both corners to its busy trash (T74), so `Baixar` and `Cancelar` are not on
 * screen to hold a focus while it runs, and a row that left the season paints nothing at all.
 */
export function subfocusVerbs(
  row: { controls: readonly string[]; hasFile: boolean } | null | undefined,
  removal: boolean,
): EpisodeVerb[] {
  if (row === null || row === undefined) return [];
  if (removal) return ['delete'];
  const verbs: EpisodeVerb[] = [];
  if (row.controls.includes('download')) verbs.push('download');
  if (row.controls.includes('cancel')) verbs.push('cancel');
  if (row.hasFile) verbs.push('delete');
  return verbs;
}

/**
 * Where the sub-focus goes when the control it was on is no longer painted (T81).
 *
 * One rule for every swap in the same slot, and not one rule per transition (which is what left the
 * `Baixar → Cancelar` case behind after T80):
 *
 * 1. **Still there** — the control was not swapped, and the sub-focus stays exactly as it was.
 * 2. **The shared corner** — `Baixar` and `Cancelar` take turns in the same box, so the focus follows
 *    whatever is in it: the press that comes next is that control's own press, and `Cancelar` asks
 *    before it cancels, so a viewer who pressed OK on the corner never gets a silent cancellation.
 * 3. **The trash's corner** — only `Baixar` may take the trash's place. A focus meant for a file must
 *    never land on a `Cancelar` that appeared for another reason: a pending download does not inherit
 *    a press meant for the lixeira.
 * 4. **The slot emptied** — nobody inherits anything, and the sub-focus goes back to the row, which
 *    is the one control that is always there (`play`).
 *
 * `offered` must be what the row paints, not what it declares — see {@link subfocusVerbs}. A slot is
 * not the neighbourhood: a verb never migrates to the other corner, whatever appeared there.
 */
export function followSubfocus(
  verb: EpisodeVerb,
  offered: readonly EpisodeVerb[],
): EpisodeVerb | null {
  if (offered.includes(verb)) return verb;
  if (verbSlot(verb) === 'trash') return offered.includes('download') ? 'download' : null;
  if (offered.includes('cancel')) return 'cancel';
  return offered.includes('download') ? 'download' : null;
}

/**
 * Which episode the list opens on (spec pedido 3), over the list *in display order*.
 *
 * Three situations, in this order:
 *
 * 1. **A started episode** — the last one with progress the api does not call watched. This is the
 *    \"continuar\" case and the common one: the viewer stopped in the middle, and the next press of
 *    OK should resume exactly there.
 * 2. **Everything watched** — the first episode after the last watched one. A finished season opens
 *    on the episode that is actually next (a mid-season gap in the library is skipped).
 * 3. **Nothing watched** — the first episode.
 *
 * The answer is always a valid index into a non-empty list; an empty list answers `0` and the
 * screen renders its empty state instead of a ring.
 */
export function initialEpisodeIndex(
  episodes: readonly { progress: TvEpisodeProgress | null }[],
): number {
  if (episodes.length === 0) return 0;

  let lastStarted = -1;
  let lastWatched = -1;
  let hasProgress = false;
  for (let index = 0; index < episodes.length; index += 1) {
    const progress = episodes[index]?.progress ?? null;
    if (progress === null) continue;
    hasProgress = true;
    if (progress.watched) lastWatched = index;
    else lastStarted = index;
  }

  if (lastStarted >= 0) return lastStarted;
  if (!hasProgress) return 0;
  // Everything with progress is watched: the next episode is the first one after the last of them
  // that is still unwatched, or the last episode when the season ended there.
  for (let index = lastWatched + 1; index < episodes.length; index += 1) {
    if ((episodes[index]?.progress ?? null)?.watched !== true) return index;
  }
  return Math.min(lastWatched + 1, episodes.length - 1);
}

/**
 * Whether the api's answer is something the player can open right now.
 *
 * `enabled` is the feature flag, `mode` the api's verdict on this episode (`none` is \"nothing to
 * stream\"), and a mountable target proving the player has something to open. All three, because a
 * card that says \"assistir\" and then opens the player's error screen is worse than one that says why.
 */
export function isPlayablePlayback(playback: PlaybackDTO | null): boolean {
  if (playback === null) return false;
  if (playback.enabled !== true || playback.mode === 'none') return false;
  // Since T38 the player is mounted from a `{baseUrl, token, target}` triple, not from a URL: the
  // answer is playable when a target can be built, which is the same rule the mount itself applies.
  return playbackTarget(playback) !== null;
}

/** The short subtitle seal a still can carry: `PT-BR`, `ao vivo`, `sem legenda`. */
export function subtitleSeal(state: PlaybackSubtitleState | null | undefined): {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
} {
  switch (state) {
    case 'ptbr':
      return { label: 'PT-BR', tone: 'success' };
    case 'live':
      return { label: 'ao vivo', tone: 'warning' };
    default:
      return { label: 'sem legenda', tone: 'neutral' };
  }
}

/**
 * The seal a still shows once the episode has a library file (T46 §2).
 *
 * "ao vivo" is a fact about a *stream* — a track the player has to translate as it plays. An episode
 * already imported is not live in that sense: it is a file on disk, ready to play, and the still says
 * what it is. The same sentence replaces the live seal in both the still's footer and its accessible
 * label, so the row never claims two different states.
 */
export const LIBRARY_SEAL = Object.freeze({
  label: 'pronto para assistir',
  tone: 'success' as const,
});

/** The subtitle seal for an episode, with the library state winning whenever a file exists. */
export function stillSeal(input: {
  hasFile: boolean;
  playable: boolean;
  subtitle: PlaybackSubtitleState | null | undefined;
}): { label: string; tone: 'success' | 'warning' | 'neutral' } | null {
  if (input.hasFile) return LIBRARY_SEAL;
  if (!input.playable) return null;
  return subtitleSeal(input.subtitle);
}

/**
 * The player URL, plus the deep-link param the contract asked for (F5 §Tocar).
 *
 * **No longer used by the screens** (T38): the player is mounted in-app from `{baseUrl, token,
 * target}` and reports progress through its own callback, so nothing navigates with `&report=` any
 * more. Kept because the deep link is still the contract for a player opened as a page (another
 * consumer, a manual check), and removing it would make an old bookmark lie.
 *
 * - `report` — the absolute progress URL; the player POSTs to it every 15 s and on pause/ended, so
 *   the tracker learns where the viewer stopped without an iframe listening on its behalf.
 *
 * There is no `translate` flag: from 0.3.12 the player derives the subtitle from the file, so a
 * deep link that still carries `&translate=1` is a legacy bookmark the player itself ignores.
 *
 * The base already carries `?token=…&hash=…&index=…&autoplay=1` (built by `playerSrc`), so the
 * params are appended instead of re-serialised: the deploy's own encoding survives untouched.
 */
export function playerUrlWith(playerUrl: string, additions: { reportUrl?: string | null }): string {
  const params: string[] = [];
  const report = additions.reportUrl ?? null;
  if (report !== null && report !== '') params.push(`report=${encodeURIComponent(report)}`);
  if (params.length === 0) return playerUrl;

  const hashAt = playerUrl.indexOf('#');
  const head = hashAt === -1 ? playerUrl : playerUrl.slice(0, hashAt);
  const fragment = hashAt === -1 ? '' : playerUrl.slice(hashAt);
  const separator = head.includes('?') ? '&' : '?';
  return `${head}${separator}${params.join('&')}${fragment}`;
}

/** `http://host/api/v1/episodes/14/progress` — where this episode's progress is written. */
export function progressReportUrl(origin: string, episodeId: number | null): string | null {
  if (episodeId === null || !Number.isFinite(episodeId)) return null;
  const trimmed = origin.replace(/\/+$/, '');
  if (trimmed === '') return null;
  return `${trimmed}/api/v1/episodes/${episodeId}/progress`;
}

/* --- the situation chips ---------------------------------------------------- */

/** How much the tracker is doing for this series, as the desktop's two flags describe it. */
export type SeriesSituation = 'downloading' | 'monitoring' | 'paused';

export interface SituationChip {
  id: SeriesSituation;
  label: string;
  /** What pressing it will do, in one line under the chips. */
  description: string;
  flags: { monitored: boolean; autoDownload: boolean };
}

/**
 * The three situations, spelled as the desktop's `monitored`/`autoDownload` pairs.
 *
 * There is no `status` field on the api: `PATCH /api/v1/series/:id` takes the two booleans
 * (`UpdateSeriesDto`), which is exactly what the desktop's own toggles send. A chip therefore
 * writes the *pair*, and the active chip is derived from the flags the api answered — so the screen
 * cannot claim a situation the api does not have.
 *
 * The first chip says **Automático**, not "Baixando" (S2, pedido 3): on a series page the viewer is
 * choosing what the tracker does from now on, not narrating the one download that happens to be in
 * flight. The id stays `downloading` because it is what `situationOf` derives from the flags and
 * what the markup keys on — the words changed, the pair did not.
 */
export const SERIES_SITUATIONS: readonly SituationChip[] = Object.freeze([
  {
    id: 'downloading',
    label: 'Automático',
    description: 'baixa os episódios que faltam e acompanha os novos',
    flags: { monitored: true, autoDownload: true },
  },
  {
    id: 'monitoring',
    label: 'Monitorando',
    description: 'acompanha os novos episódios sem baixar sozinho',
    flags: { monitored: true, autoDownload: false },
  },
  {
    id: 'paused',
    label: 'Pausada',
    description: 'não baixa nem acompanha nada',
    flags: { monitored: false, autoDownload: false },
  },
] as const);

export const situationOf = (flags: {
  monitored: boolean;
  autoDownload: boolean;
}): SeriesSituation => {
  if (!flags.monitored && !flags.autoDownload) return 'paused';
  if (flags.monitored && flags.autoDownload) return 'downloading';
  return 'monitoring';
};

export const situationFlags = (
  id: SeriesSituation,
): { monitored: boolean; autoDownload: boolean } =>
  SERIES_SITUATIONS.find((chip) => chip.id === id)?.flags ?? {
    monitored: false,
    autoDownload: false,
  };

/* --- the words on the left column ------------------------------------------- */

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
  const total = detail.episodes.length > 0 ? detail.episodes.length : (detail.episodesTotal ?? 0);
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

/** One rectangle, in viewport coordinates — the two fields `getBoundingClientRect` gives us. */
export interface Band {
  top: number;
  bottom: number;
}

/** Breathing room the focused episode keeps from the top and the bottom of its band, in px. */
export const FOCUS_SCROLL_MARGIN = 20;

/** The season list: the one scroller of the series screen (`data-tv-shelf` in the markup). */
export const TV_SERIES_LIST_SELECTOR = '[data-tv-shelf]';

/**
 * How much one scroller has to move so `card` sits **centred** in the band the viewer sees (T40 §3).
 *
 * The answer is a **delta for `scrollTop`**: negative scrolls the list up (the card was above the
 * centre), positive scrolls it down, and it is applied on every stop — the list travels with the
 * ring. That is the rule the screen used to contradict: `clampScroll` landed flush on the edge and
 * then this function corrected "only enough to be whole", so a stop near the border moved the list
 * and a stop in the middle did not, and the focused still never sat where the eye expects it.
 *
 * `0` is now only the answer when the card's centre *is* the band's centre, or when the list is
 * already at the end that direction needs (a first/last episode: the centre becomes the natural
 * limit of the scroller). The card is measured by its rect, so the ring's `scale(1.04)` is included.
 *
 * `viewportHeight` is the height of the panel (`innerHeight` on the fixed TV screen). It matters
 * because the list can be taller than the window it lives in — the screen is `position: fixed` with
 * `overflow: hidden`, so the part below the panel is clipped, not scrollable — and the centring has
 * to aim at the middle of what is visible, not of the list's own box.
 *
 * `scrollTop`/`maxScroll` keep the answer inside the scroller's own range. `margin` shrinks the band
 * at both ends; it cancels out of the centre and only decides the fallback for a band with no room.
 */
export function focusScrollDelta(
  card: Band,
  list: Band,
  options: {
    margin?: number;
    viewportHeight?: number;
    scrollTop?: number;
    maxScroll?: number;
  } = {},
): number {
  const margin = Math.max(0, options.margin ?? FOCUS_SCROLL_MARGIN);
  if (![card.top, card.bottom, list.top, list.bottom].every(Number.isFinite)) return 0;

  const viewport = options.viewportHeight;
  const visibleBottom =
    typeof viewport === 'number' && Number.isFinite(viewport)
      ? Math.min(list.bottom, viewport)
      : list.bottom;
  const topLimit = list.top + margin;
  const bottomLimit = visibleBottom - margin;

  // The middle of the band the viewer really sees. A list shorter than its own two margins has no
  // band: centring on its box is still better than landing on its top edge.
  const centre =
    bottomLimit > topLimit ? (topLimit + bottomLimit) / 2 : (list.top + visibleBottom) / 2;

  let delta = (card.top + card.bottom) / 2 - centre;

  const current = options.scrollTop;
  const ceiling = options.maxScroll;
  if (typeof current === 'number' && Number.isFinite(current) && delta < -current) delta = -current;
  if (
    typeof current === 'number' &&
    Number.isFinite(current) &&
    typeof ceiling === 'number' &&
    Number.isFinite(ceiling) &&
    delta > ceiling - current
  ) {
    delta = ceiling - current;
  }
  // `0`, never `-0`: the caller compares the answer with `!== 0`, and a negative zero would be a
  // scroll of nothing on every stop.
  return delta === 0 ? 0 : delta;
}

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
 * when the next episode airs. Nothing is invented: a screen that describes a plot it was never told
 * is the one bug a viewer cannot detect from the sofa.
 */
export function seriesSynopsis(detail: TvSeriesDetail): string {
  const description = (detail.description ?? '').trim();
  if (description !== '') return description;

  const sentences: string[] = [];
  const year = detail.year === null ? 'ano desconhecido' : String(detail.year);
  const airing = airingLabel(detail.airingStatus);
  sentences.push(
    `${detail.titleRomaji} é ${kindOf(detail.format)} de ${year}${airing === null ? '' : `, ${airing}`}.`,
  );

  const total = detail.episodes.length > 0 ? detail.episodes.length : (detail.episodesTotal ?? 0);
  const ready = detail.episodes.filter((episode) => episode.hasFile).length;
  if (total > 0) {
    if (ready === total) {
      sentences.push(
        total === 1
          ? 'O episódio está na biblioteca.'
          : `A temporada inteira está na biblioteca, ${total} episódios.`,
      );
    } else if (ready === 0) {
      sentences.push(`Nenhum dos ${total} episódios está na biblioteca.`);
    } else {
      sentences.push(
        `${ready} de ${total} episódios ${ready === 1 ? 'está' : 'estão'} na biblioteca.`,
      );
    }
  }

  const nextAt = detail.nextEpisodeAt;
  if (typeof nextAt === 'string' && nextAt !== '') {
    const day = dateOf(nextAt);
    if (day !== '') {
      const subject =
        detail.nextEpisodeNumber === null
          ? 'O próximo episódio'
          : `O episódio ${detail.nextEpisodeNumber}`;
      sentences.push(`${subject} estreia em ${day}.`);
    }
  }

  return sentences.join(' ');
}

/* --- assistir enquanto baixa ------------------------------------------------ */

/**
 * The wait's budget: 2 min, whatever the verdict is fed by.
 *
 * The snapshot itself arrives by push now (`event: queue` on `GET /api/v1/queue/stream`), so this
 * is the only clock the happy path pays. The budget is a single `setTimeout` on the screen and it
 * never fetches — it just ends a wait the queue stopped talking about.
 */
export const WATCH_POLL_TIMEOUT_MS = 120_000;

/**
 * The cadence of the *fallback* `GET …/download`, used only while the SSE is not live (the relay
 * reports `hub: down`/`reconnecting`, or the connection itself is closed). Slow on purpose: it is
 * a safety net for a stream that is not delivering, not a competing source of truth.
 */
export const WATCH_FALLBACK_POLL_MS = 15_000;

export type WatchVerdict = 'wait' | 'ready' | 'failed';

/**
 * The wait's sentence when the budget ran out with the queue still saying nothing terminal.
 *
 * It is the only reason the screen can state without a row behind it, and it is deliberately the
 * last resort of `watchFailureReason`: everything the api *does* say about the row wins.
 */
export const WATCH_TIMEOUT_MESSAGE = 'o player não liberou a tempo';

/**
 * What the latest snapshot of the download means.
 *
 * The snapshot arrives by push — `downloadSnapshotFromQueue` in `watchReadiness.ts` turns a queue
 * row into it — and the fallback poll feeds the very same shape, so the verdict has one source
 * whichever path delivered it.
 *
 * `ready` is the moment the importer placed the library file (`file` present, state `imported`):
 * from then on `/playback` answers `mode:"file"` and the player can be opened. `failed` covers the
 * terminal queue states and the 2 min budget running out. A `null` snapshot (no row for the episode
 * yet, or the REST 404 `no_download` of a row that swapped or cancelled) is not a failure by itself:
 * the budget decides.
 *
 * Two states are deliberately *not* failures (T40):
 *
 * - `swapped` is the watchdog dropping this torrent and walking to the next candidate — the chain
 *   is still trying, so the wait continues. Only a `failed` row is the end of the road.
 * - `queued` is a grab whose publish the hub has not accepted yet. It is a download in flight (the
 *   api reads it as one too, see `DOWNLOADING_QUEUE_STATES`), and the 2 min budget is the only clock
 *   that should ever call it over.
 *
 * **T53:** `imported` is ready only when the file is really there. The row that imported an episode
 * stays behind after the user deletes the file, and reading it as ready opened a player on nothing
 * (or left the wait spinning until the budget) — the same settled-row mistake the api had. An
 * `imported` row without a file means the download is not coming from it; `watchFailureReason` says
 * so in words.
 */
export function watchPollVerdict(
  snapshot: TvDownloadSnapshot | null,
  elapsedMs: number,
): WatchVerdict {
  const state = snapshot?.state ?? null;
  const phase = snapshot?.phase ?? null;
  if (snapshot !== null && snapshot.hasFile) return 'ready';
  // T71: `preparing` is a *wait*, never a failure and never the end of the wait — the submission
  // answered before the player did, on purpose, and the player is still accepting the torrent.
  if (phase === 'preparing') {
    return Number.isFinite(elapsedMs) && elapsedMs >= WATCH_POLL_TIMEOUT_MS ? 'failed' : 'wait';
  }
  // T71: the preparation finished, so the torrent is in the player: that is the moment to read
  // `/playback` and open. The verdict keeps the old meaning ("ask the route"), the phase only
  // decides *when* it is true — a download still being fetched is playable live.
  if (phase === 'downloading') return 'ready';
  // The preparation failed: the row's own reason is the end of this wait.
  if (phase === 'failed') return 'failed';
  if (state === 'imported') return 'failed';
  if (state === 'failed' || state === 'cancelled') return 'failed';
  if (Number.isFinite(elapsedMs) && elapsedMs >= WATCH_POLL_TIMEOUT_MS) return 'failed';
  return 'wait';
}

/**
 * Why the wait ended without the player, in words a viewer on a sofa can act on (T40 §6).
 *
 * The api already knows: a user cancellation writes `cancelled_by_user`, the importer writes
 * `import_failed` (or its own message), and the swap watchdog writes `torrent_swapped:<verdict>`.
 * Before this function the screen threw that away and said "o player não liberou a tempo" for all of
 * them, which is both untrue (nothing timed out) and useless (the viewer may have cancelled it).
 *
 * A `null` snapshot, or one whose state is not terminal, is the budget: the queue genuinely stopped
 * talking about the row.
 */
export function watchFailureReason(snapshot: TvDownloadSnapshot | null): string {
  const state = snapshot?.state ?? null;
  const error = (snapshot?.lastError ?? '').trim();
  // T71: the player's own refusal is a sentence of its own — the download is fine, the player is
  // what did not accept the torrent, and that is exactly what the `preparing → failed` leg records.
  const prepare = (snapshot?.prepareError ?? '').trim();
  if (prepare !== '') {
    if (prepare === 'player_disabled') return 'o player está desligado no tracker';
    if (prepare === 'magnet_unavailable') return 'o release não tem magnet para o player';
    return 'o player não aceitou o torrent';
  }
  if (state === 'cancelled' || error === 'cancelled_by_user') return 'download cancelado';
  // T53: the settled row that outlived its file. It is not a timeout and not an importer error:
  // the download finished and there is nothing in the library to play, so asking again is the next
  // step (the row's own `Baixar` now works).
  if (state === 'imported' && snapshot?.hasFile !== true) return 'o download terminou sem arquivo';
  if (error.includes('no_peers')) return 'release sem peers';
  if (/import/i.test(error)) return 'erro ao importar o arquivo';
  if (state === 'failed' || state === 'swapped' || error !== '') {
    return error === ''
      ? 'o download falhou'
      : `o download falhou: ${error.replace(/^torrent_swapped:/, '')}`;
  }
  return WATCH_TIMEOUT_MESSAGE;
}

/**
 * Why `POST …/watch` did not start a wait, as the **shared** per-reason notice (T53).
 *
 * Before this function the screen collapsed every 409 into "a fila já tem este download", so an
 * unmonitored episode and a blocklisted release both blamed a queue that had nothing to do with
 * them — the measured complaint. The table itself is `episodeFailureNotice`, the one the library
 * card renders, so a reason can never be two different sentences on two screens, and the caller
 * decides how much of it a 10-foot row prints (`title` on the row, `description` under it).
 */
export function watchStartNotice(
  status: number | null,
  code: string | null,
  message = '',
): EpisodeFailureNotice {
  return episodeFailureNotice(new ApiError(status ?? 0, code ?? '', message));
}
