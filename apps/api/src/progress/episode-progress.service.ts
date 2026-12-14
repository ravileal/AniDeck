import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { LIVE_DOWNLOAD_STATES } from '@ravileal/anideck-domain';
import { resolveWatchedRemainingRatio } from '../db/config.js';
import {
  EPISODE_PROGRESS_REPOSITORY,
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
} from '../db/nest.providers.js';
import type { EpisodeProgressRepository, EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { Episode } from '../db/types.js';
import { countsAsProgress, isWatched } from './progress.dto.js';
import type { EpisodeProgressReportDto } from './progress.dto.js';

/**
 * `POST`/`GET /api/v1/episodes/:episodeId/progress` (T37 F5).
 *
 * What the player reports every 15 s of playback (and on pause/ended/pagehide) lands in one row per
 * episode. The write has **no side effect anywhere else**: no queue row, no file, no hub event —
 * progress is a fact the tracker records, not a command. The read is what the screens consume at
 * "entrar no EP", and it derives `watched` from the 15% rule on every call, so the verdict and the
 * stored position can never disagree.
 *
 * Validation is the contract's: `positionSeconds` and `durationSeconds` must be finite and
 * non-negative, and a duration of `0` is a 400 `invalid_body` — a file of unknown length cannot be
 * judged, and storing it would make every later read answer "not watched" for a row that looks
 * complete. An unknown episode is a 404 `not_found`, the same answer the GET gives, which is also
 * what keeps the write from tripping the foreign key.
 *
 * A position at or below `PLAYER_PROGRESS_FLOOR_SECONDS` is accepted (204) but never stored: a
 * viewer who pressed play and left after a few seconds did not advance the episode, and a short
 * rewatch must not replace — or un-watch — what an earlier, real session recorded (A1, A4).
 */
@Injectable()
export class EpisodeProgressService {
  private readonly logger = new Logger(EpisodeProgressService.name);

  constructor(
    @Inject(EPISODE_PROGRESS_REPOSITORY) private readonly progress: EpisodeProgressRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
  ) {}

  /** `POST …/progress` → 204. */
  async save(rawId: string, body: unknown): Promise<void> {
    const episodeId = requireEpisodeId(rawId);
    const input = parseReport(body);
    const episode = await this.requireEpisode(episodeId);
    if (!countsAsProgress(input.positionSeconds)) return;
    // S71: a report landing after the episode file was deleted must not resurrect the
    // progress row the delete dropped. With no library file, only a live download of
    // this episode (watch-while-downloading, importing included) makes the report
    // real; otherwise it is accepted and discarded, like the floor rule above.
    if (episode.file === null && !(await this.hasActiveDownload(episode))) {
      this.logger.warn(
        `progress report discarded for episode ${episode.id}: no file and no active download`,
      );
      return;
    }
    await this.progress.upsert({ episodeId, ...input });
  }

  /** Any live row working on this episode (paused rows keep their live state). */
  private async hasActiveDownload(episode: Episode): Promise<boolean> {
    const perState = await Promise.all(
      LIVE_DOWNLOAD_STATES.map((state) => this.queue.list({ state })),
    );
    return perState
      .flat()
      .some(
        (row) =>
          row.seriesId === episode.seriesId &&
          row.season === episode.season &&
          row.episodes.includes(episode.number),
      );
  }

  /** `GET …/progress` → the report plus the derived `watched`; 404 when never played. */
  async read(rawId: string): Promise<EpisodeProgressReportDto> {
    const episodeId = requireEpisodeId(rawId);
    await this.requireEpisode(episodeId);

    const stored = await this.progress.find(episodeId);
    if (stored === null) throw new NotFoundException({ error: 'not_found' });

    return {
      positionSeconds: stored.positionSeconds,
      durationSeconds: stored.durationSeconds,
      watched: isWatched(
        stored.positionSeconds,
        stored.durationSeconds,
        resolveWatchedRemainingRatio(),
      ),
      updatedAt: stored.updatedAt,
    };
  }

  private async requireEpisode(episodeId: number): Promise<Episode> {
    const episode = await this.episodes.findById(episodeId);
    if (episode === null) {
      throw new NotFoundException({ error: 'not_found' });
    }
    return episode;
  }
}

/** A finite number, as JSON can spell it (`"12"` is not a number, and never was). */
const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * The two fields of the player's report, or 400 `invalid_body`.
 *
 * `durationSeconds > 0` is part of the body contract, not a clamp: the player always knows the
 * length of the file it is playing, so a zero there is a bug on its side and answering 400 puts it
 * in the log where it can be fixed. `positionSeconds` may exceed the duration — that is what a file
 * played past its own metadata looks like, and the watched rule already treats it as finished.
 */
const parseReport = (body: unknown): { positionSeconds: number; durationSeconds: number } => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalidBody();
  }
  const raw = body as { positionSeconds?: unknown; durationSeconds?: unknown };
  const positionSeconds = finiteNumber(raw.positionSeconds);
  const durationSeconds = finiteNumber(raw.durationSeconds);
  if (positionSeconds === null || positionSeconds < 0) throw invalidBody();
  if (durationSeconds === null || durationSeconds <= 0) throw invalidBody();
  return { positionSeconds, durationSeconds };
};

const invalidBody = (): BadRequestException => new BadRequestException({ error: 'invalid_body' });

/**
 * `/^[1-9]\d*$/` or 404: a malformed id names an episode that does not exist. The same rule the
 * playback route applies, so both episode routes answer 404 — never a 400 — for a bad id.
 */
export const requireEpisodeId = (rawId: string): number => {
  const text = typeof rawId === 'string' ? rawId.trim() : '';
  if (!/^\d+$/.test(text)) throw new NotFoundException({ error: 'not_found' });
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id <= 0) throw new NotFoundException({ error: 'not_found' });
  return id;
};
