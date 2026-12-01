import type { EpisodeDTO, SeriesDTO, SeriesDetailDTO } from '../../../api/types';
import { BookmarkPlusIcon, DownloadIcon, EyeIcon } from '../icons';
import type { SeriesModeOption } from './types';

/**
 * The options that apply to this series, in the order the dialog offers them: the two download
 * verbs first (they are what the user came for), then the two tracking verbs.
 *
 * `detail === null` (read in flight, or failed) hides the two download verbs and keeps the rest:
 * `follow` only needs the series row, and `add-only` always applies. An episode counts as aired only
 * when the api says `aired === true`, so a missing field reads as "not aired yet" and never invents a
 * backlog.
 *
 * The removal is deliberately absent (T44): it lives in the card's own action menu and its own
 * dialog, because a destructive verb behind a control labelled "Monitorar" is the one place a user
 * does not look for it.
 */
/** The three facts the two download verbs read from the episode list. */
interface EpisodeFacts {
  hasFile: boolean;
  airedMissing: boolean;
  airedAny: boolean;
}

const factsOf = (episodes: readonly EpisodeDTO[]): EpisodeFacts => ({
  hasFile: episodes.some((episode) => episode.hasFile),
  airedMissing: episodes.some((episode) => episode.aired === true && !episode.hasFile),
  airedAny: episodes.some((episode) => episode.aired === true),
});

export function seriesModeOptions(
  series: SeriesDTO,
  detail: SeriesDetailDTO | null,
): SeriesModeOption[] {
  const options: SeriesModeOption[] = [];
  const airingStatus = series.airingStatus ?? null;
  const releasing = airingStatus === 'RELEASING';
  const { hasFile, airedMissing, airedAny } = factsOf(detail?.episodes ?? []);

  if (detail !== null && !hasFile && airedAny) {
    options.push({
      action: 'download-all',
      // On a show that is still airing the same click also starts the follow, so the label says
      // both halves instead of promising only the backlog.
      label: releasing ? 'Baixar tudo e acompanhar' : 'Baixar tudo',
      description: releasing
        ? 'Baixa o que já saiu e continua acompanhando os próximos episódios'
        : 'Baixa todos os episódios que já foram ao ar',
      icon: <DownloadIcon />,
      tone: 'accent',
    });
  }

  if (detail !== null && hasFile && airedMissing) {
    options.push({
      action: 'download-rest',
      label: 'Baixar restantes',
      description: 'Baixa só os episódios que ainda faltam, sem repetir os que já estão no disco',
      icon: <DownloadIcon />,
      tone: 'accent',
    });
  }

  if (releasing || airingStatus === 'NOT_YET_RELEASED') {
    options.push({
      action: 'follow',
      label: 'Acompanhar futuros',
      description: 'Baixa cada episódio novo assim que ele sair',
      icon: <EyeIcon />,
      tone: 'info',
    });
  }

  options.push({
    action: 'add-only',
    label: 'Apenas adicionar',
    description: 'Mantém na biblioteca sem baixar nem acompanhar nada',
    icon: <BookmarkPlusIcon />,
    tone: 'neutral',
  });

  return options;
}
