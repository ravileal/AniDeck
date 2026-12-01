import type { ReactElement } from 'react';
import { Badge, Card } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDetailDTO } from '../../api/types';
import { seriesHeaderFacts } from './headerFacts';
import { POSTER_BOX, posterFallback } from './poster';
import { SeriesHeaderActionColumn } from './SeriesHeaderActionColumn';
import { SeriesRelations } from './SeriesRelations';
import type { SeriesHeaderActions } from './useSeriesHeaderActions';

/**
 * The hero card of `/series/:id`: art, title, the airing badge, the meta lines, the synopsis and the
 * relations, with the screen's commands on the right (T26.3, T41, T54).
 *
 * The data rules live in `seriesHeaderFacts` — a film says `Filme`, an unknown airing status draws
 * no badge, a blank PT-BR description falls back to the original — so this component only lays the
 * facts out and never decides what they are.
 */
const headerStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 16,
  alignItems: 'flex-start',
} as const;

/**
 * `← Voltar…` carries a glyph: inline-flex centres the arrow on the label's box instead of letting
 * its baseline sit below it (T26.3).
 */
const glyphLinkStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
} as const;

/**
 * The synopsis (T41): full text, nothing clipped and no word cut in half. `overflowWrap` only
 * breaks a token that cannot fit the column (a URL), never a normal word mid-way, and there is no
 * `line-clamp` — the reader scrolls the page instead of losing the end of the plot.
 */
const synopsisStyle = {
  margin: 0,
  color: 'var(--text, inherit)',
  fontSize: 14,
  lineHeight: 1.55,
  maxWidth: '72ch',
  whiteSpace: 'pre-line',
  overflowWrap: 'break-word',
} as const;

const metaStyle = {
  margin: 0,
  color: 'var(--muted)',
  fontSize: 13,
} as const;

export interface SeriesHeaderProps {
  series: SeriesDetailDTO;
  actions: SeriesHeaderActions;
}

export function SeriesHeader({ series, actions }: SeriesHeaderProps): ReactElement {
  const facts = seriesHeaderFacts(series);
  return (
    /* The card leaves while the write is in flight (T54): one press, one animation, no dialog. */
    <div className="series-card-wrap" data-removing={actions.deleting ? 'true' : 'false'}>
      <Card padding="md" className="series-card">
        <div style={headerStyle}>
          {series.coverImage !== null ? (
            <img src={series.coverImage} alt="" style={POSTER_BOX} />
          ) : (
            <div style={posterFallback()} aria-hidden="true">
              {facts.initials}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 240 }}>
            {/* The left row keeps only the back link (T26.3): the scoring rules moved to the
              right-hand action column, where the screen's commands live. */}
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <Link className="app-link" to="/" style={glyphLinkStyle}>
                ← Voltar para a biblioteca
              </Link>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 24 }}>{series.titleRomaji}</h2>
              {facts.airingLabel !== null ? (
                <Badge variant="soft" tone={facts.airingTone}>
                  {facts.airingLabel}
                </Badge>
              ) : null}
            </div>
            {facts.synonyms.length > 0 ? (
              <p style={metaStyle}>Também conhecido como: {facts.synonyms.join(' · ')}</p>
            ) : null}
            <p style={metaStyle}>{facts.metaLabel}</p>
            <p style={metaStyle}>{facts.seasonLine}</p>
            {facts.synopsis.trim() !== '' ? (
              <p data-testid="series-synopsis" style={synopsisStyle}>
                {facts.synopsis}
              </p>
            ) : null}
            <SeriesRelations relations={facts.relations} />
          </div>

          <SeriesHeaderActionColumn series={series} finished={facts.finished} actions={actions} />
        </div>
      </Card>
    </div>
  );
}
