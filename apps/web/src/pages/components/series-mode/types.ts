import type { ReactElement } from 'react';
import type { SeriesDTO } from '../../../api/types';

/**
 * The mode dialog's contract (T26.4): the four verbs a series can be put in, the tone each one is
 * painted in, and what the dialog needs from the page.
 *
 * The types live apart from the dialog because four modules read them — the options table, the
 * removal dialog, the search's add rows and the pages — and none of them should have to import the
 * dialog to name a verb.
 */

export type SeriesModeAction = 'download-all' | 'download-rest' | 'follow' | 'add-only';

/** Colour family of an option's chip; the icon and the colour together name the action. */
export type SeriesModeTone = 'accent' | 'info' | 'neutral' | 'danger';

export interface SeriesModeOption {
  action: SeriesModeAction;
  label: string;
  description: string;
  icon: ReactElement;
  tone: SeriesModeTone;
}

export interface SeriesModeModalProps {
  /** `null` keeps the dialog closed; the page clears it on `onClose`. */
  series: SeriesDTO | null;
  onClose: () => void;
  /** The page re-reads the library (and says what happened) once the write resolved. */
  onDone: (action: SeriesModeAction) => void;
}
