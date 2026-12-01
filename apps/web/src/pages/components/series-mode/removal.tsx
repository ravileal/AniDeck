import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, Modal, Radio } from '@ravileal/ui';
import { formatBytes } from '../../../api/releases';
import type { EpisodeDTO, SeriesDTO } from '../../../api/types';
import { OptionText } from './ToneChip';
import { useSeriesDetail } from './useSeriesDetail';

/**
 * The card menu's removal dialog (T44's flow, T49's choice).
 *
 * T44 made removal its own dialog and put `deleteFiles` behind a checkbox. That still let the
 * question read as a detail of one destructive action, so the dialog now asks the real question
 * with two items and no default that could be mistaken:
 *
 * - **Remover só da lista** — the series leaves, the files stay on disk;
 * - **Remover e apagar os episódios** — the series leaves and the files go too, with the count and
 *   the size ("3 episódios, 1,5 GB") in the option's own description.
 *
 * The dialog reads `GET /api/v1/series/:id` on open because only the episode list knows how many
 * files exist and how big they are; until that read answers, the second option is disabled with
 * "Contando os arquivos…" instead of promising a number it does not have. A read that failed keeps
 * the option disabled — deleting an unknown number of files is exactly the guess this dialog exists
 * to prevent.
 *
 * The write belongs to the page (it owns the list and the toast); the dialog only reports the
 * choice. A failed write keeps the dialog open with the api's own sentence.
 */

/** The two answers the removal dialog offers, in the order it offers them (T49). */
export type RemovalChoice = 'list' | 'files';

/** The episodes a `deleteFiles=true` removal would actually unlink (a file row is the truth). */
export const removableFiles = (episodes: readonly EpisodeDTO[]): EpisodeDTO[] =>
  episodes.filter((episode) => episode.hasFile || (episode.file ?? null) !== null);

/**
 * `3 episódios, 1,5 GB` — the count the second option names before the user commits to it (T49).
 *
 * The number is the episodes with a file in the library (not AniList's episode total: a show with
 * 13 episodes and 4 downloaded files deletes 4), and the size is the sum of those files. Binary
 * units, like every other size in the app (`formatBytes`).
 */
export const removalDiskLabel = (episodes: readonly EpisodeDTO[]): string => {
  const files = removableFiles(episodes);
  if (files.length === 0) return 'Nenhum episódio no disco';
  const bytes = files.reduce(
    (sum, episode) => sum + (typeof episode.file?.size === 'number' ? episode.file.size : 0),
    0,
  );
  return `${files.length} ${files.length === 1 ? 'episódio' : 'episódios'}, ${formatBytes(bytes)}`;
};

/** `13 episódios saem junto com a série.` — the honest plural, even when AniList never counted. */
export const removedEpisodesSentence = (series: SeriesDTO): string => {
  const total = series.episodesTotal;
  if (total === null || !Number.isInteger(total) || total <= 0) {
    return 'Os episódios dela saem junto com a série.';
  }
  return `${total} ${total === 1 ? 'episódio sai' : 'episódios saem'} junto com a série.`;
};

/**
 * `Série removida · 3 arquivos apagados` — what the toast under the dialog says (T49).
 *
 * The route answers the number of files it actually unlinked, and the screen prints it: a removal
 * that took files off the disk must never look like the one that kept them (and `0` is a fact, not
 * a silence).
 */
export const removalToastDescription = (
  title: string,
  deleteFiles: boolean,
  deletedFiles: number,
): string => {
  if (!deleteFiles) return `${title} · arquivos mantidos`;
  if (deletedFiles === 0) return `${title} · nenhum arquivo apagado`;
  return `${title} · ${deletedFiles} ${
    deletedFiles === 1 ? 'arquivo apagado' : 'arquivos apagados'
  }`;
};

/** One radio row: the choice, its button, and the sentence that makes it a decision. */
function ChoiceRow({
  value,
  checked,
  disabled,
  label,
  description,
  cursor,
  onPick,
}: {
  value: RemovalChoice;
  checked: boolean;
  disabled: boolean;
  label: string;
  description: string;
  cursor: 'default' | 'pointer';
  onPick: () => void;
}): ReactElement {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        padding: '8px 10px',
        border: '1px solid var(--ui-border)',
        borderRadius: 8,
        cursor,
      }}
    >
      <Radio
        name="removal-choice"
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onPick}
      />
      <OptionText label={label} description={description} />
    </label>
  );
}

export function RemoveSeriesDialog({
  series,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  series: SeriesDTO | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (deleteFiles: boolean) => void;
}): ReactElement {
  const [choice, setChoice] = useState<RemovalChoice>('list');
  const seriesId = series?.id ?? null;
  // The count comes from the same read the other two dialogs use: only the episode list knows how
  // many files exist and how big they are.
  const { detail, error: countError } = useSeriesDetail(seriesId);
  const episodes = detail === null ? null : detail.episodes;

  // A new target is a new decision: the choice does not carry over.
  useEffect(() => {
    setChoice('list');
  }, [seriesId]);

  const files = episodes === null ? null : removableFiles(episodes);
  const canDeleteFiles = files !== null && files.length > 0;
  const filesDescription = ((): string => {
    if (countError !== null) return 'Não foi possível contar os episódios agora.';
    if (episodes === null) return 'Contando os arquivos…';
    if (!canDeleteFiles) return 'Nenhum episódio no disco para apagar.';
    return `${removalDiskLabel(episodes)} — apaga do disco.`;
  })();

  return (
    <Modal
      open={series !== null}
      title="Remover da biblioteca"
      maxWidth={480}
      onClose={busy ? () => undefined : onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, lineHeight: 1.5 }}>
          {`Remover "${series?.titleRomaji ?? ''}" da biblioteca? `}
          {series === null ? '' : removedEpisodesSentence(series)}
        </p>

        <div
          role="radiogroup"
          aria-label="O que fazer com os arquivos"
          style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          <ChoiceRow
            value="list"
            checked={choice === 'list'}
            disabled={busy}
            label="Remover só da lista"
            description="A série sai da biblioteca e os arquivos continuam no disco."
            cursor={busy ? 'default' : 'pointer'}
            onPick={() => setChoice('list')}
          />
          <ChoiceRow
            value="files"
            checked={choice === 'files'}
            disabled={busy || !canDeleteFiles}
            label="Remover e apagar os episódios"
            description={filesDescription}
            cursor={busy || !canDeleteFiles ? 'default' : 'pointer'}
            onPick={() => setChoice('files')}
          />
        </div>

        {error === null ? null : (
          <Alert tone="danger" title="Não foi possível remover">
            {error}
          </Alert>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            loading={busy}
            loadingLabel="Removendo"
            onClick={() => onConfirm(choice === 'files')}
          >
            Remover
          </Button>
        </div>
      </div>
    </Modal>
  );
}
