import type { ReactElement } from 'react';
import { Button, IconButton, Switch } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDetailDTO } from '../../api/types';
import { TrashIcon } from '../components/icons';
import type { SeriesHeaderActions } from './useSeriesHeaderActions';

/**
 * The header's right-hand commands (T9.14, T26.3, T54).
 *
 * The monitor switch and the destructive action hug their content instead of stretching across the
 * header, so the label and its track read as one control. A finished or cancelled show draws no
 * switch — there is no future episode to monitor — while `Download automático` stays, because it is
 * about releases, not about airing. The removal is an icon with its data decision written under it:
 * the files stay on the disk.
 */
const secondaryLinkStyle = {
  textDecoration: 'none',
} as const;

/** The series' removal control and the one data fact next to it (T54). */
const removeGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
} as const;

const removeHintStyle = {
  color: 'var(--muted)',
  fontSize: 12,
  whiteSpace: 'nowrap',
} as const;

export interface SeriesHeaderActionColumnProps {
  series: SeriesDetailDTO;
  /** The series already ended: no monitor switch, the badge says it instead (T27). */
  finished: boolean;
  actions: SeriesHeaderActions;
}

export function SeriesHeaderActionColumn({
  series,
  finished,
  actions,
}: SeriesHeaderActionColumnProps): ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 10,
        marginLeft: 'auto',
      }}
    >
      {/* The scoring rules sit above `Baixar todos` and are styled as the secondary small button
        they read as; the anchor keeps the route machine-readable (T26.3). */}
      <Link
        className="ui-button ui-button--secondary ui-button--sm"
        style={secondaryLinkStyle}
        to={`/series/${series.id}/scoring`}
      >
        Regras de pontuação
      </Link>
      {finished ? null : (
        <Switch
          size="sm"
          checked={series.monitored}
          onChange={actions.toggleMonitored}
          label="Monitorado"
          ariaLabel={`Monitorar ${series.titleRomaji}`}
        />
      )}
      <Switch
        size="sm"
        checked={series.autoDownload}
        onChange={actions.toggleAutoDownload}
        label="Download automático"
        ariaLabel="Download automático"
      />
      <Button
        variant="secondary"
        loading={actions.downloadingAll}
        loadingLabel="Enfileirando"
        onClick={actions.downloadAll}
      >
        Baixar todos os episódios
      </Button>
      {/* T54: an icon, not a sentence, and no confirmation block behind it. The data decision is
        written under the control — the files stay on the disk — instead of being asked in a dialog,
        which is the one fact the old red modal existed to state. */}
      <div style={removeGroupStyle}>
        <IconButton
          variant="ghost"
          aria-label={`Excluir ${series.titleRomaji} da biblioteca`}
          title={`Excluir ${series.titleRomaji} da biblioteca — os arquivos ficam no disco`}
          disabled={actions.deleting}
          data-remove-series
          onClick={actions.deleteSeries}
        >
          <TrashIcon />
        </IconButton>
        <span style={removeHintStyle} data-delete-hint>
          os arquivos ficam no disco
        </span>
      </div>
    </div>
  );
}
