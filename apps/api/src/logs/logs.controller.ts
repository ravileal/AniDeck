import { Controller, Get, Inject, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { LogsClient } from './logs.client.js';
import { LogsError } from './logs.errors.js';
import { headerValue } from './logs.query.js';
import type { RawLogsQuery } from './logs.query.js';
import type { LogsPage, LogsStatus } from './logs.types.js';

const asLogsError = (error: unknown): LogsError =>
  error instanceof LogsError ? error : new LogsError(502, 'logs_upstream_error');

const writeJsonError = (response: Response, error: unknown): void => {
  const mapped = asLogsError(error);
  if (response.headersSent || response.writableEnded) {
    response.end();
    return;
  }
  response.status(mapped.status).json(mapped.body());
};

/**
 * Read-only proxy of the hub logs API (spec 56). The browser never talks to the hub: this route
 * forces `service=anideck`, attaches the scoped token and answers only sanitized errors.
 */
@Controller('api/v1/logs')
export class LogsController {
  private readonly client: LogsClient;

  constructor(@Inject(LogsClient) client: LogsClient) {
    this.client = client;
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw asLogsError(error).toHttpException();
    }
  }

  @Get()
  list(@Query() query: RawLogsQuery): Promise<LogsPage> {
    return this.guarded(() => this.client.list(query));
  }

  @Get('export')
  async export(@Query() query: RawLogsQuery, @Res() response: Response): Promise<void> {
    try {
      const text = await this.client.export(query);
      response.status(200);
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.setHeader('Content-Disposition', 'attachment; filename="anideck-logs.log"');
      response.setHeader('Cache-Control', 'no-store');
      response.send(text);
    } catch (error) {
      writeJsonError(response, error);
    }
  }

  @Get('status')
  status(): Promise<LogsStatus> {
    return this.guarded(() => this.client.status());
  }

  @Get('stream')
  async stream(
    @Req() request: Request,
    @Res() response: Response,
    @Query() query: RawLogsQuery,
  ): Promise<void> {
    const upstream = new AbortController();
    let closed = false;
    const abort = (): void => {
      closed = true;
      upstream.abort();
    };
    request.on('close', abort);
    response.on('close', abort);

    let body: ReadableStream<Uint8Array>;
    try {
      const answer = await this.client.openStream(
        query,
        headerValue(request.headers, 'last-event-id'),
        upstream.signal,
      );
      if (answer.body === null) throw new LogsError(502, 'logs_upstream_error');
      body = answer.body;
    } catch (error) {
      request.off('close', abort);
      response.off('close', abort);
      writeJsonError(response, error);
      return;
    }

    if (closed || response.writableEnded) {
      upstream.abort();
      await body.cancel().catch(() => undefined);
      return;
    }
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    await this.pipe(body, response, upstream, abort, { request, response });
  }

  private async pipe(
    body: ReadableStream<Uint8Array>,
    response: Response,
    upstream: AbortController,
    abort: () => void,
    bindings: { request: Request; response: Response },
  ): Promise<void> {
    let closed = false;
    const reader = body.getReader();
    const stop = (): void => {
      closed = true;
      upstream.abort();
    };
    bindings.request.once('close', stop);
    bindings.response.once('close', stop);
    try {
      while (!closed) {
        const { done, value } = await reader.read();
        if (done || closed || response.writableEnded) break;
        if (value !== undefined) response.write(Buffer.from(value));
      }
    } catch {
      // Client or upstream disappeared mid-stream; the response is ended in `finally`.
    } finally {
      bindings.request.off('close', stop);
      bindings.response.off('close', stop);
      bindings.request.off('close', abort);
      bindings.response.off('close', abort);
      await reader.cancel().catch(() => undefined);
      if (!response.writableEnded) {
        try {
          response.end();
        } catch {
          // Destroyed socket: ending it is already done.
        }
      }
    }
  }
}
