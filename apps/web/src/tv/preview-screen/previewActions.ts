import type { AddMode } from '../../api/series';
import type { AnimePreviewDTO } from '../../api/types';
import { addModeRows } from '../../shared/search/addModeRows';

/**
 * The stops of an AniList preview, in one place (T42, T46 §3).
 *
 * Both previews — the desktop page and the television screen — offer the same two add choices
 * (`future` and `none`) with the same labels and the same required choice; they differ only in how
 * they paint the stops. This module owns *which* stops exist and what each one does, so a choice
 * that exists on one screen cannot quietly be missing from the other.
 *
 * `run` is `null` while the add is in flight: the caller paints that stop disabled instead of
 * letting a second press post a second time.
 */

/** Colour family of a stop; the screen's stylesheet decides what a tone looks like. */
export type PreviewActionTone = 'accent' | 'info' | 'neutral';

/**
 * The glyph a stop leads with, as paint metadata (S61-A): which mark is the screen's own
 * decision — the desktop rows keep their icons in `addModeRows`, the television screen paints
 * this one in the same stroke. `open` is the already-tracked entry, and the two add choices
 * keep the verbs the desktop rows already carry. (S64: leaving the preview is the screen's
 * own Voltar pill now, not a stop of this list.)
 */
export type PreviewActionIcon = 'follow' | 'add' | 'open';

const ICON_BY_MODE: Record<Exclude<AddMode, 'all'>, PreviewActionIcon> = {
  future: 'follow',
  none: 'add',
};

export interface PreviewAction {
  key: string;
  label: string;
  description: string;
  /** `null` means the stop is painted disabled (the add is in flight). */
  run: (() => void) | null;
  tone: PreviewActionTone;
  icon: PreviewActionIcon;
}

export interface PreviewActionOptions {
  /** The add is in flight: every add stop is disabled. */
  adding: boolean;
  /** Opens the tracked series this entry already is. */
  onOpen: (seriesId: number) => void;
  onAdd: (mode: AddMode) => void;
}

/** The stops of one entry: either `open`, or the add choices. Leaving is not a stop (S64). */
export function previewActions(
  entry: AnimePreviewDTO | null,
  { adding, onOpen, onAdd }: PreviewActionOptions,
): PreviewAction[] {
  if (entry === null) return [];

  if (entry.trackedSeriesId !== null) {
    const tracked = entry.trackedSeriesId;
    return [
      {
        key: 'open',
        label: 'Abrir na biblioteca',
        description: 'esta série já está na biblioteca',
        run: () => onOpen(tracked),
        tone: 'accent',
        icon: 'open',
      },
    ];
  }

  return addModeRows(entry).map((row) => ({
    key: row.mode,
    label: row.label,
    description: row.description,
    run: adding ? null : () => onAdd(row.mode),
    tone: row.tone,
    icon: ICON_BY_MODE[row.mode],
  }));
}
