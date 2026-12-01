import type { ReactElement } from 'react';
import { ListCard, ListRow, Modal } from '@ravileal/ui';
import type { AddMode } from '../../../api/series';
import type { AnimeMetadataDTO } from '../../../api/types';
import { addModeRows } from '../AnimeSearchPanel';
import { ToneChip } from '../SeriesModeModal';

/**
 * The preview's mode selector (T42) — the exact rows the search used to show behind its cover `+`.
 *
 * It lives on the preview page because "add to the library" is a decision with consequences (`all`
 * sweeps the backlog, `future` follows, `none` only bookmarks), and the screen that shows the entry
 * is the only one where the user can read what they are about to add.
 */
export function AddModeDialog({
  anime,
  adding,
  onClose,
  onPick,
}: {
  anime: AnimeMetadataDTO | null;
  adding: boolean;
  onClose: () => void;
  onPick: (mode: AddMode) => void;
}): ReactElement {
  const rows = anime === null ? [] : addModeRows(anime);

  return (
    <Modal
      open={anime !== null}
      title={anime === null ? '' : `Adicionar ${anime.titleRomaji}`}
      onClose={onClose}
    >
      <ListCard>
        {rows.map((row, index) => (
          <ListRow
            key={row.mode}
            borderBottom={index < rows.length - 1}
            ariaLabel={row.label}
            onClick={() => {
              if (!adding) onPick(row.mode);
            }}
          >
            <ToneChip tone={row.tone}>{row.icon}</ToneChip>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{row.label}</span>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>{row.description}</span>
            </div>
          </ListRow>
        ))}
      </ListCard>
    </Modal>
  );
}
