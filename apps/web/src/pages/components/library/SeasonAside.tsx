import type { ReactElement } from 'react';
import type { AnimeMetadataDTO } from '../../../api/types';
import { SeasonStripBody } from './season-strip/SeasonStripBody';
import { SeasonStripHeading } from './season-strip/SeasonStripHeading';

/**
 * **Lançando agora** (T42, reshaped by T-H6): the current cour's popular entries from
 * `GET /api/v1/metadata/season`, as a full-width strip under the library instead of a narrow column
 * beside it.
 *
 * This component is the band itself: the aside, its heading and the body in whichever of its four
 * states applies. Only the presentation lives here — the read, its states and the props stay with
 * the page, and the cards and the state body are one folder away.
 */

export interface SeasonAsideProps {
  /** The cour the library is watching, as `seasonWindowFor` answered it. */
  season: string;
  year: number;
  data: AnimeMetadataDTO[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export function SeasonAside({
  season,
  year,
  data,
  loading,
  error,
  onRetry,
}: SeasonAsideProps): ReactElement {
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
      <SeasonStripHeading season={season} year={year} />
      <SeasonStripBody data={data} loading={loading} error={error} onRetry={onRetry} />
    </aside>
  );
}
