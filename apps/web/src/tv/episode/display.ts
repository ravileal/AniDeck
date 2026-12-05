import type { EpisodeOrb } from '../seriesNavigation';
import type { TvEpisodeRow } from './row';
import type { EpisodeCardState } from './state';
/**
 * Everything the still paints, as one object (T83 §6): `episodeDisplay(row, context)` decides every
 * word, tone and marker, and the card only paints it — the screen adds `focus`/`pending`, never copy.
 */
/** How the stylesheet knows an in-row sentence: progress, a refusal, a date, an action. */
export type EpisodeNoteTone = 'progress' | 'danger' | 'soon' | 'action';
export interface EpisodeDisplaySeal {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
}
/** A control the card paints, as far as painting is concerned. */
export interface EpisodeDisplay {
  /** The row's identity: `data-card-id`, and the id prefix of its controls. */
  key: string;
  /** `S04E01`. */
  code: string;
  title: string;
  /** The whole accessible sentence, composed once — the calendar case prints its date here, once. */
  label: string;
  /** The row's own sentence under the title, or `null` where the circle speaks instead. */
  note: string | null;
  noteTone: EpisodeNoteTone;
  /** A refused action's reason, on its own line under the row (T53). */
  detail: string | null;
  seal: EpisodeDisplaySeal | null;
  orb: EpisodeOrb;
  /** 0–100 of the circle's ring: the download share while bytes move, else the watched share. */
  ringPercent: number;
  /** `true` when the ring is the download's, so the circle wears its play glyph. */
  downloadingOrb: boolean;
  /** 0–100 of the bar under the still, or `null` when the viewer never started the episode. */
  progressPercent: number | null;
  thumbUrl: string | null;
  /** The episode number, printed by the thumbnail's fallback box. */
  number: number;
  /** The removal that owns the row for its whole length (T70). */
  removal: { active: boolean; undoOpen: boolean; busy: boolean };
  /** `true` when the episode has not aired: the still wears the calendar tone. */
  upcoming: boolean;
}
/** The last press, in the words the row is showing (`queuing`, `waiting`, `error`). */
export interface EpisodePending {
  phase: 'queuing' | 'waiting' | 'error';
  /** The verb that produced the wait, so the card lights only its own control (T87). */
  action?: 'watch' | 'download' | 'cancel' | 'monitor';
  message: string;
  detail?: string | null;
}
export interface EpisodeRemovalView {
  active: boolean;
  undoOpen: boolean;
  busy: boolean;
}
export interface EpisodeDisplayContext {
  /** What *this* screen is doing to the row right now (T53): it wins over the row's own copy. */
  pending?: EpisodePending | null;
  /** The removal the screen owns for this row, when it owns one. */
  removal?: EpisodeRemovalView | null;
  /** `true` while the cancellation is waiting for the viewer's second OK (T40 §5). */
  confirming?: boolean;
}
/** The question the cancellation asks on the row itself. */
export const CANCEL_QUESTION = 'Cancelar o download? OK confirma';

/**
 * The tone of the row's own sentence: the calendar is "soon", a failure is a danger, an episode in
 * flight is progress, and everything else is the row's plain action.
 */
const toneOf = (state: EpisodeCardState): EpisodeNoteTone => {
  switch (state.kind) {
    case 'upcoming':
      return 'soon';
    case 'failed':
      return 'danger';
    case 'preparing':
    case 'downloading':
      return 'progress';
    default:
      return 'action';
  }
};

/**
 * The sentence and the tone the row shows.
 *
 * Order is T53's: what this very press is doing, then the question a destructive press is asking,
 * then the row's own sentence from the union. A failure is the one case whose tone is not neutral —
 * it is the only sentence on the still that says something went wrong.
 */
const sentenceOf = (
  row: TvEpisodeRow,
  context: EpisodeDisplayContext,
): { note: string | null; noteTone: EpisodeNoteTone; detail: string | null } => {
  const pending = context.pending ?? null;
  if (pending !== null) {
    return {
      note: pending.message,
      noteTone: pending.phase === 'error' ? 'danger' : 'progress',
      detail: pending.detail ?? null,
    };
  }
  if (context.confirming === true)
    return { note: CANCEL_QUESTION, noteTone: 'danger', detail: null };
  return { note: row.note, noteTone: toneOf(row.card), detail: null };
};

/** The words a non-removal row speaks: its retry, or its circle, plus the state detail. */
const spokenState = (
  row: TvEpisodeRow,
  sentence: { note: string | null; detail: string | null },
): Array<string | null> => [
  row.card.kind === 'failed'
    ? `Tentar de novo ${row.code}`
    : row.card.kind === 'upcoming'
      ? null
      : row.orb.label,
  row.seal?.label ?? null,
  sentence.note,
  sentence.detail,
];

/**
 * The whole accessible name, composed once — the pixel lost its captions (T87), so every word the
 * row used to paint lives here: the seal, the sentence, the failure question and the detail.
 */
const labelOf = (
  row: TvEpisodeRow,
  removal: EpisodeRemovalView,
  sentence: { note: string | null; detail: string | null },
): string => {
  const parts = [
    row.code,
    row.title,
    ...(removal.active
      ? [removal.undoOpen ? 'removido' : 'removendo o arquivo']
      : spokenState(row, sentence)),
  ];
  return parts.filter((part): part is string => part !== null && part !== '').join(', ');
};

/** The display of one row: every word the still paints, decided here and nowhere else. */
export function episodeDisplay(
  row: TvEpisodeRow,
  context: EpisodeDisplayContext = {},
): EpisodeDisplay {
  const removal: EpisodeRemovalView = context.removal ?? {
    active: false,
    undoOpen: false,
    busy: false,
  };
  const { note, noteTone, detail } = sentenceOf(row, context);
  const downloading = row.downloadPercent !== null;
  return {
    key: row.key,
    code: row.code,
    title: row.title,
    label: labelOf(row, removal, { note, detail }),
    note,
    noteTone,
    detail,
    seal: row.seal,
    orb: row.orb,
    ringPercent: downloading ? (row.downloadPercent ?? 0) : row.orb.percent,
    downloadingOrb: downloading,
    progressPercent: row.percent,
    thumbUrl: row.thumbUrl,
    number: row.number,
    removal,
    upcoming: row.upcoming,
  };
}
