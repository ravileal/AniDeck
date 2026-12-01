import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import type { SeriesRelationDTO } from '../../api/types';
import { relationLabel, relationTitle } from './labels';

/**
 * `Sequência: Bloom Into You 2` under the synopsis.
 *
 * A tracked relation links to its own screen; an untracked one links to the in-app AniList preview,
 * which is where the user can add it. The rows arrive already ordered and capped by
 * `orderedRelations`, so this component only draws them.
 */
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

export interface SeriesRelationsProps {
  relations: SeriesRelationDTO[];
}

export function SeriesRelations({ relations }: SeriesRelationsProps): ReactElement | null {
  if (relations.length === 0) return null;
  return (
    <ul aria-label="Sequências e predecessoras" style={relationListStyle}>
      {relations.map((relation) => {
        const title = relationTitle(relation);
        return (
          <li key={`${relation.relationType}:${relation.anilistId}`}>
            <span>{relationLabel(relation.relationType)}: </span>
            {relation.trackedSeriesId !== null ? (
              <Link className="app-link" to={`/series/${relation.trackedSeriesId}`}>
                {title}
              </Link>
            ) : (
              <Link className="app-link" to={`/anilist/${relation.anilistId}`}>
                {title}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
