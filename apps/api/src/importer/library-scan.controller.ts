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
 * apply to decorated classes, and the contract here is two optional scalars. Everything the request
 * can get wrong is a 400 with a stable `{error}` code — never a 500:
 *
 * - a non-boolean `dryRun` or a non-string `path` → `invalid_body`;
 * - a root that cannot be read → `library_path_missing` (the api cannot scan what it cannot see,
 *   and answering 200 with zeros would look like a clean library).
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
  const request: { dryRun?: boolean; path?: string } = {};

  if (record['dryRun'] !== undefined) {
    if (typeof record['dryRun'] !== 'boolean') {
      throw new BadRequestException({ error: 'invalid_body' });
    }
    request.dryRun = record['dryRun'];
  }

  if (record['path'] !== undefined) {
    const value = record['path'];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new BadRequestException({ error: 'invalid_body' });
    }
    request.path = value.trim();
  }

  // Mirror the api-wide policy (`whitelist` + `forbidNonWhitelisted`): an unknown key is a mistake
  // the caller should see, not something silently ignored.
  const known = new Set(['dryRun', 'path']);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) throw new BadRequestException({ error: 'invalid_body' });
  }

  return request;
}
