import type { ReactElement } from 'react';
import { Badge } from '@ravileal/ui';
import type { EpisodePreviewDTO } from '../../api/scoring';

/**
 * The per-episode half of the rules preview (task T14.2).
 *
 * The table above it answers "what do these rules do to the stored rows"; this card answers the
 * question the automatic download actually asks: for one episode, which release would be grabbed?
 * The winner is the api's own selection rule applied to the candidate scores, so the card never
 * predicts a decision the grab would not take.
 *
 * A film has no episode: the api answers `episodePreview: null` and the screens render nothing.
 * An empty answer (`selectedId: null`) is shown, not hidden — "nothing approved covers this
 * episode" is the decision, and the download would report `no_release` for it.
 */
export const EpisodePreviewCard = ({ preview }: { preview: EpisodePreviewDTO }): ReactElement => {
  const rivals = preview.candidates.filter((candidate) => !candidate.selected).slice(0, 3);

  return (
    <div className="ui-card ui-card--pad-sm" style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>Download automático — episódio {preview.episode}</strong>
        {preview.selectedIsPack ? <Badge tone="neutral">pack da temporada</Badge> : null}
      </div>

      {preview.selectedTitle === null ? (
        <span className="ui-form-hint">
          Nenhum lançamento aprovado cobre este episódio: o download automático não teria o que
          baixar.
        </span>
      ) : (
        <>
          <span style={{ overflowWrap: 'anywhere' }}>
            Pegaria <strong>{preview.selectedTitle}</strong>
            {preview.selectedScore === null ? null : (
              <span className="ui-form-hint"> — {preview.selectedScore} pontos</span>
            )}
          </span>
          {preview.candidateCount > 1 ? (
            <span className="ui-form-hint">
              {preview.candidateCount - 1} outro(s) lançamento(s) aprovado(s) cobrem o episódio;
              estes ficariam atrás na ordem do download.
            </span>
          ) : null}
          {rivals.length > 0 ? (
            <ul style={{ display: 'grid', gap: 2, margin: 0, paddingLeft: 18 }}>
              {rivals.map((candidate) => (
                <li key={candidate.id} style={{ color: 'var(--ui-text-3)', fontSize: 12 }}>
                  {candidate.title} — {candidate.score} pontos
                  {candidate.isPack ? ' (pack)' : ''}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </div>
  );
};
