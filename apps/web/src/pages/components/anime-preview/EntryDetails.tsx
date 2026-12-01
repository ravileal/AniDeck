import type { ReactElement } from 'react';
import { Badge, Card } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { titleInitials } from '../../../api/series';
import type { AnimePreviewDTO, SeriesRelationDTO } from '../../../api/types';
import { RELATION_LABELS } from '../../SeriesPage';

/**
 * The ficha of one AniList entry: cover (initials when it has none), the three titles, the synonyms,
 * the full synopsis and every relation edge — each edge pointing at this app, never at AniList.
 *
 * It is presentational: the page owns the read, the ordering of the edges (`orderedRelations`) and
 * the add; this paints what the read answered. A relation whose `trackedSeriesId` is set opens the
 * detail screen, every other one opens its own preview, which is the T9.16 rule that kept the user
 * inside the tracker.
 */

const headerStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 16,
  alignItems: 'flex-start',
} as const;

const coverStyle = {
  width: 96,
  height: 136,
  borderRadius: 8,
  objectFit: 'cover',
  flexShrink: 0,
  background: 'var(--ui-surface-2)',
} as const;

const coverFallbackStyle = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 24,
  fontWeight: 700,
} as const;

const synonymRowStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
} as const;

const relationListStyle = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  color: 'var(--muted)',
  fontSize: 13,
} as const;

/** The same full-text rule as the series hero: no clamp, no word broken in the middle (T41). */
const synopsisStyle = {
  margin: 0,
  fontSize: 14,
  lineHeight: 1.55,
  maxWidth: '72ch',
  whiteSpace: 'pre-line',
  overflowWrap: 'break-word',
} as const;

/** The row of one relation: `Sequência: <link>`, the link always inside the app. */
function RelationRow({ relation }: { relation: SeriesRelationDTO }): ReactElement {
  const label = RELATION_LABELS[relation.relationType] ?? relation.relationType;
  const titled = relation.titleRomaji.trim() !== '';
  const title = titled
    ? relation.titleRomaji
    : (relation.titleEnglish ?? `AniList ${relation.anilistId}`);
  const href =
    relation.trackedSeriesId === null
      ? `/anilist/${relation.anilistId}`
      : `/series/${relation.trackedSeriesId}`;

  return (
    <li>
      <span>{label}: </span>
      <Link className="app-link" to={href}>
        {title}
      </Link>
    </li>
  );
}

export function EntryDetails({
  entry,
  relations,
}: {
  entry: AnimePreviewDTO;
  /** The edges, already ordered by the page (`orderedRelations`). */
  relations: readonly SeriesRelationDTO[];
}): ReactElement {
  const synonyms = entry.synonyms.filter((synonym) => synonym.trim() !== '');
  const synopsis = (entry.description ?? '').trim();
  const native = entry.titleNative?.trim() ?? '';
  const english = entry.titleEnglish?.trim() ?? '';

  return (
    <Card padding="md">
      <div style={headerStyle}>
        {entry.coverImage === null ? (
          <div style={coverFallbackStyle} aria-hidden="true">
            {titleInitials(entry.titleRomaji)}
          </div>
        ) : (
          <img src={entry.coverImage} alt="" style={coverStyle} />
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 240 }}>
          {native === '' ? null : <p style={{ margin: 0, fontSize: 15 }}>{native}</p>}
          {english === '' ? null : (
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14 }}>{english}</p>
          )}

          {synonyms.length === 0 ? null : (
            <div style={synonymRowStyle} aria-label="Sinônimos">
              {synonyms.map((synonym) => (
                <Badge key={synonym} tone="neutral" variant="soft">
                  {synonym}
                </Badge>
              ))}
            </div>
          )}

          {synopsis === '' ? null : (
            <p data-testid="preview-synopsis" style={synopsisStyle}>
              {synopsis}
            </p>
          )}

          {relations.length === 0 ? null : (
            <ul aria-label="Sequências e predecessoras" style={relationListStyle}>
              {relations.map((relation) => (
                <RelationRow
                  key={`${relation.relationType}:${relation.anilistId}`}
                  relation={relation}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}
