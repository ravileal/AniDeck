import { Controller, Get, HttpCode, Logger, Query } from '@nestjs/common';

/**
 * `GET /__tvdiag` — the TV's diagnostic beacon sink (front R).
 *
 * The webOS shell already beacons `stage=shell`/`stage=env` into this path, but until now nothing
 * owned it: the request fell through to the SPA fallback and answered `index.html`, leaving no
 * trace on the server. This controller makes the path real: it logs the query on one stdout line
 * (`[tvdiag] stage=...&event=...`) and answers `204` with no body, so the TV pays no payload and
 * the log is the only artifact — read with `docker logs anime2-anime-tracker | grep tvdiag`.
 *
 * The path is declared in `RESERVED_PREFIXES` (`static.ts`) so the SPA fallback defers to this
 * route. Values are flattened and stripped of newlines: the query is attacker-adjacent input and
 * must not be able to forge a second log line.
 */

export interface TvDiagLogger {
  log(message: string): void;
}

const MAX_VALUE_LENGTH = 200;

/** `{stage:'relaunch', event:'focus'}` → `stage=relaunch&event=focus`, order preserved. */
export function formatTvDiagQuery(query: Record<string, unknown>): string {
  return Object.entries(query)
    .map(([key, raw]) => {
      const value = Array.isArray(raw) ? raw.join(',') : raw === undefined ? '' : String(raw);
      return `${key}=${value.replace(/[\r\n]+/g, ' ').slice(0, MAX_VALUE_LENGTH)}`;
    })
    .join('&');
}

@Controller('__tvdiag')
export class TvDiagController {
  private readonly logger: TvDiagLogger = new Logger('tvdiag');

  @Get()
  @HttpCode(204)
  read(@Query() query: Record<string, unknown>): void {
    this.logger.log(formatTvDiagQuery(query));
  }
}
