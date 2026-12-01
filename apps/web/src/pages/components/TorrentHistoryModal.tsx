import type { CSSProperties, ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  CopyValue,
  EmptyState,
  ListCard,
  ListRow,
  Modal,
  Skeleton,
} from '@ravileal/ui';
import {
  fetchQueueHistory,
  queueEpisodesLabel,
  queueIndexerLabel,
  queueStateLabel,
  queueStateTone,
} from '../../api/queue';
import {
  historyIdleSeconds,
  historyPeers,
  historySwapFor,
  orderHistoryItems,
  queueSwapProbeFacts,
  queueSwapReasonLabel,
  queueSwapWhen,
} from '../../api/queueSwap';
import type { QueueHistoryItemParsed, QueueHistorySwapParsed } from '../../api/swaps/verdict';
import { useApi } from '../../state/useApi';

/**
 * Every torrent a swap chain consulted (task T28.4).
 *
 * The row's history button and the page's swap banner both open this modal for one queue row. It
 * reads `GET /queue/:id/history` only while mounted, orders the chain the way it happened and marks
 * the last torrent as the current one. Nothing here mutates anything: the modal explains a decision
 * the tracker already took.
 *
 * The chain id is deliberately not rendered — it is an internal key, and the ordinal is the fact the
 * user needs (which torrent came before which).
 */

export interface TorrentHistoryTarget {
  /** The queue row whose chain is shown; `chainId` travels inside the response. */
  queueItemId: string;
  seriesTitle: string;
  season: number;
  episodes: number[];
}

export interface TorrentHistoryModalProps {
  target: TorrentHistoryTarget;
  onClose: () => void;
}

const metaStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

const lineStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
};

const titleStyle: CSSProperties = {
  fontWeight: 600,
  minWidth: 0,
  overflowWrap: 'anywhere',
};

const probeStyle: CSSProperties = { ...metaStyle, overflowWrap: 'anywhere' };

/** The torrent's own death certificate, when the swap dropped it. */
function droppedLine(
  item: QueueHistoryItemParsed,
  swap: QueueHistorySwapParsed | null,
): ReactElement | null {
  const reason = item.swapReason ?? swap?.reason ?? null;
  if (reason === null) return null;

  const facts = queueSwapProbeFacts(historyPeers(item, swap), historyIdleSeconds(swap));
  return (
    <div style={lineStyle}>
      <Badge tone="warning" variant="soft">
        {queueSwapReasonLabel(reason)}
      </Badge>
      {facts !== '' ? <span style={metaStyle}>{facts}</span> : null}
    </div>
  );
}

/** One torrent of the chain, oldest first, the last one marked as the current download. */
function TorrentRow({
  item,
  ordinal,
  current,
  swap,
}: {
  item: QueueHistoryItemParsed;
  ordinal: number;
  current: boolean;
  swap: QueueHistorySwapParsed | null;
}): ReactElement {
  return (
    <ListRow borderBottom>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        <div style={lineStyle}>
          <Badge tone="neutral" variant="outline">
            {String(ordinal)}
          </Badge>
          <span style={titleStyle}>{item.title}</span>
          {current ? (
            <Badge tone="accent" variant="soft" style={{ fontWeight: 600 }}>
              atual
            </Badge>
          ) : null}
        </div>

        <div style={lineStyle}>
          <Badge tone={queueStateTone(item.state)} variant="soft" dot>
            {queueStateLabel(item.state)}
          </Badge>
          {item.infoHash !== null ? (
            <CopyValue
              value={item.infoHash}
              ariaLabel={`Copiar infohash de ${item.title}`}
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            >
              {item.infoHash.slice(0, 8)}
            </CopyValue>
          ) : null}
          <span style={metaStyle}>{queueIndexerLabel(item.indexer)}</span>
          <span style={metaStyle}>começou {queueSwapWhen(item.createdAt)}</span>
        </div>

        {droppedLine(item, swap)}

        {/*
         * The probe's own sentence is the only place tracker seeds appear; printing it verbatim
         * keeps the modal from inventing a number the payload does not carry.
         */}
        {item.health?.reason !== null && item.health?.reason !== undefined ? (
          <span style={probeStyle}>{item.health.reason}</span>
        ) : null}
      </div>
    </ListRow>
  );
}

export function TorrentHistoryModal({ target, onClose }: TorrentHistoryModalProps): ReactElement {
  const { data, error, loading, reload } = useApi(
    (signal) => fetchQueueHistory(target.queueItemId, { signal }),
    [target.queueItemId],
  );

  const ordered = data === null ? [] : orderHistoryItems(data.items);

  return (
    <Modal open title="Histórico de torrents" onClose={onClose} closeLabel="Fechar" maxWidth={720}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ ...lineStyle, gap: 10 }}>
          <span style={{ fontWeight: 600 }}>{target.seriesTitle}</span>
          <Badge tone="accent" variant="soft">
            {queueEpisodesLabel(target.season, target.episodes)}
          </Badge>
        </div>

        {loading && data === null ? (
          <div
            role="status"
            aria-label="Carregando histórico de torrents"
            style={{ display: 'grid', gap: 8 }}
          >
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} width="100%" height={56} />
            ))}
          </div>
        ) : error !== null ? (
          <Alert
            tone="danger"
            title="Não foi possível carregar o histórico"
            action={
              <Button variant="secondary" size="sm" onClick={reload}>
                Tentar novamente
              </Button>
            }
          >
            {error.message}
          </Alert>
        ) : ordered.length === 0 ? (
          <EmptyState
            title="Nenhum torrent no histórico"
            description="O rastreador não registrou torrents para este download."
          />
        ) : (
          <ListCard>
            {ordered.map((item, index) => (
              <TorrentRow
                key={item.id}
                item={item}
                ordinal={index + 1}
                current={index === ordered.length - 1}
                swap={data === null ? null : historySwapFor(item, data.swaps)}
              />
            ))}
          </ListCard>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
