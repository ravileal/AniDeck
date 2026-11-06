import type { CSSProperties, ReactElement } from 'react';
import { Alert, Button, ListRow, Modal, Skeleton, useToast } from '@ravileal/ui';
import {
  fetchEpisodeOptions,
  formatBytes,
  scoreLabel,
  seedersLabel,
  subsLabel,
} from '../../api/releases';
import type { ReleaseDTO } from '../../api/types';
import { useApi } from '../../state/useApi';
import { useGrabRelease } from './useGrabRelease';

/**
 * `EpisodeOptionsModal` — pick one of the approved releases for an episode (T19.2).
 *
 * The list is a decision list: one score per row, the API order untouched, no verdict column and no
 * "would change" block (docs/plans: a review screen shows the decision, not the diff). The fetch only
 * exists while the modal is open, and reopening after a closed state starts from a clean read.
 */

export interface EpisodeOptionsModalProps {
  open: boolean;
  seriesId: number;
  /** Omitted for a film (the request then carries no context). */
  season?: number;
  episode?: number;
  /** `E05`, or `Filme` for a film row. */
  label: string;
  onClose: () => void;
  /** A grab succeeded: the page refetches its episode rows. */
  onGrabbed: () => void;
}

/**
 * The row is a two-column grid (T26.3): the text block keeps the left column and `Baixar` sits in
 * the right one, baseline-aligned with the row's title line. A flex row with `space-between`
 * centred the button on the whole block instead, so it drifted down to the meta line as soon as
 * the title wrapped; a grid row whose baseline is the title's keeps it on the first line.
 */
const rowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'baseline',
  gap: 12,
  // The row is a flex child of `ListRow`, so without `flex: 1` the grid shrinks to its text and
  // `justifySelf: 'end'` ends the button at the text, not at the row's right edge: measured on
  // 5 Nov, short titles left the button 36–277px short of the edge while long ones sat flush.
  flex: 1,
  minWidth: 0,
};

const textStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  minWidth: 0,
  flex: 1,
};

/** Right-aligned, and `flexShrink: 0` so a long title can never compress the label. */
const grabButtonStyle: CSSProperties = { justifySelf: 'end', flexShrink: 0 };

const titleStyle: CSSProperties = { fontWeight: 500, overflowWrap: 'anywhere' };

/** Under a pack row the release title is the caption, quieter than the file it names (T22.2). */
const captionStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--ui-text-3)',
  overflowWrap: 'anywhere',
};

const metaStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

/**
 * A guid is only a page URL when it is absolute http(s); the feed also sends `urn:` and relative
 * values that would become dead links (the same rule as `QueueSourceDTO.pageUrl`).
 */
const releaseUrl = (release: ReleaseDTO): string | null =>
  /^https?:\/\//i.test(release.guid) ? release.guid : null;

/**
 * The row's caption line (T22.2): points, language, seeders, download size, tracker — in that
 * order. A pack row prices the file it would fetch, never the pack total as if it were the download;
 * when that size is unknown the total is shown and marked `(pack)`.
 */
const metaLine = (release: ReleaseDTO): string => {
  const named = release.file !== null && release.file !== undefined;
  const sizeText = !named
    ? formatBytes(release.size)
    : release.fileSize !== null && release.fileSize !== undefined
      ? formatBytes(release.fileSize)
      : `${formatBytes(release.size)} (pack)`;
  return `${scoreLabel(release)} pontos · ${subsLabel(release.parsed.subs)} · ${seedersLabel(release)} · ${sizeText} · ${release.indexer}`;
};

export function EpisodeOptionsModal({
  open,
  seriesId,
  season,
  episode,
  label,
  onClose,
  onGrabbed,
}: EpisodeOptionsModalProps): ReactElement {
  const toast = useToast();
  const { grabbingId, grab } = useGrabRelease();
  const { data, error, loading, reload } = useApi(
    (signal) =>
      open ? fetchEpisodeOptions(seriesId, { season, episode }, { signal }) : Promise.resolve(null),
    [open, seriesId, season, episode],
  );

  const handleGrab = (release: ReleaseDTO): void => {
    // T19.3: the modal already knows the season and episode, so its grab asks for that file rather
    // than the whole pack. A film has both undefined and the body stays `{releaseId}`.
    const selection =
      season === undefined
        ? {}
        : { season, episodes: episode === undefined ? undefined : [episode] };
    void grab(release, selection).then((result) => {
      if (result.ok) {
        onGrabbed();
        onClose();
        return;
      }
      if (result.blocked !== null) {
        toast.showToast({
          title: 'Download bloqueado',
          description: result.blocked.message,
          tone: 'warning',
        });
      }
    });
  };

  return (
    <Modal
      open={open}
      title={`${label} · Opções de download`}
      maxWidth={720}
      closeLabel="Fechar"
      onClose={onClose}
    >
      {loading && data === null ? (
        <div role="status" aria-label="Buscando lançamentos" style={{ display: 'grid', gap: 8 }}>
          <Skeleton width="100%" height={28} />
          <Skeleton width="100%" height={28} />
          <Skeleton width="100%" height={28} />
        </div>
      ) : error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível buscar lançamentos"
          action={
            <Button size="sm" variant="secondary" onClick={reload}>
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      ) : data !== null && data.releases.length === 0 ? (
        <Alert
          tone="neutral"
          action={
            <Button size="sm" variant="secondary" onClick={reload}>
              Buscar novamente
            </Button>
          }
        >
          {`Nenhum lançamento aprovado para ${label}.`}
        </Alert>
      ) : data !== null ? (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {data.releases.map((release) => {
            const url = releaseUrl(release);
            const packFile =
              release.file !== null && release.file !== undefined ? release.file : null;
            return (
              <ListRow key={release.id} borderBottom>
                <div style={rowStyle}>
                  <div style={textStyle}>
                    {url !== null ? (
                      <a
                        className="app-link"
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        style={titleStyle}
                      >
                        {packFile ?? release.title}
                      </a>
                    ) : (
                      <span style={titleStyle}>{packFile ?? release.title}</span>
                    )}
                    {packFile !== null ? <span style={captionStyle}>{release.title}</span> : null}
                    <span style={metaStyle}>{metaLine(release)}</span>
                  </div>
                  <Button
                    size="sm"
                    style={grabButtonStyle}
                    loading={grabbingId === release.id}
                    loadingLabel="Enviando"
                    disabled={grabbingId !== null && grabbingId !== release.id}
                    aria-label={`Baixar ${release.title}`}
                    onClick={() => handleGrab(release)}
                  >
                    Baixar
                  </Button>
                </div>
              </ListRow>
            );
          })}
        </div>
      ) : null}
    </Modal>
  );
}
