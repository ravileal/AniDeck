import type { ReactElement } from 'react';
import type { SeriesDTO } from '../../../api/types';
import { CheckIcon, ClockIcon, CloseIcon, EyeIcon } from '../icons';

/**
 * The card's own readings of a series: its status tag, its short countdown and the two labels that
 * feed them (T48 §3).
 *
 * They are pure and live apart from the card because they are the one part of a poster that is
 * *text*: a screen that wants the same words (a list row, a test with a fixed clock) reads them here
 * instead of re-implementing the rules.
 */

/** `E07` for a known next episode, `Próximo` when AniList only knows the date. */
export const episodePrefix = (number: number | null): string =>
  number === null ? 'Próximo' : `E${String(number).padStart(2, '0')}`;

/**
 * The status tag a card wears (T48 §3), in the spec's own three words.
 *
 * `airingStatus` is AniList's verbatim value and the tag translates it once, here, so the gallery
 * has one vocabulary: an announced show is `anunciado`, an on-air one is `em exibição`, a closed one
 * is `finalizado`. The two extra AniList states keep their honest names instead of borrowing one of
 * the three: a cancelled show is `cancelado` and a paused one `em hiato`. A row stored before the
 * column existed (`null`) draws no tag at all — an unknown state is not a claim.
 */
export interface SeriesStatusTag {
  /** Class suffix (`anunciado`, `em-exibicao`, …) so a stylesheet can colour it. */
  key: string;
  label: string;
  color: string;
  icon: ReactElement;
}

export function seriesStatusTag(series: SeriesDTO): SeriesStatusTag | null {
  switch (series.airingStatus ?? null) {
    case 'NOT_YET_RELEASED':
      return {
        key: 'anunciado',
        label: 'anunciado',
        color: 'var(--ui-blue)',
        icon: <ClockIcon />,
      };
    case 'RELEASING':
      return {
        key: 'em-exibicao',
        label: 'em exibição',
        color: 'var(--ui-accent)',
        icon: <EyeIcon />,
      };
    case 'FINISHED':
      return {
        key: 'finalizado',
        label: 'finalizado',
        color: 'var(--ui-text-3)',
        icon: <CheckIcon />,
      };
    case 'CANCELLED':
      return {
        key: 'cancelado',
        label: 'cancelado',
        color: 'var(--ui-red)',
        icon: <CloseIcon />,
      };
    case 'HIATUS':
      return {
        key: 'em-hiato',
        label: 'em hiato',
        color: 'var(--ui-orange, var(--ui-text-2))',
        icon: <ClockIcon />,
      };
    default:
      return null;
  }
}

/**
 * The short "how long" the card prints (T48 §3): `3d 4h`, `4h 12min`, `12min`.
 *
 * Minutes are rounded (not floored) because the label answers "how long", and a countdown that
 * reads `4h 0min` for another 59 seconds is a small lie the rounding removes. The minute unit drops
 * out once days are on the label — that is what makes it a *short* countdown, and the exact airing
 * time stays one hover away in the element's `title`.
 */
export function remainingLabel(remainingMs: number): string {
  const minutes = Math.max(1, Math.round(remainingMs / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}min` : `${hours}h`;
  return `${mins}min`;
}

/**
 * `E07 em 3d 4h`, `Estreia em 12min`, or `null` when there is nothing to count down to. Pure so the
 * text can be pinned in a test with a fixed clock; the page supplies `now` from its single interval.
 *
 * Two statuses have a countdown (T48 §3): an airing series counts to its next episode, and an
 * announced one counts to the premiere when AniList answered a date (`nextEpisodeAt`, the same
 * field the tracker already stores). A finished/cancelled show has nothing left to wait for.
 */
export function airingCountdown(series: SeriesDTO, now: number): string | null {
  const status = series.airingStatus ?? null;
  const airing = status === 'RELEASING';
  const announced = status === 'NOT_YET_RELEASED';
  if (!airing && !announced) return null;

  const at = series.nextEpisodeAt;
  if (typeof at !== 'string' || at === '') return null;

  const target = Date.parse(at);
  if (!Number.isFinite(target)) return null;

  const remaining = target - now;
  if (remaining <= 0)
    return airing ? `${episodePrefix(series.nextEpisodeNumber ?? null)} agora` : null;

  const short = remainingLabel(remaining);
  return announced
    ? `Estreia em ${short}`
    : `${episodePrefix(series.nextEpisodeNumber ?? null)} em ${short}`;
}

/** The tag, painted the way the card wears it (one element, both gallery shapes). */
export function StatusTagView({ tag }: { tag: SeriesStatusTag }): ReactElement {
  return (
    <span
      className={`series-card-status series-card-status--${tag.key}`}
      data-status={tag.key}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        color: tag.color,
        fontSize: 12,
        fontWeight: 600,
      }}
    >
      {tag.icon}
      {tag.label}
    </span>
  );
}
