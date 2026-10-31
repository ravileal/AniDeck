import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { DownloadFilesSelectedPayload } from './dto/grab.events.js';
import type { QueueFilesResultDto, TorrentFileDto } from './queue.files.dto.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TorrentFile, TransmissionPort } from './transmission.port.js';
import { TransmissionUnavailableError } from './transmission.client.js';

/**
 * Pack-file selection (task T9.20): read the files of a queued torrent from Transmission and
 * publish the user's selection for the executor to apply.
 *
 * The api persists nothing about files. `GET` is a live read of the download client; `POST`
 * validates the indices against that same read and publishes `download.files-selected` with a
 * selection-specific idempotency key (`<download_id>:files:<sorted indices>`), because the hub
 * deduplicates keys globally across topics.
 *
 * `TransmissionPort.selectFiles` is deliberately **not** called here: the executor owns the RPC
 * write so the api request can never block on the download client. The port keeps the method for
 * the adapter's tests and for a future synchronous read.
 */

@Injectable()
export class QueueFilesService {
  constructor(
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(TRANSMISSION_PORT) private readonly transmission: TransmissionPort,
    @Inject(EVENT_PUBLISHER) private readonly publisher: EventPublisherPort,
  ) {}

  /** `GET /api/v1/queue/:id/files` — index ascending, exactly as Transmission reports it. */
  async list(id: string): Promise<TorrentFileDto[]> {
    const item = await this.findOrThrow(id);
    const infoHash = requireInfoHash(item.infoHash);
    const files = await this.liveFiles(infoHash);
    return [...files].sort((left, right) => left.index - right.index).map((file) => toDto(file));
  }

  /**
   * `POST /api/v1/queue/:id/files` — validate, then publish. A selection that names an index the
   * torrent does not have is a 400, not a silently dropped file.
   */
  async select(id: string, wanted: unknown): Promise<QueueFilesResultDto> {
    const selection = validateSelection(wanted);
    const item = await this.findOrThrow(id);
    const infoHash = requireInfoHash(item.infoHash);
    const files = await this.liveFiles(infoHash);

    if (selection.some((index) => index >= files.length)) {
      throw new BadRequestException('wanted must be a non-empty array of file indices');
    }

    const payload: DownloadFilesSelectedPayload = {
      download_id: item.id,
      info_hash: normaliseInfoHash(infoHash),
      files: selection,
    };

    const published = await this.publish(payload, `${item.id}:files:${selection.join('-')}`);
    if (published === null) throw new BadGatewayException({ error: 'hub_unavailable' });

    return { downloadId: item.id, files: selection };
  }

  private async findOrThrow(id: string): Promise<{ id: string; infoHash: string | null }> {
    const item = await this.queue.findById(id);
    if (item === null) throw new NotFoundException({ error: 'not_found' });
    return { id: item.id, infoHash: item.infoHash };
  }

  /**
   * A live read of the client, with the two contract failures: an empty list is
   * `409 torrent_not_live`, a transport/RPC failure is `502 transmission_unavailable`.
   */
  private async liveFiles(infoHash: string): Promise<TorrentFile[]> {
    let files: TorrentFile[];
    try {
      files = await this.transmission.listFiles(infoHash);
    } catch (error) {
      if (error instanceof TransmissionUnavailableError) {
        throw new BadGatewayException({ error: 'transmission_unavailable' });
      }
      throw error;
    }

    if (files.length === 0) throw new ConflictException({ error: 'torrent_not_live' });
    return files;
  }

  /** `null` means the hub did not produce an event id (outage or a thrown strict publisher). */
  private async publish(
    payload: DownloadFilesSelectedPayload,
    idempotencyKey: string,
  ): Promise<number | null> {
    try {
      const result = await this.publisher.publish('download.files-selected', payload, {
        idempotencyKey,
      });
      return result.eventId;
    } catch {
      return null;
    }
  }
}

const requireInfoHash = (infoHash: string | null): string => {
  if (infoHash === null || infoHash.trim() === '') {
    throw new ConflictException({ error: 'info_hash_missing' });
  }
  return infoHash;
};

/** Sorted, de-duplicated, non-negative integers; anything else is a 400. */
const validateSelection = (wanted: unknown): number[] => {
  if (!Array.isArray(wanted) || wanted.length === 0) {
    throw new BadRequestException('wanted must be a non-empty array of file indices');
  }
  if (
    !wanted.every((index) => typeof index === 'number' && Number.isInteger(index) && index >= 0)
  ) {
    throw new BadRequestException('wanted must be a non-empty array of file indices');
  }
  return [...new Set(wanted as number[])].sort((left, right) => left - right);
};

const toDto = (file: TorrentFile): TorrentFileDto => ({
  index: file.index,
  name: file.name,
  size: file.size,
  bytesCompleted: file.bytesCompleted,
  wanted: file.wanted,
});
