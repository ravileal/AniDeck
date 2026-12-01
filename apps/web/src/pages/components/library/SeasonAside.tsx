import type { ReactElement } from 'react';
import { Button, Item, ItemGrid } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { titleInitials, titleMetaCardLabel } from '../../../api/series';
import type { AnimeMetadataDTO } from '../../../api/types';

/**
 * The library's right column: **Lançando agora** (T42).
 *
 * The current cour's popular entries from `GET /api/v1/metadata/season`, one column wide, two
 * posters across. It is an aside, not a second library: every tile opens the preview (`/anilist/:id`)
 * because adding lives there — the same rule the search follows.
 */

const SEASON_COLUMN_WIDTH = 288;

/** `2018 · TV` for a poster, the same meta line the rest of the gallery uses. */
const seasonalCard = (anime: AnimeMetadataDTO): ReactElement => (
  <Item
    variant="poster"
    size="sm"
    media={{
      src: anime.coverImage,
      initials: titleInitials(anime.titleRomaji),
      alt: '',
    }}
    title={anime.titleRomaji}
    {...(anime.titleEnglish === null || anime.titleEnglish === ''
      ? {}
      : { subtitle: anime.titleEnglish })}
    meta={titleMetaCardLabel(anime)}
    href={`/anilist/${anime.anilistId}`}
    renderLink={({ href, className, children }) => (
      <Link to={href} className={className}>
        {children}
      </Link>
    )}
  />
);

export interface SeasonAsideProps {
  /** The cour the library is watching, as `seasonWindowFor` answered it. */
  season: string;
  year: number;
  data: AnimeMetadataDTO[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

/** The column: a heading, then the cour's posters, in whichever of its four states applies. */
export function SeasonAside({
  season,
  year,
  data,
  loading,
  error,
  onRetry,
}: SeasonAsideProps): ReactElement {
  const items = data ?? [];

  const body = ((): ReactElement => {
    if (error !== null) {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ fontSize: 13, color: 'var(--muted)' }}>
            Não foi possível carregar os lançamentos.
          </span>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Tentar novamente
          </Button>
        </div>
      );
    }
    if (loading && items.length === 0) {
      return (
        <div role="status" aria-label="Carregando lançamentos">
          <ItemGrid
            items={[]}
            layout="grid"
            columns={2}
            gap={12}
            renderItem={seasonalCard}
            loading
            skeletonCount={4}
          />
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <span style={{ fontSize: 13, color: 'var(--muted)' }}>
          Nenhum lançamento para esta temporada.
        </span>
      );
    }
    return (
      <ItemGrid
        items={items}
        layout="grid"
        columns={2}
        gap={12}
        getKey={(anime) => anime.anilistId}
        renderItem={seasonalCard}
      />
    );
  })();

  return (
    <aside
      aria-label="Lançando agora"
      style={{
        flex: `0 1 ${SEASON_COLUMN_WIDTH}px`,
        minWidth: 240,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div>
        <h2 style={{ margin: 0, fontSize: 16 }}>Lançando agora</h2>
        <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--muted)' }}>
          {`Temporada ${season.toLowerCase()} de ${year}`}
        </p>
      </div>

      {body}
    </aside>
  );
}
