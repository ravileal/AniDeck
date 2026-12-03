import type { ReactElement } from 'react';

/**
 * The strip's heading: what the band is, and which cour it is showing.
 *
 * The season word is this module's job because the read answers with the API's enum (`FALL`,
 * `WINTER`…), and the strip is the only place that turns it into copy — `autumn` beside
 * `Temporada` is not PT-BR.
 */

const SEASON_LABELS: Record<string, string> = {
  WINTER: 'inverno',
  SPRING: 'primavera',
  SUMMER: 'verão',
  FALL: 'outono',
  AUTUMN: 'outono',
};

const seasonLabel = (season: string): string => SEASON_LABELS[season] ?? season.toLowerCase();

export interface SeasonStripHeadingProps {
  /** The cour the library is watching, as `seasonWindowFor` answered it. */
  season: string;
  year: number;
}

export function SeasonStripHeading({ season, year }: SeasonStripHeadingProps): ReactElement {
  return (
    <div>
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Lançando agora</h2>
      <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--muted)' }}>
        {`Temporada ${seasonLabel(season)} de ${year}`}
      </p>
    </div>
  );
}
