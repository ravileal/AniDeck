import { useMemo } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, Modal, Skeleton } from '@ravileal/ui';
import { episodeLabel } from '../../../api/series';
import type { EpisodeDTO, SeriesDTO } from '../../../api/types';
import { useSeriesDetail } from '../series-mode/useSeriesDetail';
import type { PlaybackTarget } from '../PlayerModal';
import { episodeAvailability } from './episodeAvailability';
import type { EpisodeAction } from './episodeAvailability';
import { useEpisodeActions } from './useEpisodeActions';

/**
 * The episode list the card's menu opens (T49).
 *
 * The measured complaint was that "baixar / baixar e assistir" from the library was impossible and
 * only ever answered "não foi possível baixar". The menu exists to put both verbs where the user
 * already is, and both run the exact chain the series page runs — no second download path (the
 * writes live in `useEpisodeActions`, the availability sentence in `episodeAvailability.ts`).
 *
 * The dialog reads `GET /series/:id` on open and paints skeletons until it answers: an episode list
 * guessed from the series row would be a list of rows the api may not have.
 */

/** Skeleton rows painted while the episode read is in flight — never a guessed episode list. */
const EPISODE_SKELETON_ROWS = 3;

export interface SeriesEpisodeMenuProps {
  series: SeriesDTO;
  onClose: () => void;
  /** The page re-reads the library after a write, so the next render is not stale. */
  onLibraryChanged?: () => void;
  /** Opens the player for the episode the watch call answered; the card owns the modal. */
  onPlay: (target: PlaybackTarget) => void;
}

export function SeriesEpisodeMenu({
  series,
  onClose,
  onLibraryChanged,
  onPlay,
}: SeriesEpisodeMenuProps): ReactElement {
  const { detail, loading, error: loadError, reload } = useSeriesDetail(series.id);

  // The same season filter the series screen applies: one tracked item is one season (T9.15).
  const episodes = useMemo<EpisodeDTO[]>(() => {
    if (detail === null) return [];
    return detail.episodes
      .filter((episode) => episode.season === detail.season)
      .sort((left, right) => left.number - right.number);
  }, [detail]);

  const actions = useEpisodeActions({ series, episodes, onLibraryChanged, onPlay });

  return (
    <Modal open title={`Episódios de ${series.titleRomaji}`} maxWidth={560} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ui-text-2)' }}>
          Baixar usa o mesmo caminho da página da série. Baixar e assistir abre o player enquanto o
          episódio baixa.
        </p>

        {actions.notice === null ? null : (
          <Alert
            tone={actions.notice.tone}
            title={actions.notice.title}
            action={
              actions.retryable ? (
                <Button variant="secondary" size="sm" onClick={actions.retryLast}>
                  Procurar de novo
                </Button>
              ) : undefined
            }
          >
            {actions.notice.description}
          </Alert>
        )}

        <EpisodeBody
          series={series}
          loading={loading}
          loadError={loadError}
          episodes={episodes}
          busy={actions.busy}
          onRun={actions.run}
          onRetryLoad={reload}
        />

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** The list, in whichever of its four states applies: loading, failed, empty, or the rows. */
function EpisodeBody({
  series,
  loading,
  loadError,
  episodes,
  busy,
  onRun,
  onRetryLoad,
}: {
  series: SeriesDTO;
  loading: boolean;
  loadError: string | null;
  episodes: readonly EpisodeDTO[];
  busy: string | null;
  onRun: (episode: EpisodeDTO, action: EpisodeAction) => Promise<void>;
  onRetryLoad: () => void;
}): ReactElement {
  if (loading) return <EpisodeSkeleton />;
  if (loadError !== null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível ler os episódios"
        action={
          <Button variant="secondary" size="sm" onClick={onRetryLoad}>
            Tentar novamente
          </Button>
        }
      >
        {loadError}
      </Alert>
    );
  }
  if (episodes.length === 0) {
    return (
      <p style={{ margin: 0, fontSize: 13, color: 'var(--ui-text-2)' }}>
        O AniList não informou nenhum episódio para esta série.
      </p>
    );
  }

  return (
    <ul
      aria-label={`Episódios de ${series.titleRomaji}`}
      style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}
    >
      {episodes.map((episode) => (
        <EpisodeRow key={episode.number} episode={episode} busy={busy} onRun={onRun} />
      ))}
    </ul>
  );
}

/** The three skeleton rows, painted while the read is in flight. */
function EpisodeSkeleton(): ReactElement {
  return (
    <div role="status" aria-label="Carregando episódios">
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
        {Array.from({ length: EPISODE_SKELETON_ROWS }, (_, index) => (
          <li key={`skeleton-${index}`} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Skeleton width="38%" height={12} />
            <Skeleton width={78} height={26} radius={7} />
            <Skeleton width={132} height={26} radius={7} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One episode: its name, its availability, and the two verbs (or the one that is in flight). */
function EpisodeRow({
  episode,
  busy,
  onRun,
}: {
  episode: EpisodeDTO;
  busy: string | null;
  onRun: (episode: EpisodeDTO, action: EpisodeAction) => Promise<void>;
}): ReactElement {
  const label = episodeLabel(episode);

  return (
    <li
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 10,
        padding: '8px 10px',
        border: '1px solid var(--ui-border)',
        borderRadius: 8,
      }}
    >
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 150 }}>
        <span style={{ fontWeight: 600 }}>{label}</span>
        <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>
          {episodeAvailability(episode)}
        </span>
      </span>
      <Button
        size="sm"
        variant="secondary"
        loading={busy === `${episode.number}:download`}
        loadingLabel="Enfileirando"
        disabled={busy !== null || episode.hasFile}
        aria-label={`Baixar ${label}`}
        onClick={() => void onRun(episode, 'download')}
      >
        Baixar
      </Button>
      <Button
        size="sm"
        variant="primary"
        loading={busy === `${episode.number}:watch`}
        loadingLabel="Abrindo"
        disabled={busy !== null}
        aria-label={`Baixar e assistir ${label}`}
        onClick={() => void onRun(episode, 'watch')}
      >
        Baixar e assistir
      </Button>
    </li>
  );
}
