import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { HubActivityClient } from './hub-activity.client.js';

/**
 * T28.5 — the HTTP adapter of `POST /activities/:slug/pause|resume`: the right route, and every
 * failure mode as a `false` instead of an exception (a grab must never fail because the clock could
 * not be resumed).
 */

const build = (hubUrl = 'http://hub:8095/'): HubActivityClient =>
  new HubActivityClient({ hubUrl } as unknown as AppConfig);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('HubActivityClient', () => {
  it('resumes through the documented route and reports acceptance', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(build().setActive('torrent-watchdog-tick', true)).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://hub:8095/activities/torrent-watchdog-tick/resume');
    expect(init.method).toBe('POST');
  });

  it('pauses through the documented route', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await build('http://hub:8095').setActive('torrent-watchdog-tick', false);

    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      'http://hub:8095/activities/torrent-watchdog-tick/pause',
    );
  });

  it('answers false — never throws — when the hub refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"nope"}', { status: 404 })),
    );

    await expect(build().setActive('missing', true)).resolves.toBe(false);
  });

  it('answers false when the hub is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connect ECONNREFUSED');
      }),
    );

    await expect(build().setActive('torrent-watchdog-tick', true)).resolves.toBe(false);
  });
});
