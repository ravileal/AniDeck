import type { ReactElement } from 'react';
import type { AddMode } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import { BookmarkPlusIcon, EyeIcon } from '../icons';

/**
 * The add rows for one entry (T26.4). The preview offers two choices: `future` (follow) and
 * `none` (plain bookmark, labelled «Adicionar») — and the exception is the point of the function:
 *
 * - `future` is meaningless once AniList says the show ended (`FINISHED`, `CANCELLED`): there is no
 *   next episode to follow, so offering it only produces a series that will never queue anything.
 *
 * The backlog sweep (`all`) is no longer offered by the add screen; the api still accepts it for
 * other callers. This lives in shared because both the desktop search (historically) and the TV
 * preview render the same rows, and the TV preview uses these as its stops.
 */

export interface AddModeRow {
  mode: Exclude<AddMode, 'all'>;
  label: string;
  description: string;
  tone: 'accent' | 'info' | 'neutral';
  icon: ReactElement;
}

export function addModeRows(anime: AnimeMetadataDTO): AddModeRow[] {
  const status = anime.status ?? null;
  const canFollow = status !== 'FINISHED' && status !== 'CANCELLED';

  const rows: AddModeRow[] = [];

  if (canFollow) {
    rows.push({
      mode: 'future',
      label: 'Baixar e acompanhar',
      description: 'Segue o que ainda vai ao ar, sem baixar o que já saiu',
      tone: 'info',
      icon: <EyeIcon />,
    });
  }

  rows.push({
    mode: 'none',
    label: 'Adicionar',
    description: 'Entra na biblioteca sem baixar nada',
    tone: 'neutral',
    icon: <BookmarkPlusIcon />,
  });

  return rows;
}
