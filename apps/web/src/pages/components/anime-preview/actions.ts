import type { AddMode } from '../../../api/series';
import type { AnimePreviewDTO } from '../../../api/types';
import { addModeRows } from '../AnimeSearchPanel';

/**
 * The stops of an AniList preview, in one place (T42, T46 §3).
 *
 * Both previews — the desktop page and the television screen — offer the same three add modes with
 * the same labels and the same required choice; they differ only in how they paint the stops. This
 * module owns *which* stops exist and what each one does, so a mode that exists on one screen cannot
 * quietly be missing from the other.
 *
 * `run` is `null` while the add is in flight: the caller paints that stop disabled instead of
 * letting a second press post a second time.
 */

/** Colour family of a stop; the screen's stylesheet decides what a tone looks like. */
export type PreviewActionTone = 'neutral' | 'accent' | 'info' | 'danger';

/**
 * The glyph a stop leads with, as paint metadata (S61-A): which mark is the screen's own
 * decision — the desktop rows keep their icons in `addModeRows`, the television screen paints
 * this one in the same stroke. `home` is back, `open` the already-tracked entry, and the
 * three add modes keep the verbs the desktop rows already carry.
 */
export type PreviewActionIcon = 'home' | 'download' | 'follow' | 'add' | 'open';

const ICON_BY_MODE: Record<AddMode, PreviewActionIcon> = {
  all: 'download',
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
  /** The add is in flight: every add stop is disabled, `back` is not. */
  adding: boolean;
  /** Leaves the preview without adding anything. */
  onLeave: () => void;
  /** Opens the tracked series this entry already is. */
  onOpen: (seriesId: number) => void;
  onAdd: (mode: AddMode) => void;
}

/** The stops of one entry: always `back`, then either `open` or the add modes. */
export function previewActions(
  entry: AnimePreviewDTO | null,
  { adding, onLeave, onOpen, onAdd }: PreviewActionOptions,
): PreviewAction[] {
  const back: PreviewAction = {
    key: 'back',
    label: 'Voltar para a estante',
    description: 'sai desta prévia sem adicionar nada',
    run: onLeave,
    tone: 'neutral',
    icon: 'home',
  };
  if (entry === null) return [back];

  if (entry.trackedSeriesId !== null) {
    const tracked = entry.trackedSeriesId;
    return [
      back,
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

  return [
    back,
    ...addModeRows(entry).map((row) => ({
      key: row.mode,
      label: row.label,
      description: row.description,
      run: adding ? null : () => onAdd(row.mode),
      tone: row.tone,
      icon: ICON_BY_MODE[row.mode],
    })),
  ];
}
