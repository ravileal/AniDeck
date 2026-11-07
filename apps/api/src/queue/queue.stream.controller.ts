import { Controller, Get, Inject, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { QUEUE_STREAM_TOPIC, QueueStreamService } from './queue.stream.service.js';
import type { ProgressEnvelopeDto, QueueStreamFrame } from './queue.stream.service.js';

/**
 * `GET /api/v1/queue/stream` (tasks T24.1 and T29.1): the browser-facing SSE feed of `/queue`.
 *
 * This is the screen's only source of data now — no `GET /api/v1/queue` poll, no timer in the tab.
 * `EventSource` needs one same-origin endpoint, so the route writes the frames by hand (`@Res()`,
 * never serialized by Nest):
 *
 * - `ready` — the client is accepted and knows what it subscribed to;
 * - `snapshot` — the last `download.progress` sample the api saw, so a late tab paints its bars at
 *   once instead of waiting for the next tick;
 * - `queue` — the rows, on connect and again after every change (T29.1);
 * - `progress`/`lag`/`hub` — everything that follows from the hub.
 *
 * The subscription is taken **before** the rows are read and written, so a change that lands while
 * the read is in flight is delivered instead of lost; the client orders two snapshots by their
 * `revision`. A 15 s `: ping` keeps proxies and idle stacks from closing the connection and keeps
 * `EventSource` from firing `error` for silence. The ping, the subscription and the response are
 * released exactly once on close.
 */

export const QUEUE_STREAM_PING_MS = 15_000;
export const QUEUE_STREAM_HINT = 'live rows and numbers — no polling';

const writeFrame = (response: Response, event: string, data: unknown): void => {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

const writeServiceFrame = (response: Response, frame: QueueStreamFrame): void => {
  switch (frame.event) {
    case 'queue':
      writeFrame(response, 'queue', frame.snapshot);
      break;
    case 'progress':
      writeFrame(response, 'progress', frame.envelope);
      break;
    case 'lag':
      writeFrame(response, 'lag', { skipped: frame.skipped });
      break;
    case 'hub':
      writeFrame(response, 'hub', { state: frame.state, attempts: frame.attempts });
      break;
  }
};

@Controller()
export class QueueStreamController {
  constructor(@Inject(QueueStreamService) private readonly stream: QueueStreamService) {}

  @Get('api/v1/queue/stream')
  async open(@Req() request: Request, @Res() response: Response): Promise<void> {
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    // nginx buffers proxied responses by default, which would defeat a live stream.
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    let closed = false;
    let unsubscribe: (() => void) | null = null;
    const ping = setInterval(() => {
      if (!closed) response.write(': ping\n\n');
    }, QUEUE_STREAM_PING_MS);
    ping.unref();

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      unsubscribe?.();
      unsubscribe = null;
      try {
        response.end();
      } catch {
        // The client is already gone; ending a destroyed response is a no-op we can ignore.
      }
    };

    // Registered before the first write so a client that disconnects immediately still cleans up.
    request.on('close', cleanup);

    writeFrame(response, 'ready', {
      subscription: [QUEUE_STREAM_TOPIC],
      hint: QUEUE_STREAM_HINT,
    });

    const snapshot: ProgressEnvelopeDto | null = this.stream.lastSnapshot();
    if (snapshot !== null) writeFrame(response, 'snapshot', snapshot);

    unsubscribe = this.stream.subscribe((frame) => {
      if (closed) return;
      writeServiceFrame(response, frame);
    });

    // Subscribed first, then read: a row that changes during the read produces a frame that may
    // arrive before this one, and the client keeps the higher `revision` instead of painting the
    // older list over it.
    const queue = await this.stream.currentQueue();
    if (queue !== null && !closed) writeFrame(response, 'queue', queue);
  }
}
