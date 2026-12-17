import type { AddMode } from '../../api/series';
import type { AnimePreviewDTO } from '../../api/types';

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
 * this one in the same stroke. `open` is the already-tracked entry, and the three add modes
 * keep the verbs the desktop rows already carry. (S64: leaving the preview is the screen's
 * own Voltar pill now, not a stop of this list.)
 */
export type PreviewActionIcon = 'download' | 'follow' | 'add' | 'open';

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
  /** The add is in flight: every add stop is disabled. */
  adding: boolean;
  /** Opens the tracked series this entry already is. */
  onOpen: (seriesId: number) => void;
  onAdd: (mode: AddMode) => void;
}

/**
 * The three add modes, shared with the desktop search so the TV preview cannot drift.
 * This is a copy of the desktop's `addModeRows` from `AnimeSearchPanel.tsx`.
 */
function addModeRows(entry: AnimePreviewDTO) {
  const totalEpisodes = entry.totalEpisodes ?? 0;
  const airedEpisodes = entry.airedEpisodes ?? 0;
  const remaining = totalEpisodes - airedEpisodes;

  return [
    {
      mode: 'all' as AddMode,
      label: 'Baixar tudo',
      description: `${totalEpisodes} episódios (${remaining} futuros)`,
      tone: 'accent' as PreviewActionTone,
    },
    {
      mode: 'future' as AddMode,
      label: 'Acompanhar',
      description: `só os ${remaining} que ainda vão sair`,
      tone: 'info' as PreviewActionTone,
    },
    {
      mode: 'none' as AddMode,
      label: 'Apenas adicionar',
      description: 'nada baixa agora',
      tone: 'neutral' as PreviewActionTone,
    },
  ];
}

/** The stops of one entry: either `open`, or the add modes. Leaving is not a stop (S64). */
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
