import type { ReactElement } from 'react';
import type { AddMode } from '../../../api/series';
import type { AnimeMetadataDTO } from '../../../api/types';
import type { SeriesModeTone } from '../SeriesModeModal';
import { BookmarkPlusIcon, DownloadIcon, EyeIcon } from '../icons';

/**
 * The add rows for one entry (T26.4). `all` is the sweep, `future` the follow, `none` the plain
 * bookmark — and the two exceptions are the point of the function:
 *
 * - `future` is meaningless once AniList says the show ended (`FINISHED`, `CANCELLED`): there is no
 *   next episode to follow, so offering it only produces a series that will never queue anything;
 * - a `RELEASING` show with a known episode count makes `all` do two things at once, and the label
 *   says so instead of letting the user discover the follow later.
 *
 * It lives with the search because it is the search's own knowledge of what "add" can mean: the
 * preview renders exactly these rows, and the TV preview renders the same ones as its stops.
 */

export interface AddModeRow {
  mode: AddMode;
  label: string;
  description: string;
  tone: SeriesModeTone;
  icon: ReactElement;
}

export function addModeRows(anime: AnimeMetadataDTO): AddModeRow[] {
  const status = anime.status ?? null;
  const canFollow = status !== 'FINISHED' && status !== 'CANCELLED';
  const sweepsAndFollows = status === 'RELEASING' && anime.episodesTotal !== null;

  const rows: AddModeRow[] = [
    {
      mode: 'all',
      label: sweepsAndFollows ? 'Baixar tudo e acompanhar' : 'Baixar tudo',
      description: sweepsAndFollows
        ? 'Baixa o que já saiu e continua acompanhando os próximos episódios'
        : 'Baixa também os episódios que já saíram',
      tone: 'accent',
      icon: <DownloadIcon />,
    },
  ];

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
    label: 'Apenas adicionar',
    description: 'Entra na biblioteca sem baixar nada',
    tone: 'neutral',
    icon: <BookmarkPlusIcon />,
  });

  return rows;
}
