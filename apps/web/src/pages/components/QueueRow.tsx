import type { CSSProperties, ReactElement } from 'react';
import { Badge, Button, Card } from '@ravileal/ui';
import {
  canCancel,
  canRetry,
  queueEpisodesLabel,
  queueStateLabel,
  queueStateTone,
} from '../../api/queue';
import type { QueueItemDTO } from '../../api/types';

/**
 * One queue row (task T7.3).
 *
 * Both actions are always rendered and disabled when the current state does not allow them, so the
 * user can see that the action exists and understand it is unavailable instead of guessing where
 * the button went. The predicates come from `api/queue.ts`, the same ones the page uses.
 */

export interface QueueRowProps {
  item: QueueItemDTO;
  busy?: boolean;
  onRetry: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
}

const metaStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

const errorStyle: CSSProperties = {
  color: 'var(--ui-red)',
  fontSize: 12,
  overflowWrap: 'anywhere',
};

export function QueueRow({ item, busy = false, onRetry, onCancel }: QueueRowProps): ReactElement {
  const retryable = canRetry(item.state);
  const cancellable = canCancel(item.state);

  return (
    <Card padding="sm">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <Badge tone={queueStateTone(item.state)} variant="soft" dot>
            {queueStateLabel(item.state)}
          </Badge>
          <span style={{ fontWeight: 600 }}>Série #{item.seriesId}</span>
          <span style={metaStyle}>{queueEpisodesLabel(item.season, item.episodes)}</span>
          <span style={metaStyle}>Tentativas: {item.attempts}</span>
          <span style={{ ...metaStyle, fontFamily: 'monospace' }}>{item.id.slice(0, 8)}</span>
        </div>

        {item.lastError !== null && item.lastError !== '' ? (
          <span style={errorStyle}>{item.lastError}</span>
        ) : null}

        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            size="sm"
            variant="secondary"
            disabled={!retryable || busy}
            onClick={() => onRetry(item)}
          >
            Tentar novamente
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={!cancellable || busy}
            onClick={() => onCancel(item)}
          >
            Cancelar
          </Button>
        </div>
      </div>
    </Card>
  );
}
