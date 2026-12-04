import { BadRequestException, Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { LibraryScanError, LibraryScanService } from './library-scan.service.js';
import type { LibraryScanRequest, LibraryScanResult } from './library-scan.service.js';

/**
 * `POST /api/v1/library/scan` (task T36).
 *
 * The one port for the library scan: the route is the whole interface, so there is no second script
 * that could drift from it. An operator runs it by hand or from cron with `curl`:
 *
 *   curl -s -X POST http://api:8481/api/v1/library/scan \
 *     -H 'content-type: application/json' -d '{"dryRun":true}'
 *
 * The body is optional and read by hand (not as a DTO): `whitelist`/`forbidNonWhitelisted` only
 * apply to decorated classes, and the contract here is three optional scalars. Everything the
 * request can get wrong is a 400 with a stable `{error}` code — never a 500:
 *
 * - a non-boolean `dryRun`/`adopt` or a non-string `path` → `invalid_body`;
 * - a root that cannot be read → `library_path_missing` (the api cannot scan what it cannot see,
 *   and answering 200 with zeros would look like a clean library).
 *
 * `adopt: true` is the one addition to the original contract and it is opt-in: a plain scan keeps
 * refusing `title_unknown`, while an adopting one creates the series a folder names and registers
 * its files (see `LibraryScanService.adoptFolder`).
 */
@Controller('api/v1/library')
export class LibraryScanController {
  constructor(@Inject(LibraryScanService) private readonly service: LibraryScanService) {}

  @Post('scan')
  @HttpCode(200)
  async scan(@Body() body: unknown): Promise<LibraryScanResult> {
    try {
      return await this.service.scan(readRequest(body));
    } catch (error) {
      if (error instanceof LibraryScanError) {
        throw new BadRequestException({ error: error.code });
      }
      throw error;
    }
  }
}

/** The two optional scalars, validated; an absent/empty body means "scan the default root". */
function readRequest(body: unknown): LibraryScanRequest {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException({ error: 'invalid_body' });
  }

  const record = body as Record<string, unknown>;
  assertKnownKeys(record);
  return { ...readDryRun(record), ...readPath(record), ...readAdopt(record) };
}
/** Mirror the api-wide policy (`whitelist` + `forbidNonWhitelisted`): an unknown key is an error. */
function assertKnownKeys(record: Record<string, unknown>): void {
  const known = new Set(['dryRun', 'path', 'adopt']);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) throw new BadRequestException({ error: 'invalid_body' });
  }
}

function readDryRun(record: Record<string, unknown>): { dryRun?: boolean } {
  const value = record['dryRun'];
  if (value === undefined) return {};
  if (typeof value !== 'boolean') throw new BadRequestException({ error: 'invalid_body' });
  return { dryRun: value };
}

function readPath(record: Record<string, unknown>): { path?: string } {
  if (record['path'] === undefined) return {};
  const value = record['path'];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BadRequestException({ error: 'invalid_body' });
  }
  return { path: value.trim() };
}

/** `adopt` is a boolean switch only: anything else is the caller's mistake, never a silent `false`. */
function readAdopt(record: Record<string, unknown>): { adopt?: boolean } {
  const value = record['adopt'];
  if (value === undefined) return {};
  if (typeof value !== 'boolean') throw new BadRequestException({ error: 'invalid_body' });
  return { adopt: value };
}
