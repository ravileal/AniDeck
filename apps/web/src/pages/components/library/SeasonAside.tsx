import type { ReactElement } from 'react';
import { Button, Item, ItemGrid } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { titleInitials, titleMetaCardLabel } from '../../../api/series';
import type { AnimeMetadataDTO } from '../../../api/types';

/**
 * **Lançando agora** (T42, reshaped by T-H6): the current cour's popular entries from
 * `GET /api/v1/metadata/season`, as a full-width strip under the library instead of a narrow column
 * beside it.
 *
 * Four row cards per line — the cover beside the title, the same `Item` the rest of the gallery
 * uses — so the strip reads as one band and never competes with the grid for width. It is not a
 * second library: every card opens the preview (`/anilist/:id`), because adding lives there, the
 * same rule the search follows. Only the presentation changed; the read, its four states and the
 * props stay with the page.
 */

/** Four per line: the strip's shape, not a library column count. */
const STRIP_COLUMNS = 4;

const STRIP_GAP = 12;

/** Four skeletons: one line of the strip. */
const STRIP_SKELETON_COUNT = 4;

/**
 * The season word the heading speaks. The read answers with the API's enum (`FALL`, `WINTER`…), and
 * the strip is the only place that turns it into copy — `autumn` beside `Temporada` is not PT-BR.
 */
const SEASON_LABELS: Record<string, string> = {
  WINTER: 'inverno',
  SPRING: 'primavera',
  SUMMER: 'verão',
  FALL: 'outono',
  AUTUMN: 'outono',
};

const seasonLabel = (season: string): string => SEASON_LABELS[season] ?? season.toLowerCase();

/** `2018 · TV` for a row, the same meta line the rest of the gallery uses. */
const seasonalCard = (anime: AnimeMetadataDTO): ReactElement => (
  <Item
    size="sm"
    mediaPosition="start"
    media={{
      src: anime.coverImage,
      initials: titleInitials(anime.titleRomaji),
      alt: '',
      size: 'sm',
    }}
    title={anime.titleRomaji}
    {...(anime.titleEnglish === null || anime.titleEnglish === ''
      ? {}
      : { subtitle: anime.titleEnglish })}
    meta={
      // The kit's row meta is 11px; the app's floor is 12px, so the strip's meta carries its own
      // size instead of patching the shared `ui-` class.
      <span style={{ fontSize: 12 }}>{titleMetaCardLabel(anime)}</span>
    }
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

/** The strip: a heading, then the cour's entries, in whichever of its four states applies. */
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
            columns={STRIP_COLUMNS}
            gap={STRIP_GAP}
            renderItem={seasonalCard}
            loading
            skeletonCount={STRIP_SKELETON_COUNT}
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
        columns={STRIP_COLUMNS}
        gap={STRIP_GAP}
        getKey={(anime) => anime.anilistId}
        renderItem={seasonalCard}
      />
    );
  })();

  return (
    <aside
      aria-label="Lançando agora"
      style={{
        width: '100%',
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        paddingTop: 16,
        borderTop: '1px solid var(--ui-border)',
      }}
    >
      <div>
        <h2 style={{ margin: 0, fontSize: 16 }}>Lançando agora</h2>
        <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--muted)' }}>
          {`Temporada ${seasonLabel(season)} de ${year}`}
        </p>
      </div>

      {body}
    </aside>
  );
}
